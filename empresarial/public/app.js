import { createIndexedQueue, capturePunch, flushQueue, validReceipt } from './punch-queue.js';
import { makeStatementCsv,makeMonthlyCsv } from './statement-export.js';
import { REMINDER_TYPES,WEEKDAYS,validateReminder,reminderKey,loadReminders,saveReminders,dueReminders,claimReminder } from './reminders.js';
const $=id=>document.getElementById(id);
const el=(tag,txt='',cls='')=>{const n=document.createElement(tag);if(txt)n.textContent=txt;if(cls)n.className=cls;return n;};
const append=(p,...children)=>{p.append(...children);return p;};
const button=(label,fn,cls='')=>{const n=el('button',label,cls);n.type='button';n.addEventListener('click',fn);return n;};
const statuses={convidado:'Convite pendente',ativo:'Vínculo ativo',encerrado:'Vínculo encerrado',pendente:'Em análise',aprovada:'Aprovada',recusada:'Recusada'};
const kinds={inicio_jornada:'Início de jornada',inicio_refeicao:'Início de refeição',fim_refeicao:'Fim de refeição',inicio_repouso:'Início de repouso',fim_repouso:'Fim de repouso',fim_jornada:'Fim de jornada',outro:'Outro'};
const fmt=s=>s?new Date(s).toLocaleString('pt-BR'):'—';
let token='',me=null,selected='',epoch=0,config,masterCompany='';
const queue=createIndexedQueue();
let syncing=false,punchView=null,captureBusy=false,correctionEditor=null,alertView=null,reminderView=null,reminderBusy=false,calendarView=null;
function status(message='',error=false){$('status').hidden=!message;$('status').textContent=message;$('status').classList.toggle('error',error);}
function logout(message=''){alertView=null;reminderView=null;calendarView=null;epoch++;token='';me=null;selected='';masterCompany='';$('masterPanel').hidden=true;$('masterPanel').replaceChildren();punchView=null;correctionEditor=null;$('brandName').textContent='Jornada na Estrada';$('brandCaption').textContent='Registro de ponto';$('dashboard').hidden=true;$('logout').hidden=true;$('loginPanel').hidden=false;$('companyPanel').replaceChildren();$('companies').replaceChildren();$('login').reset();status(message);}
async function api(path,body){
  const sessionEpoch=epoch;
  const response=await fetch('/api'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  const data=await response.json().catch(()=>({error:'Resposta indisponível.'}));
  if(sessionEpoch!==epoch)throw Error('Sessão encerrada.');
  if(response.status===401){logout('Sessão encerrada. As marcações locais ficam preservadas até o próximo acesso.');}
  if(!response.ok)throw Object.assign(Error(data.error??'Operação indisponível.'),{status:response.status});
  return data;
}
async function busy(b,action){if(b.disabled)return;b.disabled=true;const e=epoch;status();try{await action();}catch(err){if(e===epoch)status(err.message||'Não foi possível concluir.',true);}finally{b.disabled=false;}}
$('login').addEventListener('submit',ev=>{
  ev.preventDefault();const b=ev.target.querySelector('button');void busy(b,async()=>{
    const data=new FormData(ev.target),resp=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key='+encodeURIComponent(config.apiKey),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:String(data.get('email')).trim(),password:String(data.get('password')),returnSecureToken:true})});
    const auth=await resp.json();ev.target.password.value='';
    if(!resp.ok||!auth.idToken)throw Error('Não foi possível entrar. Confira os dados da sua conta.');
    token=auth.idToken;epoch++;try{await refresh();}catch(e){logout(e.message);throw e;}
    $('loginPanel').hidden=true;$('dashboard').hidden=false;$('logout').hidden=false;void syncPunches();
  });
});
$('logout').onclick=()=>logout();
$('refresh').onclick=()=>busy($('refresh'),refresh);
$('copy').onclick=()=>busy($('copy'),async()=>{await navigator.clipboard.writeText(me.uid);status('Identificador copiado.');});
$('companies').onchange=()=>{selected=$('companies').value;void load().catch(e=>status(e.message,true));};
function badge(s){return el('span',statuses[s]??s,'pill '+(['convidado','pendente'].includes(s)?'pending':['encerrado','recusada'].includes(s)?'ended':''));}
async function refresh(){
  me=await api('/me');$('email').textContent=me.email;$('uid').textContent=me.uid;
  const select=$('companies');select.replaceChildren();
  for(const m of me.memberships){const opt=el('option',m.name+' · '+statuses[m.status]);opt.value=m.company_id;select.append(opt);}
  $('noCompanies').hidden=!!me.memberships.length;select.hidden=!me.memberships.length;
  if(!me.memberships.some(m=>m.company_id===selected))selected=me.memberships[0]?.company_id??'';
  select.value=selected;await load();
  $('membershipPanel').hidden=!!me.master&&!me.memberships.length;
  $('masterPanel').hidden=!me.master;
  if(me.master){if(!selected){$('dashboardTitle').textContent='Administração Master';$('brandName').textContent='Jornada Empresarial';$('identity').hidden=true;}await renderMaster();}else $('masterPanel').replaceChildren();
}
const section=(title,cls='')=>append(el('section','','card '+cls),el('h2',title));
const item=(name,value)=>append(el('div','','detail'),el('h3',name),el('p',value||'Ainda não informado.'));
function field(name,label,{type='text',value='',required=false,max=120,options=null}={}){
  const l=el('label',label);let input;
  if(options){input=el('select');for(const [k,v] of Object.entries(options)){const op=el('option',v);op.value=k;input.append(op);}}
  else if(type==='textarea'){input=el('textarea');input.maxLength=max;}
  else{input=el('input');input.type=type;input.maxLength=max;}
  input.name=name;input.value=value;input.required=required;l.append(input);return l;
}
function form(fields,label,action){
  const f=append(el('form'),...fields);const b=el('button',label,'primary');b.type='submit';f.append(b);
  f.addEventListener('submit',ev=>{ev.preventDefault();void busy(b,async()=>{await action(Object.fromEntries(new FormData(f)));});});return f;
}
async function load(){
  const c=selected,p=$('companyPanel');alertView=null;reminderView=null;calendarView=null;
  if(!c){p.replaceChildren();punchView=null;correctionEditor=null;$('dashboardTitle').textContent='Minha Empresa';$('brandName').textContent='Jornada na Estrada';$('brandCaption').textContent='Registro de ponto';$('identity').hidden=false;return;}
  if(punchView?.company!==c){p.replaceChildren();punchView=null;}
  const d=await api('/companies/'+encodeURIComponent(c));if(c!==selected)return;p.replaceChildren();punchView=null;render(d,c,p);
}
async function mutate(c,route,data,message){await api('/companies/'+encodeURIComponent(c)+'/'+route,data);if(c===selected)await refresh();status(message);}
async function renderMaster(){
  const host=$('masterPanel'),session=epoch;host.replaceChildren(el('p','Consultando empresas…','muted'));
  try{
    const data=await api('/master/companies');
    if(session!==epoch||!me?.master)return;
    host.replaceChildren();
    const card=section('Administração Master','master-card');
    const list=data.companies;
    const active=list.flatMap(c=>c.staff.filter(x=>x.kind==='ws'&&x.status==='ativo'));
    append(card,append(el('div','','grid'),item('Empresas cadastradas',String(list.length)),item('Operadores WS ativos',String(new Set(active.map(x=>x.uid)).size))));
    const create=el('details','','statement-group');
    const referenceField=()=>field('reference','Referência da autorização da empresa',{required:true,max:250});
    const ops={proprio:'Gestão própria',assistido:'Atendimento assistido WS'};
    const roles={empresa:'RH interno',ws:'Operador WS'};
    const perform=async(path,body,message)=>{await api(path,body);await refresh();status(message);};
    create.append(el('summary','Cadastrar empresa'),form([field('company_id','Código da empresa',{required:true,max:40}),field('name','Razão social / nome',{required:true}),field('admin_uid','UID da conta do primeiro responsável',{required:true,max:128}),field('mode','Modalidade',{options:ops,value:'proprio'}),field('kind','Tipo de responsável',{options:roles,value:'empresa'}),referenceField()],'Criar empresa',b=>perform('/master/companies',b,'Empresa cadastrada.')));
    card.append(create);host.append(card);
    if(!list.length){card.append(el('p','Nenhuma empresa cadastrada.','muted'));return;}
    if(!list.some(c=>c.id===masterCompany))masterCompany=list[0].id;
    const choose=field('company','Empresa para administrar',{options:Object.fromEntries(list.map(c=>[c.id,c.name+' · '+c.id])),value:masterCompany});
    const selector=choose.querySelector('select'),panel=el('div');
    selector.addEventListener('change',()=>{masterCompany=selector.value;draw();});
    card.append(choose,panel);
    function draw(){
      const c=list.find(x=>x.id===masterCompany);if(!c)return;panel.replaceChildren();
      const base='/master/companies/'+encodeURIComponent(c.id);
      append(panel,append(el('div','','row'),el('h3',c.name),el('span',ops[c.service_mode],'pill')),el('p',c.drivers+' motorista(s) ativo(s)','subtle'));
      const mode=el('details','','statement-group');
      mode.append(el('summary','Alterar modalidade'),form([field('mode','Modalidade',{options:ops,value:c.service_mode}),referenceField()],'Salvar modalidade',async b=>{
        if(b.mode==='proprio'&&c.service_mode==='assistido'&&!confirm('Encerrar atendimento assistido? O acesso dos operadores WS e a programação de envio serão revogados/pausados.'))return;
        await perform(base+'/mode',b,'Modalidade atualizada.');
      }));panel.append(mode);
      const staff=section('Responsáveis autorizados','master-staff');
      for(const r of c.staff){
        const row=append(el('div','','item'),append(el('div','','row'),el('strong',r.name||r.uid),badge(r.status)),el('p',roles[r.kind]+' · '+r.uid,'subtle'));
        if(r.status==='ativo'){
          const revoke=el('details','','statement-group');revoke.append(el('summary','Revogar acesso'),form([referenceField()],'Revogar',async b=>{
            if(!confirm('Revogar este acesso apenas em '+c.name+'?'))return;
            await perform(base+'/revoke',{uid:r.uid,...b},'Acesso revogado.');
          }));row.append(revoke);
        }staff.append(row);
      }
      const assign=el('details','','statement-group');
      const allowedRoles=c.service_mode==='assistido'?roles:{empresa:roles.empresa};
      assign.append(el('summary','Vincular responsável / operador'),form([field('uid','UID da conta autorizada',{required:true,max:128}),field('name','Nome do responsável',{required:true}),field('kind','Tipo de acesso',{options:allowedRoles,value:c.service_mode==='assistido'?'ws':'empresa'}),referenceField()],'Conceder acesso',async b=>{
        if(!confirm('Conceder acesso aos dados de ponto de '+c.name+' à conta indicada?'))return;
        await perform(base+'/assign',b,'Acesso concedido.');
      }));
      staff.append(assign);panel.append(staff,reportSettingsSection(c.id));
    }draw();
  }catch(e){if(session===epoch&&me?.master)host.replaceChildren(el('p',e.message||'Painel Master indisponível.','clock-warning'));}
}
function reportSettingsSection(c){
  const card=section('Destinatários e envio mensal','report-settings-card'),content=el('div');
  const session=epoch;
  const current=()=>card.isConnected&&session===epoch;
  append(card,el('p','Somente destinatários autorizados poderão receber o PDF. A programação fica pausada após alterações na lista.','muted'),content);
  async function loadSettings(){
    content.replaceChildren(el('p','Consultando programação…','subtle'));
    try{
      const data=await api('/companies/'+encodeURIComponent(c)+'/report-settings');
      if(!current())return;
      draw(data);
    }catch(e){if(current())content.replaceChildren(el('p',e.message,'clock-warning'));}
  }
  const change=async(route,payload,message)=>{await api('/companies/'+encodeURIComponent(c)+'/'+route,payload);if(current()){await loadSettings();status(message);}};
  function referenceField(label='Referência da autorização'){return field('reference',label,{required:true,max:250});}
  function draw(data){
    content.replaceChildren();
    const s=data.schedule;
    append(content,append(el('div','','row'),el('strong','Envio mensal'),el('span',s.enabled?(data.mailConfigured?'Habilitado':'Habilitado, SMTP indisponível'):'Pausado','pill '+(s.enabled&&data.mailConfigured?'':'pending'))),
      el('p',data.mailConfigured?'SMTP configurado no servidor; aceite real ainda depende do serviço de e-mail.':'SMTP indisponível. Nenhum envio automático será realizado.','subtle'));
    if(s.enabled)content.append(el('p','Dia '+s.day+' às '+s.time+' · '+s.timezone+' · competência anterior · início '+s.first_cycle,'subtle'));
    const recipients=el('div');
    if(!data.recipients.length)recipients.append(el('p','Nenhum destinatário cadastrado.','subtle'));
    for(const r of data.recipients){
      const row=append(el('div','','item'),append(el('div','','row'),el('strong',r.name),el('span',r.active?'Autorizado':'Revogado','pill '+(r.active?'':'ended'))),el('p',r.email,'subtle'));
      if(data.canManage&&r.active){
        const rev=el('details','','statement-group');rev.append(el('summary','Revogar destinatário'),form([referenceField('Motivo da revogação')],'Revogar',async b=>{
          if(confirm('Revogar este destinatário e pausar a programação?'))await change('report-recipient/disable',{id:r.id,...b},'Destinatário revogado e programação pausada.');
        }));row.append(rev);
      }recipients.append(row);
    }content.append(recipients);
    if(data.canManage){
      const add=el('details','','statement-group');
      add.append(el('summary','Cadastrar destinatário autorizado'),form([field('name','Nome do destinatário',{required:true}),field('email','E-mail autorizado',{type:'email',max:254,required:true}),field('email_confirm','Repita o e-mail',{type:'email',max:254,required:true}),referenceField()],'Autorizar destinatário',async b=>{
        if(confirm('Autorizar '+b.email+' a receber relatórios desta empresa? A programação será pausada.'))await change('report-recipient',b,'Destinatário autorizado. Revise e habilite a programação quando estiver pronta.');
      }));content.append(add);
      const schedule=el('details','','statement-group'),zones=Object.fromEntries([...new Set([s.timezone,'America/Campo_Grande','America/Sao_Paulo','America/Cuiaba','America/Manaus','America/Rio_Branco','America/Boa_Vista'])].map(z=>[z,z]));
      const day=field('day','Dia do mês (1 a 28)',{type:'number',required:true,value:String(s.day)});day.querySelector('input').min=1;day.querySelector('input').max=28;
      schedule.append(el('summary','Programar envio mensal'),form([field('enabled','Estado',{options:{0:'Pausado',1:'Habilitado'},value:String(s.enabled)}),day,field('time','Horário',{type:'time',required:true,value:s.time}),field('timezone','Fuso horário',{options:zones,value:s.timezone}),referenceField()],'Salvar programação',async b=>{
        const enabled=b.enabled==='1';if(enabled&&!data.mailConfigured)throw Error('Configure SMTP no servidor antes de habilitar.');
        if(enabled&&!confirm('Habilitar envio mensal da competência anterior para os destinatários ativos?'))return;
        await change('report-schedule',{enabled,day:Number(b.day),time:b.time,timezone:b.timezone,reference:b.reference,version:s.version},'Programação salva.');
      }));content.append(schedule);
    }else content.append(el('p','Operador WS: somente leitura de destinatários e programação. A autorização cabe ao Master ou RH interno.','note'));
    const history=el('details','','statement-group');history.append(el('summary','Histórico de envios ('+data.deliveries.length+')'));
    const labels={enviado:'Aceito pelo SMTP',enviando:'Em processamento',falhou:'Falha de preparação',incerto:'Entrega incerta',cancelado:'Cancelado'};
    for(const d of data.deliveries)history.append(append(el('div','','item'),append(el('div','','row'),el('strong',d.month+' · '+d.recipient_name),el('span',labels[d.status]??d.status,'pill '+(d.status==='enviado'?'':'pending'))),el('p',d.email+' · '+fmt(d.updated_at),'subtle'),el('p',d.result,'subtle')));
    if(!data.deliveries.length)history.append(el('p','Nenhum envio registrado.','muted'));
    content.append(history);
  }
  void loadSettings();return card;
}
function contactFields(profile={}){
  const phone=field('whatsapp','WhatsApp (DDD e número)',{type:'tel',max:32,value:profile.whatsapp??''});
  phone.querySelector('input').placeholder='(67) 99999-0000 ou +55…';
  return [phone,field('contact_email','E-mail de contato',{type:'email',max:254,value:profile.contact_email??''})];
}
function driverFields(profile={}){
  return [field('name','Nome completo',{required:true,value:profile.name??''}),...contactFields(profile),field('registration','Matrícula',{max:50,value:profile.registration??''}),field('cargo','Cargo',{max:100,value:profile.cargo??'Motorista carreteiro'}),field('admission','Data de admissão',{type:'date',value:profile.admission??''}),field('unit','Unidade',{value:profile.unit??''}),field('vehicles','Veículos',{max:500,value:profile.vehicles??''})];
}
function monthlyReportSection(c){
  const card=section('Relatório mensal da empresa','statement-card');
  card.append(el('p','Consolida os pontos e o calendário dos colaboradores desta empresa, sem contatos pessoais ou rastreamento.','muted'));
  const result=el('p','','subtle');
  const f=form([field('month','Competência',{type:'month',value:localDate(new Date()).slice(0,7),required:true})],'Baixar relatório mensal (CSV)',async b=>{
    result.textContent='Preparando relatório…';
    try{
      const report=await api('/companies/'+encodeURIComponent(c)+'/monthly-report?'+new URLSearchParams(b));
      if(selected!==c||!card.isConnected)return;
      const url=URL.createObjectURL(new Blob([makeMonthlyCsv(report,kinds)],{type:'text/csv;charset=utf-8'}));
      const a=el('a');a.href=url;a.download='Relatorio-mensal-'+report.company.id+'-'+report.period.month+'.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
      result.textContent='Relatório de '+report.workers.length+' colaborador(es) preparado. Confira o arquivo e o destinatário antes de enviar.';
    }catch(e){result.textContent='Não foi possível preparar o relatório.';throw e;}
  });
  const pdf=button('Baixar relatório em PDF',ev=>busy(ev.currentTarget,async()=>{
    const month=f.elements.month.value;if(!/^\d{4}-\d{2}$/.test(month))throw Error('Selecione a competência.');
    const session=epoch;result.textContent='Gerando PDF…';
    const response=await fetch('/api/companies/'+encodeURIComponent(c)+'/monthly-report/pdf?'+new URLSearchParams({month}),{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(60000)});
    if(session!==epoch||selected!==c||!card.isConnected)return;
    if(response.status===401){logout('Sessão encerrada.');throw Error('Entre novamente.');}
    if(!response.ok||!response.headers.get('Content-Type')?.startsWith('application/pdf')){const error=await response.json().catch(()=>({}));throw Error(error.error??'PDF indisponível.');}
    const blob=await response.blob();if(session!==epoch||selected!==c||!card.isConnected)return;
    const url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download='Relatorio-'+c+'-'+month+'.pdf';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);result.textContent='PDF preparado para conferência e envio.';
  }),'quiet');
  append(card,f,pdf,result,el('p','Exportação técnica de homologação. Não é enviada automaticamente e não substitui documento oficial ou folha de pagamento.','note'));
  return card;
}
function render(d,c,p){
  const {company,member}=d,profile=member.profile,admin=member.role==='rh',wsOperator=admin&&member.rh_kind==='ws';
  correctionEditor=null;
  $('dashboardTitle').textContent=admin?'Painel de ponto':'Minha Empresa';
  $('brandName').textContent=admin?'Painel de ponto':'Jornada na Estrada';$('brandCaption').textContent=admin?'Ecossistema WS':'Registro de ponto';
  $('identity').hidden=admin;

  const header=section(company.name,'company');
  append(header,badge(member.status),el('p',admin?(wsOperator?'Operador WS · atendimento assistido':'Administração de RH'):profile.cargo||'Motorista','muted'),el('p','Código: '+company.id,'subtle'));
  if(admin&&company.service_mode)header.append(el('p',company.service_mode==='assistido'?'Atendimento assistido WS':'Gestão própria da empresa','subtle'));
  p.append(header);
  if(member.status==='convidado'){
    const card=section('Confirme seu vínculo');append(card,el('p','Você recebeu um convite desta empresa. Revise seus dados antes de confirmar.'),item('Colaborador',profile.name),item('Matrícula',profile.registration),item('WhatsApp',profile.whatsapp),item('E-mail de contato',profile.contact_email),button('Aceitar vínculo',ev=>{if(confirm('Confirmar seu vínculo com '+company.name+'?'))void busy(ev.currentTarget,()=>mutate(c,'accept',{},'Vínculo confirmado.'));},'primary'));p.append(card);return;
  }
  if(admin&&member.status==='ativo')p.append(calendarSection(d,c),alertSection(c),monthlyReportSection(c),reportSettingsSection(c),statementSection(d,c));
  if(member.status==='ativo'||(member.status==='encerrado'&&member.role==='motorista'))p.append(punchSection(d,c));
  if(!admin&&(member.status==='ativo'||member.status==='encerrado'))p.append(calendarSection(d,c));
  if(!admin&&member.status==='ativo')p.append(reminderSection(c));
  if(!admin&&(member.status==='ativo'||member.status==='encerrado'))p.append(statementSection(d,c));
  const functional=section('Meus dados funcionais');functional.append(append(el('div','','grid'),item('Colaborador',profile.name),item('Matrícula',profile.registration),item('Cargo',profile.cargo),item('Admissão',profile.admission),item('Unidade',profile.unit),...(!admin?[item('WhatsApp',profile.whatsapp),item('E-mail de contato',profile.contact_email),item('Veículos',profile.vehicles)]:[])));p.append(functional);
  if(!admin&&member.status==='ativo'){const contacts=section('Atualizar meus contatos');contacts.append(form(contactFields(profile),'Salvar contatos',b=>mutate(c,'my-contact',b,'Contatos atualizados.')));p.append(contacts);}
  if(member.status==='encerrado'){p.append(append(section('Histórico de vínculo'),el('p','Encerrado em '+fmt(member.ended_at)+'. Novas solicitações estão indisponíveis.')));p.append(corrections(d,c,false));return;}
  const cp=company.profile;
  const info=section('Informações da empresa');append(info,append(el('div','','grid'),item('Unidade',cp.unit),item('Regras de jornada',cp.rules),item('Contatos do RH',cp.contacts),item('Comunicados',cp.notices),item('Documentos e orientações',cp.documents)));p.append(info);
  if(member.role==='rh'){
    if(!wsOperator){const edit=section('Gerenciar informações');edit.append(form(['unit','rules','contacts','notices','documents'].map((k,i)=>field(k,['Unidade','Regras de jornada','Contatos','Comunicados','Documentos e orientações'][i],{type:k==='unit'?'text':'textarea',max:k==='unit'?120:k==='contacts'?2000:4000,value:cp[k]??''})),'Salvar informações',b=>mutate(c,'profile',b,'Informações atualizadas.')));p.append(edit);}
    const invite=section('Convidar motorista');invite.append(el('p','O motorista encontra seu identificador nesta área. O convite será vinculado à conta informada.','muted'),form([field('uid','Identificador da conta',{max:128,required:true}),...driverFields({cargo:'Motorista carreteiro'})],'Enviar convite',b=>mutate(c,'invite',b,'Convite criado. O motorista deverá aceitá-lo.')));p.append(invite);
    const roster=section('Colaboradores');
    for(const m of d.members){
      const row=append(el('div','','item'),append(el('div','','row'),el('strong',m.profile.name||m.uid),badge(m.status)),el('p',m.profile.cargo+' · '+(m.profile.registration||'Sem matrícula'),'subtle'));
      if(m.role==='rh')row.append(el('p',m.rh_kind==='ws'?'Operador WS autorizado':'RH da empresa','subtle'));
      if(m.role==='motorista'){
        row.append(el('p','WhatsApp: '+(m.profile.whatsapp||'Não informado'),'subtle'),el('p','E-mail: '+(m.profile.contact_email||'Não informado'),'subtle'));
        if(m.status!=='encerrado'){
          const actions=el('div','','actions');
          if(/^\+[1-9]\d{7,14}$/.test(m.profile.whatsapp??'')){
            const a=el('a','Abrir WhatsApp','contact-link');a.href='https://wa.me/'+m.profile.whatsapp.slice(1);a.target='_blank';a.rel='noopener noreferrer';actions.append(a);
          }
          const editor=el('details','','statement-group');editor.append(el('summary','Editar cadastro'),form(driverFields(m.profile),'Salvar dados',b=>mutate(c,'driver-profile',{uid:m.uid,...b},'Cadastro atualizado.')));
          if(!wsOperator)actions.append(button('Encerrar vínculo',ev=>{if(confirm('Encerrar o vínculo de '+m.profile.name+'?'))void busy(ev.currentTarget,()=>mutate(c,'end',{uid:m.uid},'Vínculo encerrado.'));},'danger'));
          row.append(actions,editor);
        }
      }
      roster.append(row);
    }
    p.append(roster);
    p.append(corrections(d,c,true));
    const logs=section('Histórico de ações');if(!d.audit.length)logs.append(el('p','Nenhuma ação registrada.','muted'));for(const a of d.audit)logs.append(append(el('div','','item'),el('strong',a.action.replaceAll('_',' ')),el('p',fmt(a.at)+' · '+a.actor_uid,'subtle')));p.append(logs);
  }else{
    p.append(correctionSection(c),corrections(d,c,false));
  }
}
function alertSection(c){
  const card=section('Notificações de ponto','point-alert-card');
  const note=el('p','Consultando pendências…','muted'), rows=el('div');
  const filterLabel=field('alert_status','Exibir',{options:{open:'Pendências abertas',resolved:'Regularizadas'},value:'open'}),filter=filterLabel.querySelector('select');
  const view={company:c,card,note,rows,filter,loading:false};alertView=view;
  filter.addEventListener('change',()=>{view.rows.replaceChildren();void refreshAlerts(view);});
  append(card,note,filterLabel,button('Atualizar notificações',()=>refreshAlerts(view),'quiet'),rows,
    el('p','Possíveis omissões, não infrações confirmadas. A análise considera apenas pontos recebidos e ajustes aprovados; dias sem nenhuma marcação exigem escala cadastrada.','note'));
  void refreshAlerts(view);return card;
}
async function refreshAlerts(view=alertView){
  if(!view||view!==alertView||view.company!==selected||view.loading||!navigator.onLine)return;
  view.loading=true;const resolved=view.filter.value==='resolved';
  try{
    const data=await api('/companies/'+encodeURIComponent(view.company)+'/alerts'+(resolved?'?resolved=1':''));
    if(view!==alertView||view.company!==selected||resolved!==(view.filter.value==='resolved'))return;
    view.note.textContent=data.open+' pendência(s) aberta(s) · '+data.unread+' não lida(s)'+(data.skipped?' · Análise incompleta para '+data.skipped+' colaborador(es)':'');
    view.rows.replaceChildren();
    if(!data.alerts.length)view.rows.append(el('p','Nenhuma notificação nesta categoria.','muted'));
    for(const a of data.alerts){
      const row=append(el('article','','item'),append(el('div','','row'),el('strong',a.driver_name||a.uid),el('span',a.resolved_at?'Regularizada':a.read_at?'Lida':'Nova','pill '+(a.resolved_at||a.read_at?'':'pending'))),
        el('p',a.local_day.split('-').reverse().join('/')+(a.registration?' · Matrícula '+a.registration:''),'subtle'),el('p',a.reason));
      if(a.resolved_at)row.append(el('p','Regularizada em '+fmt(a.resolved_at),'subtle'));
      if(!a.read_at)row.append(button('Marcar como lida',ev=>busy(ev.currentTarget,async()=>{
        await api('/companies/'+encodeURIComponent(view.company)+'/alerts/'+a.id+'/read',{});await refreshAlerts(view);
      }),'quiet'));
      view.rows.append(row);
    }
    if(data.truncated)view.rows.append(el('p','Exibindo as 100 notificações mais recentes desta categoria.','note'));
  }catch{if(view===alertView)view.note.textContent='Não foi possível atualizar as notificações.';}
  finally{view.loading=false;if(view===alertView&&resolved!==(view.filter.value==='resolved'))void refreshAlerts(view);}
}
function reminderSection(c){
  const card=section('Meus lembretes de ponto','reminder-card'),key=reminderKey(me.uid,c);
  const list=el('div'),note=el('p','Horários locais do aparelho. Programação privada, não enviada à empresa.','muted'),banner=el('div','','reminder-banner');banner.hidden=true;
  const view={key,uid:me.uid,company:c,card,banner,list,rows:[]};reminderView=view;
  const permissionNote=el('p','','subtle');
  function permissionStatus(){
    permissionNote.textContent=!('Notification' in window)?'Este navegador não oferece notificações do sistema.':Notification.permission==='granted'?'Notificações do sistema permitidas.':Notification.permission==='denied'?'Notificações bloqueadas nas configurações do navegador.':'Ative as notificações para receber avisos do sistema enquanto a página estiver em execução.';
  }
  function draw(){
    list.replaceChildren();
    if(!view.rows.length)list.append(el('p','Nenhum lembrete programado.','muted'));
    for(const r of view.rows){
      const row=append(el('div','','item'),append(el('div','','row'),el('strong',r.time+' · '+kinds[r.type]),el('span',r.enabled?'Ativo':'Pausado','pill '+(r.enabled?'':'ended'))),
        el('p',r.days.map(d=>WEEKDAYS[d]).join(', ')+' · '+(r.advance?r.advance+' min antes':'No horário'),'subtle'),
        append(el('div','','actions'),button(r.enabled?'Pausar':'Reativar',ev=>busy(ev.currentTarget,async()=>save(view.rows.map(x=>x.id===r.id?{...x,enabled:!x.enabled}:x))),'quiet'),
          button('Excluir',ev=>busy(ev.currentTarget,async()=>{if(confirm('Excluir este lembrete?'))save(view.rows.filter(x=>x.id!==r.id));}),'danger')));
      list.append(row);
    }
  }
  function save(rows){view.rows=saveReminders(localStorage,key,rows);draw();}
  let available=true;
  try{view.rows=loadReminders(localStorage,key);}catch{available=false;note.textContent='Programação local indisponível. Verifique o armazenamento deste navegador.';}
  const dayBox=el('fieldset','','reminder-days');dayBox.append(el('legend','Dias da semana'));
  for(let i=0;i<7;i++){const check=el('input');check.type='checkbox';check.name='weekday';check.value=String(i);check.checked=i>0&&i<6;dayBox.append(append(el('label'),check,el('span',WEEKDAYS[i])));}
  const types=Object.fromEntries(REMINDER_TYPES.map(k=>[k,kinds[k]]));
  const f=form([field('type','Tipo de ponto',{options:types,value:'inicio_jornada'}),field('time','Horário da marcação',{type:'time',required:true}),dayBox,field('advance','Antecedência',{options:{0:'No horário',5:'5 minutos antes',10:'10 minutos antes',15:'15 minutos antes',30:'30 minutos antes',60:'1 hora antes'},value:'10'})],'Adicionar lembrete',async b=>{
    const days=[...dayBox.querySelectorAll('input:checked')].map(x=>Number(x.value));
    const r=validateReminder({id:crypto.randomUUID(),type:b.type,time:b.time,days,advance:Number(b.advance),enabled:true});
    save([...view.rows,r]);status('Lembrete salvo neste dispositivo.');await checkReminders();
  });
  if(!available)for(const control of f.querySelectorAll('input,select,button'))control.disabled=true;
  const enable=button('Ativar notificações do aparelho',ev=>busy(ev.currentTarget,async()=>{
    if(!('Notification' in window))throw Error('Notificações indisponíveis neste navegador.');
    await Notification.requestPermission();permissionStatus();
  }),'quiet');
  enable.disabled=!('Notification' in window);permissionStatus();draw();
  append(card,note,banner,enable,permissionNote,list,f,el('p','Esta versão web verifica lembretes enquanto a página e a sessão estão ativas. Com o app fechado ou suspenso pelo Android, o aviso pode não chegar; alarmes nativos serão necessários para essa garantia. Não registra pontos automaticamente.','note'));
  return card;
}
async function checkReminders(){
  const view=reminderView;
  if(!view||view.uid!==me?.uid||view.company!==selected||!view.card.isConnected||reminderBusy)return;
  reminderBusy=true;
  try{
    const rows=loadReminders(localStorage,view.key);
    for(const due of dueReminders(rows)){
      if(view!==reminderView||view.uid!==me?.uid)break;
      const claim=()=>claimReminder(localStorage,view.key,due.occurrence);
      const granted=navigator.locks?await navigator.locks.request(view.key+':lock',claim):claim();
      if(!granted||view!==reminderView||view.uid!==me?.uid)continue;
      const message='Lembrete: '+kinds[due.reminder.type]+' às '+due.reminder.time+'. Confira a marcação quando for seguro.';
      view.banner.hidden=false;view.banner.append(append(el('div','','item'),el('strong',message),button('Dispensar',ev=>{ev.currentTarget.parentElement.remove();if(!view.banner.children.length)view.banner.hidden=true;},'quiet')));
      if('Notification' in window&&Notification.permission==='granted'){
        try{const registration=await navigator.serviceWorker?.getRegistration();
          if(view===reminderView&&registration)await registration.showNotification('Lembrete de ponto',{body:message,tag:'jornada:'+due.occurrence});
        }catch{/* In-app alert remains visible. */}
      }
    }
  }catch{/* Storage may be blocked. No reminder is claimed without persistence. */}
  finally{reminderBusy=false;}
}
function corrections(d,c,admin){
  const s=section(admin?'Solicitações dos colaboradores':'Minhas solicitações');if(!d.corrections.length)s.append(el('p','Nenhuma solicitação registrada.','muted'));
  for(const r of d.corrections){
    const driver=d.members?.find(m=>m.uid===r.uid)?.profile.name;
    const row=append(el('div','','item'),append(el('div','','row'),el('strong',kinds[r.event_type]??r.event_type),badge(r.status)),el('p',(admin?(driver||r.uid)+' · ':'')+(r.kind==='incluir'?'Inclusão':'Correção'),'subtle'));
    if(r.original_at)row.append(el('p','Original: '+fmt(r.original_at)),el('p','ID original: '+(r.original_event_id??'Solicitação anterior à nova versão'),'receipt-id'));
    append(row,el('p','Solicitado: '+(Number.isInteger(r.offset_minutes)?localTime(r.requested_at,r.offset_minutes):fmt(r.requested_at))),el('p','Motivo: '+r.reason),el('p','Enviado em '+fmt(r.created_at),'subtle'));
    if(r.review_note)row.append(el('p','Parecer: '+r.review_note),el('p','Analisado em '+fmt(r.reviewed_at),'subtle'));
    if(admin&&r.status==='pendente'){
      const legacy=!Number.isInteger(r.offset_minutes)||(r.kind==='corrigir'&&!r.original_event_id);
      if(legacy)row.append(el('p','Solicitação antiga sem referência verificável. Solicite reenvio.','clock-warning'));
      row.append(form([field('decision','Decisão',{options:legacy?{recusada:'Recusar e solicitar reenvio'}:{aprovada:'Aprovar solicitação',recusada:'Recusar solicitação'},value:legacy?'recusada':'aprovada'}),field('note','Parecer do RH',{type:'textarea',required:true,max:1000})],'Registrar decisão',b=>mutate(c,'corrections/'+r.id+'/review',b,b.decision==='aprovada'?'Ajuste aprovado no espelho técnico. Original preservado.':'Solicitação recusada.')));
    }
    s.append(row);
  }return s;
}
const localTime=(at,offset)=>{
  const shifted=new Date(Date.parse(at)+offset*60000);
  const sign=offset>=0?'+':'−',abs=Math.abs(offset);
  const zone=sign+String(Math.floor(abs/60)).padStart(2,'0')+':'+String(abs%60).padStart(2,'0');
  return shifted.toLocaleString('pt-BR',{timeZone:'UTC'})+' (UTC'+zone+')';
};
function downloadPunch(row,companyName){
  const r=row.receipt??null,p=row.payload;
  const content=[
    'JORNADA NA ESTRADA — '+(r?'RECIBO TÉCNICO DE RECEBIMENTO':'REGISTRO LOCAL NÃO CONFIRMADO'),
    'Empresa: '+companyName+' ('+row.company_id+')','Conta: '+row.uid,
    'Evento: '+(kinds[p.event_type]??p.event_type),
    'Horário original: '+localTime(p.captured_at,p.offset_minutes),
    'Identificador: '+p.event_id,
    ...(r?['Recebido pelo servidor: '+fmt(r.received_at),'Confirmação: '+r.receipt_id,'Integridade SHA-256: '+r.digest,'Verificação de horário: '+(r.clock_status==='revisar'?'Revisar com RH':'Sem alerta automático')]:['O servidor ainda não confirmou o recebimento.']),
    '',
    'Registro de homologação. Não é comprovante legal de registro eletrônico de ponto assinado.'
  ].join('\n');
  const url=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
  const a=el('a');a.href=url;a.download='Jornada-'+p.event_id+'.txt';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function serverRow(p){
  return {uid:p.uid,company_id:p.company_id,event_id:p.event_id,payload:{event_id:p.event_id,event_type:p.event_type,captured_at:p.captured_at,offset_minutes:p.offset_minutes},status:'confirmada',receipt:p};
}
async function refreshPunchRows(view){
  if(view!==punchView||!me||view.uid!==me.uid)return;
  const revision=(view.revision??0)+1;view.revision=revision;
  let local=[],storageError=false;
  try{if(!view.admin)local=(await queue.list(view.uid)).filter(r=>r.company_id===view.company);}
  catch{storageError=true;}
  if(view!==punchView||!me||view.uid!==me.uid||view.revision!==revision)return;
  const rows=new Map();
  for(const r of view.server)rows.set(r.uid+'|'+r.event_id,serverRow(r));
  for(const r of local){
    const key=r.uid+'|'+r.event_id,remote=rows.get(key);
    if(remote&&validReceipt(r,remote.receipt))continue;
    if(r.status!=='confirmada'&&remote)rows.set(key+'-pendente',r);
    else rows.set(key,r);
  }
  const list=[...rows.values()].sort((a,b)=>b.payload.captured_at.localeCompare(a.payload.captured_at)||b.event_id.localeCompare(a.event_id));
  const pending=list.filter(r=>r.status!=='confirmada').length;
  view.connection.textContent=(navigator.onLine?'Rede detectada':'Sem conexão')+(view.admin?'':' · '+pending+' marcação(ões) sem confirmação');
  view.connection.classList.toggle('pending',!navigator.onLine||pending>0);
  if(view.register)view.register.disabled=captureBusy||storageError;
  view.storageError.hidden=!storageError;view.history.replaceChildren();
  if(!list.length)view.history.append(el('p','Nenhuma marcação encontrada neste histórico.','muted'));
  for(const r of list){
    const confirmed=r.status==='confirmada', label=confirmed?'Confirmada pelo servidor':r.status==='falha'?'Falha de envio — preservada':'Salva no aparelho — pendente';
    const card=append(el('article','','punch-item'),append(el('div','','row'),el('strong',kinds[r.payload.event_type]??r.payload.event_type),el('span',label,'pill '+(confirmed?'':'pending'))),
      el('p',localTime(r.payload.captured_at,r.payload.offset_minutes),'punch-time'));
    if(view.admin)card.append(el('p',view.names.get(r.uid)||r.uid,'subtle'));
    if(confirmed)append(card,el('p','ID da marcação: '+r.event_id,'receipt-id'),el('p','Confirmação: '+r.receipt.receipt_id,'receipt-id'),el('p','Recebido: '+fmt(r.receipt.received_at),'subtle'),
      ...(r.receipt.clock_status==='revisar'?[el('p','Horário do dispositivo requer conferência do RH.','clock-warning')]:[]));
    else if(r.last_error)card.append(el('p',r.last_error,'subtle'));
    card.append(button(confirmed?'Baixar recibo técnico':'Baixar registro local',()=>downloadPunch(r,view.name),'quiet'));
    if(confirmed&&!view.admin&&view.active)card.append(button('Solicitar ajuste',()=>prepareCorrection(r,view.company),'quiet'));
    view.history.append(card);
  }
  view.more.hidden=!view.cursor;
}
async function loadPunchHistory(view,more=false){
  if(view!==punchView||view.loading||!navigator.onLine)return;
  view.loading=true;view.historyNote.textContent='Consultando confirmações…';
  try{
    const cursor=more&&view.cursor?'?cursor='+encodeURIComponent(view.cursor):'';
    const data=await api('/companies/'+encodeURIComponent(view.company)+'/punches'+cursor);
    if(view!==punchView)return;
    view.server=more?[...view.server,...data.punches]:data.punches;view.cursor=data.next_cursor;
    view.historyNote.textContent='Confirmações consultadas no servidor.';
    if(!view.admin){
      try{
        const local=(await queue.list(view.uid)).filter(r=>r.company_id===view.company&&r.status!=='confirmada');
        const byEvent=new Map(data.punches.map(r=>[r.event_id,r]));
        for(const r of local){
          const receipt=byEvent.get(r.event_id);
          if(validReceipt(r,receipt))await queue.update(r,()=>({status:'confirmada',receipt,last_error:'',blocked:false,next_attempt:0}));
        }
      }catch{view.storageError.hidden=false;}
    }
  }catch(e){if(view===punchView)view.historyNote.textContent='Consulta indisponível. Os registros locais foram preservados.';}
  finally{view.loading=false;if(view===punchView)await refreshPunchRows(view);}
}
async function syncPunches(retryAll=false){
  if(syncing||!me||!navigator.onLine)return;
  syncing=true;const current=me.uid,e=epoch;let attemptedCalendarUpdate=false;
  try{
    await flushQueue({queue,uid:current,retryAll,shouldContinue:()=>epoch===e&&me?.uid===current&&navigator.onLine,
      send:(c,p)=>api('/companies/'+encodeURIComponent(c)+'/punches',p),
      onChange:row=>{if(row.company_id===selected)attemptedCalendarUpdate=true;if(punchView)void refreshPunchRows(punchView);}
    });
  }catch{if(epoch===e)status('Não foi possível processar a fila local. Verifique o armazenamento do aparelho.',true);}
  finally{syncing=false;if(epoch===e&&punchView){await refreshPunchRows(punchView);if(attemptedCalendarUpdate)void calendarView?.refresh();}}
}
function punchSection(d,c){
  const admin=d.member.role==='rh',active=d.member.status==='ativo',scope={uid:me.uid,companyId:c};
  const card=section(admin?'Marcações dos colaboradores':'Registro de ponto','punch-card');
  const view={company:c,uid:me.uid,name:d.company.name,admin,active,names:new Map((d.members??[]).map(m=>[m.uid,m.profile.name||m.uid])),server:[],cursor:null,loading:false};
  punchView=view;
  view.connection=el('span','Consultando armazenamento…','pill');
  view.storageError=el('p','Armazenamento local indisponível. Não confie em registros que ainda não foram salvos.','clock-warning');view.storageError.hidden=true;
  append(card,view.connection,view.storageError);
  if(!admin&&active){
    const label=field('punch_type','Tipo de marcação',{options:kinds,value:'inicio_jornada'});
    const input=label.querySelector('select');
    view.register=button('Registrar ponto',async()=>{
      if(captureBusy||punchView!==view||me?.uid!==scope.uid)return;
      captureBusy=true;view.register.disabled=true;status();
      try{
        const at=new Date(),eventType=input.value;
        // Request storage persistence opportunistically; never pretend it was granted.
        if(navigator.storage?.persist)void navigator.storage.persist().catch(()=>{});
        const row=await capturePunch(queue,scope,eventType,at);
        if(punchView!==view||me?.uid!==scope.uid)return;
        status('Ponto salvo no aparelho às '+localTime(row.payload.captured_at,row.payload.offset_minutes)+'. Aguardando confirmação.');
        await refreshPunchRows(view);void syncPunches();
      }catch{if(punchView===view)status('O ponto NÃO foi salvo. Verifique o armazenamento e tente novamente.',true);}
      finally{captureBusy=false;if(punchView)void refreshPunchRows(punchView);}
    },'primary');
    append(card,label,view.register,el('p','A marcação utiliza o horário atual do dispositivo e fica em espera se não houver internet.','note'));
  }
  const tools=el('div','','actions');
  if(!admin)tools.append(button('Sincronizar agora',ev=>busy(ev.currentTarget,async()=>{
    if(!navigator.onLine)throw Error('Sem internet. Registros salvos permanecem no aparelho.');
    await syncPunches(true);await loadPunchHistory(view);
  }),'quiet'));
  tools.append(button('Consultar histórico',ev=>busy(ev.currentTarget,()=>loadPunchHistory(view)),'quiet'));
  view.historyNote=el('p',navigator.onLine?'Consultando histórico…':'Sem conexão. Mostrando registros salvos no dispositivo.','subtle');
  view.history=el('div','','punch-history');
  view.more=button('Carregar anteriores',ev=>busy(ev.currentTarget,()=>loadPunchHistory(view,true)),'quiet');view.more.hidden=true;
  append(card,tools,view.historyNote,view.history,view.more,el('p','Ambiente de validação. Recibo técnico não é comprovante legal assinado.','note'));
  void refreshPunchRows(view);void loadPunchHistory(view);return card;
}
function correctionSection(c){
  const card=section('Solicitar correção de ponto');
  card.append(el('p','Aprovação do RH gera um ajuste no espelho técnico sem alterar a marcação original.','muted'));
  const originalField=field('original_event_id','Identificador da marcação original',{max:36});
  const originalNote=el('p','Use Solicitar ajuste no histórico de marcações confirmadas ou informe o ID.','subtle');
  const f=form([field('kind','Tipo de solicitação',{options:{incluir:'Incluir ponto esquecido',corrigir:'Corrigir marcação existente'},value:'incluir'}),field('event_type','Marcação desejada',{options:kinds,value:'inicio_jornada'}),originalField,originalNote,field('requested_at','Horário solicitado',{type:'datetime-local',required:true}),field('reason','Justificativa',{type:'textarea',required:true,max:1000})],
    'Enviar solicitação',async b=>{
      const dt=new Date(b.requested_at);
      if(!Number.isFinite(dt.getTime()))throw Error('Informe o horário solicitado.');
      if(b.kind==='corrigir'&&!b.original_event_id)throw Error('Selecione a marcação original confirmada.');
      await mutate(c,'corrections',{kind:b.kind,event_type:b.event_type,original_event_id:b.kind==='corrigir'?b.original_event_id:null,requested_at:dt.toISOString(),offset_minutes:-dt.getTimezoneOffset(),reason:b.reason},'Solicitação registrada. Acompanhe pelo histórico.');
    });
  const kind=f.elements.kind,original=f.elements.original_event_id;
  const toggle=()=>{const correct=kind.value==='corrigir';originalField.hidden=!correct;originalNote.hidden=!correct;original.required=correct;original.disabled=!correct;};
  kind.addEventListener('change',toggle);toggle();
  correctionEditor={company:c,form:f,card,toggle,note:originalNote};
  card.append(f);return card;
}
function prepareCorrection(row,c){
  const e=correctionEditor;
  if(!e||e.company!==c||selected!==c||row.uid!==me?.uid)return;
  e.form.elements.kind.value='corrigir';e.toggle();
  e.form.elements.original_event_id.value=row.event_id;
  e.form.elements.event_type.value=row.payload.event_type;
  const shifted=new Date(Date.parse(row.payload.captured_at)-new Date(row.payload.captured_at).getTimezoneOffset()*60000);
  e.form.elements.requested_at.value=shifted.toISOString().slice(0,16);
  e.note.textContent='Original preservado: '+localTime(row.payload.captured_at,row.payload.offset_minutes)+'. O horário solicitado usa o fuso do aparelho que está editando.';
  e.card.scrollIntoView({block:'start',behavior:'smooth'});e.form.elements.reason.focus({preventScroll:true});
}
function localDate(date){return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,10);}
const calendarLabels={trabalhado:'Trabalhado',folga:'Folga registrada',pendente:'Lançamento solicitado',conflito:'Divergência',sem_registro:'Sem registro'};
const offLabels={pendente:'Aguardando lançamento pelo RH',confirmada:'Registrada',recusada:'Pedido antigo não lançado',cancelada:'Cancelada'};
function calendarSection(d,c){
  const admin=d.member.role==='rh',card=section('Calendário de jornada','calendar-card');
  const workers=(d.members??[]).filter(m=>m.role==='motorista'&&m.status!=='convidado');
  if(admin&&!workers.length){card.append(el('p','Nenhum colaborador com vínculo confirmado.','muted'));return card;}
  const memberLabel=admin?field('member','Colaborador',{options:Object.fromEntries(workers.map(m=>[m.uid,(m.profile.name||m.uid)+' · '+(m.profile.registration||'Sem matrícula')])),value:workers[0].uid,required:true}):null;
  const memberSelect=memberLabel?.querySelector('select');
  const today=localDate(new Date()),monthInput=el('input');monthInput.type='month';monthInput.value=today.slice(0,7);monthInput.min='1900-01';monthInput.max='2199-12';monthInput.setAttribute('aria-label','Mês do calendário');
  const monthName=el('h3','','calendar-month-name'), summary=el('div','','calendar-totals'), grid=el('div','','calendar-grid'), detail=el('div','','calendar-detail'), pendingList=el('div','','calendar-pending');
  const statusLine=el('p','','subtle');
  let revision=0,data=null,selectedDay=today,loading=false,writing=false,month=today.slice(0,7);
  const legend=el('div','','calendar-legend');
  for(const [key,label] of [['trabalhado','Trabalhado'],['folga','Folga'],['pendente','A lançar'],['conflito','Divergência'],['sem_registro','Sem registro']])
    legend.append(append(el('span','','calendar-legend-item'),el('i','','calendar-dot cal-'+key),el('span',label)));
  const prev=button('‹',()=>changeMonth(-1),'quiet calendar-nav'),next=button('›',()=>changeMonth(1),'quiet calendar-nav');
  prev.setAttribute('aria-label','Mês anterior');next.setAttribute('aria-label','Próximo mês');
  const refreshButton=button('Atualizar',()=>void loadCalendar(),'quiet');
  function changeMonth(delta){
    const [y,m]=month.split('-').map(Number),date=new Date(Date.UTC(y,m-1+delta,1)),value=date.toISOString().slice(0,7);
    if(value<'1900-01'||value>'2199-12')return;
    month=value;monthInput.value=value;selectedDay='';void loadCalendar();
  }
  function current(){return card.isConnected&&selected===c&&me?.uid===d.member.uid;}
  function titleMonth(){
    const date=new Date(month+'-01T00:00:00Z'),name=new Intl.DateTimeFormat('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'}).format(date);
    monthName.textContent=name.charAt(0).toUpperCase()+name.slice(1);
    prev.disabled=month==='1900-01';next.disabled=month==='2199-12';
  }
  function stateDay(day){return day.status==='folga'&&day.day>today?'Folga programada':calendarLabels[day.status];}
  async function loadCalendar(){
    const r=++revision;
    const requestedMonth=month,target=memberSelect?.value;
    loading=true;data=null;grid.replaceChildren();summary.replaceChildren();detail.replaceChildren();pendingList.replaceChildren();
    titleMonth();statusLine.textContent='Consultando calendário…';
    try{
      const params=new URLSearchParams({month:requestedMonth,...(target?{member:target}:{})});
      const result=await api('/companies/'+encodeURIComponent(c)+'/calendar?'+params);
      if(!current()||r!==revision)return;
      data=result;
      if(!result.days.some(x=>x.day===selectedDay))selectedDay=result.days[0]?.day;
      drawCalendar();statusLine.textContent='Dados do servidor atualizados.';
    }catch(e){if(current()&&r===revision)statusLine.textContent=e.message||'Calendário indisponível.';}
    finally{if(r===revision)loading=false;}
  }
  function drawCalendar(){
    if(!data)return;
    const {totals}=data,scheduled=data.days.filter(day=>day.status==='folga'&&day.day>today).length;
    summary.replaceChildren(
      append(el('div','','calendar-total'),el('strong',String(totals.worked),'calendar-total-worked'),el('span','Dias trabalhados')),
      append(el('div','','calendar-total'),el('strong',String(totals.off),'calendar-total-off'),el('span','Dias de folga'),...(scheduled?[el('small',scheduled+' programada(s)')]:[])));
    grid.replaceChildren();
    for(const w of ['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'])grid.append(el('span',w,'calendar-weekday'));
    const weekday=(new Date(data.period.from+'T00:00:00Z').getUTCDay()+6)%7;
    for(let i=0;i<weekday;i++)grid.append(el('div','','calendar-empty'));
    for(const day of data.days){
      const classes=['calendar-day','cal-'+day.status,day.day===today?'calendar-today':'',day.day===selectedDay?'calendar-selected':''].filter(Boolean).join(' ');
      const b=button('',()=>{selectedDay=day.day;for(const x of grid.querySelectorAll('.calendar-day')){const active=x.dataset.date===selectedDay;x.classList.toggle('calendar-selected',active);x.setAttribute('aria-pressed',String(active));}drawDay();},classes);
      b.dataset.date=day.day;b.setAttribute('aria-pressed',String(day.day===selectedDay));
      b.setAttribute('aria-label',day.day.split('-').reverse().join('/')+': '+stateDay(day)+(day.alert_count||day.points.some(p=>p.clock_status==='revisar')?' · ponto a conferir':''));
      b.title=stateDay(day);b.append(el('span',String(Number(day.day.slice(-2))),'calendar-number'));
      if(day.alert_count||day.points.some(p=>p.clock_status==='revisar'))b.append(el('span','!','calendar-alert-mark'));
      else if(day.off?.status==='pendente'&&day.status==='trabalhado')b.append(el('span','•','calendar-alert-mark'));
      grid.append(b);
    }
    pendingList.replaceChildren();
    if(admin&&data.pending_count){
      const list=el('details','','statement-group');list.append(el('summary','Pedidos de lançamento neste mês ('+data.pending_count+')'));
      for(const p of data.pending)list.append(button(p.name+' · '+p.day.split('-').reverse().join('/'),()=>{if(![...memberSelect.options].some(o=>o.value===p.uid)){status('Colaborador fora da lista atual. Atualize o painel.',true);return;}memberSelect.value=p.uid;selectedDay=p.day;void loadCalendar();},'quiet calendar-request'));
      if(data.pending_count>data.pending.length)list.append(el('p','Exibindo até 100 solicitações.','note'));
      pendingList.append(list);
    }
    drawDay();
  }
  async function changeOff(day,action,note){
    if(writing||loading||!current()||!data)return;
    const r=revision,member=data.worker.uid;
    writing=true;
    try{
      await api('/companies/'+encodeURIComponent(c)+'/calendar/day-off',{member_id:member,day:day.day,action,note,version:day.off?.version??0});
      if(current()&&r===revision){await loadCalendar();status(action==='registrar'?'Folga registrada.':action==='solicitar'?'Pedido de lançamento enviado ao RH.':'Registro cancelado.');}
    }catch(e){
      if(current()&&r===revision){if(e.status===409)await loadCalendar();status(e.message,true);}
    }finally{writing=false;}
  }
  function drawDay(){
    detail.replaceChildren();
    const day=data?.days.find(x=>x.day===selectedDay);if(!day)return;
    append(detail,append(el('div','','row'),el('h3',day.day.split('-').reverse().join('/')),el('span',stateDay(day),'calendar-state cal-'+day.status)));
    if(day.status==='conflito')detail.append(el('p','Existem pontos neste dia e uma folga registrada. Os pontos continuam preservados; o RH deve conferir.','clock-warning'));
    if(day.alert_count||day.points.some(p=>p.clock_status==='revisar'))detail.append(el('p','Há marcações a conferir. Consulte o espelho e as pendências de ponto.','clock-warning'));
    if(day.points.length){
      for(const p of day.points)detail.append(append(el('div','','calendar-point'),el('strong',kinds[p.event_type]??p.event_type),el('span',localTime(p.at,p.offset_minutes)+(p.source==='ajuste'?' · Ajuste aprovado':''),'subtle')));
    }else detail.append(el('p','Nenhuma marcação confirmada neste dia.','muted'));
    if(day.off){
      detail.append(el('p','Folga: '+offLabels[day.off.status],'subtle'));
      if(day.off.request_note)detail.append(el('p',day.off.request_note,'subtle'));
      if(day.off.status==='confirmada')detail.append(el('p','Lançada por: '+(day.off.updated_by===data.worker.uid?'Motorista':'RH'),'subtle'));
      if(day.off.decision_note)detail.append(el('p','Observação do lançamento/correção: '+day.off.decision_note,'subtle'));
    }
    if(data.worker.status!=='ativo')return;
    const previous=day.off?.status,actions=[];
    if(previous!=='confirmada')actions.push(['registrar',previous==='pendente'?(admin?'Concluir lançamento':'Lançar agora'):'Registrar folga','primary']);
    if(!admin&&(!previous||['recusada','cancelada'].includes(previous)))actions.push(['solicitar','Pedir lançamento ao RH','quiet']);
    if(['pendente','confirmada'].includes(previous))actions.push(['cancelar',previous==='pendente'?'Cancelar pedido':(admin?'Corrigir registro de folga':'Cancelar registro de folga'),'danger']);
    if(!actions.length)return;
    const noteLabel=field('note','Observação (opcional)',{type:'textarea',max:500}),note=noteLabel.querySelector('textarea');
    const row=el('div','','actions');
    for(const [action,label,cls] of actions)row.append(button(label,ev=>busy(ev.currentTarget,async()=>{
      if(action==='registrar'&&day.points.length&&!confirm('Existem marcações neste dia. Registrar a folga manterá uma divergência visível. Continuar?'))return;
      if(action==='cancelar'){
        if(admin&&!note.value.trim())throw Error('Informe na observação o motivo da correção ou do cancelamento do pedido.');
        if(!confirm('Cancelar este registro ou pedido de lançamento? Os pontos não serão alterados.'))return;
      }
      await changeOff(day,action,note.value);
    }),cls));
    append(detail,noteLabel,row);
  }
  monthInput.addEventListener('change',()=>{const value=monthInput.value;if(!/^\d{4}-\d{2}$/.test(value)||value<'1900-01'||value>'2199-12'||Number(value.slice(-2))<1||Number(value.slice(-2))>12){monthInput.value=month;return;}month=value;selectedDay='';void loadCalendar();});
  memberSelect?.addEventListener('change',()=>{void loadCalendar();});
  if(memberLabel)card.append(memberLabel);
  append(card,append(el('div','','calendar-toolbar'),prev,monthName,next),append(el('div','','calendar-picker'),monthInput,refreshButton),summary,grid,legend,pendingList,statusLine,detail,
    el('p','Dias trabalhados = datas com ponto empresarial confirmado ou ajuste aprovado. Folgas registradas em azul, sem aprovação do RH; divergências com pontos contam como dia com marcação, não como folga. Dias sem registros não são considerados faltas ou folgas automaticamente. Marcações ainda não sincronizadas não entram na contagem.','note'));
  calendarView={refresh:()=>{if(current()&&!loading&&!writing&&!detail.querySelector('textarea')?.value.trim())return loadCalendar();}};
  void loadCalendar();return card;
}
function statementSection(d,c){
  const admin=d.member.role==='rh',card=section('Espelho de marcações','statement-card');
  card.append(el('p','Consulte apenas pontos empresariais. Não inclui GPS, velocidade, cronômetros ou histórico pessoal.','muted'));
  const members=(d.members??[]).filter(m=>m.role==='motorista'&&m.status!=='convidado');
  if(admin&&!members.length){card.append(el('p','Nenhum colaborador com vínculo confirmado.','muted'));return card;}
  const current=new Date(),first=new Date(current.getFullYear(),current.getMonth(),1);
  const options=Object.fromEntries(members.map(m=>[m.uid,(m.profile.name||m.uid)+' · '+(m.profile.registration||'Sem matrícula')]));
  const fields=[...(admin?[field('member','Colaborador',{options,value:members[0]?.uid,required:true})]:[]),field('from','Data inicial',{type:'date',value:localDate(first),required:true}),field('to','Data final',{type:'date',value:localDate(current),required:true})];
  const output=el('div','','statement-result');
  let result=null,revision=0;
  const download=button('Baixar CSV',()=>{
    if(!result||selected!==c||!card.isConnected)return;
    const url=URL.createObjectURL(new Blob([makeStatementCsv(result,kinds)],{type:'text/csv;charset=utf-8'}));
    const a=el('a');a.href=url;a.download='Espelho-tecnico-'+result.company.id+'-'+result.period.from+'-'+result.period.to+'.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  },'quiet');download.disabled=true;
  const f=form(fields,'Consultar espelho',async b=>{
    const requestedRevision=++revision;download.disabled=true;result=null;output.replaceChildren(el('p','Consultando…','muted'));
    try{
      const data=await api('/companies/'+encodeURIComponent(c)+'/statement?'+new URLSearchParams(b));
      if(selected!==c||!card.isConnected||revision!==requestedRevision)return;
      result=data;drawStatement(output,data);download.disabled=false;
    }catch(e){if(revision===requestedRevision)output.replaceChildren(el('p',e.message||'Consulta indisponível.','clock-warning'));throw e;}
  });
  f.addEventListener('change',()=>{revision++;result=null;download.disabled=true;output.replaceChildren();});
  append(card,f,download,output,el('p','Espelho técnico de homologação; não calcula folha ou direitos trabalhistas e não constitui documento oficial assinado.','note'));
  return card;
}
function drawStatement(output,data){
  output.replaceChildren();
  const totals=append(el('div','','grid'),item('Marcações originais',String(data.originals.length)),item('Marcações no espelho',String(data.effective.length)),item('Ajustes aprovados relacionados',String(data.adjustments.length)));
  append(output,el('h3',data.worker.name||data.worker.uid),el('p','Período: '+data.period.from+' a '+data.period.to,'subtle'),totals);
  const effective=el('section','','statement-group');effective.append(el('h3','Marcações consideradas'));
  let day='';
  for(const r of data.effective){
    if(r.local_day!==day){day=r.local_day;effective.append(el('h4',day.split('-').reverse().join('/'),'statement-day'));}
    const entry=append(el('div','','item'),append(el('div','','row'),el('strong',kinds[r.event_type]??r.event_type),el('span',r.source==='ajuste'?'Ajuste aprovado':'Original','pill')),el('p',localTime(r.at,r.offset_minutes)));
    if(r.clock_status==='revisar')entry.append(el('p','Horário a revisar','clock-warning'));
    effective.append(entry);
  }
  if(!data.effective.length)effective.append(el('p','Nenhuma marcação considerada no intervalo.','muted'));
  output.append(effective);
  const originals=el('details','','statement-group');originals.append(el('summary','Registros originais ('+data.originals.length+')'));
  for(const r of data.originals)append(originals,append(el('div','','item'),el('strong',kinds[r.event_type]??r.event_type),el('p',localTime(r.captured_at,r.offset_minutes)),el('p',r.adjustment_id?'Original preservado; substituído no espelho':'Original vigente','subtle'),el('p','ID '+r.event_id,'receipt-id')));
  const adjustments=el('details','','statement-group');adjustments.append(el('summary','Ajustes aprovados relacionados ('+data.adjustments.length+')'));
  for(const r of data.adjustments){
    const detail=append(el('div','','item'),el('strong',kinds[r.event_type]??r.event_type),el('p','Considerado: '+localTime(r.effective_at,r.offset_minutes)));
    if(r.original_at)detail.append(el('p','Original: '+(kinds[r.original_type]??r.original_type)+' · '+localTime(r.original_at,r.original_offset_minutes)),el('p','ID original: '+r.original_event_id,'receipt-id'));
    append(detail,el('p','Justificativa: '+r.reason),el('p','Parecer: '+r.review_note),el('p','Aprovação: '+fmt(r.approved_at)+' · '+r.reviewed_by,'subtle'));adjustments.append(detail);
  }
  output.append(originals,adjustments);
}
// Load configuration online; no credentials or user data are cached by the service worker.
async function loadConfig(){try{config=await fetch('/api/config',{signal:AbortSignal.timeout(10000)}).then(r=>r.json());if(!config.apiKey)throw Error();$('login').querySelector('button').disabled=false;}catch{status('Sem conexão para entrar. As marcações já salvas serão preservadas; reconecte para acessar sua conta.',true);$('login').querySelector('button').disabled=true;}}
await loadConfig();
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
window.addEventListener('online',()=>{if(!me)void loadConfig();else {void syncPunches();if(punchView)void loadPunchHistory(punchView);void calendarView?.refresh();}});
window.addEventListener('offline',()=>{if(punchView)void refreshPunchRows(punchView);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&me){void syncPunches();if(punchView)void loadPunchHistory(punchView);}});
setInterval(()=>{if(me&&navigator.onLine)void syncPunches();},30000);
setInterval(()=>void checkReminders(),15000);
setInterval(()=>{if(!document.hidden)void refreshAlerts();},60000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden){void checkReminders();void refreshAlerts();}});
