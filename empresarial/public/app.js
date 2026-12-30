const $=id=>document.getElementById(id);
const el=(tag,txt='',cls='')=>{const n=document.createElement(tag);if(txt)n.textContent=txt;if(cls)n.className=cls;return n;};
const append=(p,...children)=>{p.append(...children);return p;};
const button=(label,fn,cls='')=>{const n=el('button',label,cls);n.type='button';n.addEventListener('click',fn);return n;};
const statuses={convidado:'Convite pendente',ativo:'Vínculo ativo',encerrado:'Vínculo encerrado',pendente:'Em análise',aprovada:'Aprovada',recusada:'Recusada'};
const kinds={inicio_jornada:'Início de jornada',inicio_refeicao:'Início de refeição',fim_refeicao:'Fim de refeição',inicio_repouso:'Início de repouso',fim_repouso:'Fim de repouso',fim_jornada:'Fim de jornada',outro:'Outro'};
const fmt=s=>s?new Date(s).toLocaleString('pt-BR'):'—';
let token='',me=null,selected='',epoch=0,config;
function status(message='',error=false){$('status').hidden=!message;$('status').textContent=message;$('status').classList.toggle('error',error);}
function logout(message=''){epoch++;token='';me=null;selected='';$('dashboard').hidden=true;$('logout').hidden=true;$('loginPanel').hidden=false;$('companyPanel').replaceChildren();$('companies').replaceChildren();$('login').reset();status(message);}
async function api(path,body){
  const sessionEpoch=epoch;
  const response=await fetch('/api'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json().catch(()=>({error:'Resposta indisponível.'}));
  if(sessionEpoch!==epoch)throw Error('Sessão encerrada.');
  if(response.status===401){logout('Sessão encerrada. Entre novamente.');throw Error('Entre novamente.');}
  if(!response.ok)throw Error(data.error??'Operação indisponível.');
  return data;
}
async function busy(b,action){if(b.disabled)return;b.disabled=true;const e=epoch;status();try{await action();}catch(err){if(e===epoch)status(err.message||'Não foi possível concluir.',true);}finally{b.disabled=false;}}
$('login').addEventListener('submit',ev=>{
  ev.preventDefault();const b=ev.target.querySelector('button');void busy(b,async()=>{
    const data=new FormData(ev.target),resp=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key='+encodeURIComponent(config.apiKey),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:String(data.get('email')).trim(),password:String(data.get('password')),returnSecureToken:true})});
    const auth=await resp.json();ev.target.password.value='';
    if(!resp.ok||!auth.idToken)throw Error('Não foi possível entrar. Confira os dados da sua conta.');
    token=auth.idToken;epoch++;try{await refresh();}catch(e){logout(e.message);throw e;}
    $('loginPanel').hidden=true;$('dashboard').hidden=false;$('logout').hidden=false;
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
  const c=selected,p=$('companyPanel');p.replaceChildren();
  if(!c)return;
  const d=await api('/companies/'+encodeURIComponent(c));if(c!==selected)return;render(d,c,p);
}
async function mutate(c,route,data,message){await api('/companies/'+encodeURIComponent(c)+'/'+route,data);if(c===selected)await refresh();status(message);}
function render(d,c,p){
  const {company,member}=d,profile=member.profile;
  const header=section(company.name,'company');
  append(header,badge(member.status),el('p',member.role==='rh'?'Administração de RH':profile.cargo||'Motorista','muted'),el('p','Código: '+company.id,'subtle'));
  p.append(header);
  if(member.status==='convidado'){
    const card=section('Confirme seu vínculo');append(card,el('p','Você recebeu um convite desta empresa. Revise seus dados antes de confirmar.'),item('Colaborador',profile.name),item('Matrícula',profile.registration),button('Aceitar vínculo',ev=>{if(confirm('Confirmar seu vínculo com '+company.name+'?'))void busy(ev.currentTarget,()=>mutate(c,'accept',{},'Vínculo confirmado.'));},'primary'));p.append(card);return;
  }
  const functional=section('Meus dados funcionais');functional.append(append(el('div','','grid'),item('Colaborador',profile.name),item('Matrícula',profile.registration),item('Cargo',profile.cargo),item('Admissão',profile.admission),item('Unidade',profile.unit),item('Veículos vinculados',profile.vehicles)));p.append(functional);
  if(member.status==='encerrado'){p.append(append(section('Histórico de vínculo'),el('p','Encerrado em '+fmt(member.ended_at)+'. Novas solicitações estão indisponíveis.')));p.append(corrections(d,c,false));return;}
  const cp=company.profile;
  const info=section('Informações da empresa');append(info,append(el('div','','grid'),item('Unidade',cp.unit),item('Regras de jornada',cp.rules),item('Contatos do RH e da frota',cp.contacts),item('Comunicados',cp.notices),item('Documentos e orientações',cp.documents)));p.append(info);
  if(member.role==='rh'){
    const edit=section('Gerenciar informações');edit.append(form(['unit','rules','contacts','notices','documents'].map((k,i)=>field(k,['Unidade','Regras de jornada','Contatos','Comunicados','Documentos e orientações'][i],{type:k==='unit'?'text':'textarea',max:k==='unit'?120:k==='contacts'?2000:4000,value:cp[k]??''})),'Salvar informações',b=>mutate(c,'profile',b,'Informações atualizadas.')));p.append(edit);
    const invite=section('Convidar motorista');invite.append(el('p','O motorista encontra seu identificador nesta área. O convite será vinculado à conta informada.','muted'),form([field('uid','Identificador da conta',{max:128,required:true}),field('name','Nome do colaborador',{required:true}),field('registration','Matrícula',{max:50}),field('cargo','Cargo',{value:'Motorista carreteiro',max:100}),field('admission','Data de admissão',{type:'date'}),field('unit','Unidade'),field('vehicles','Veículos autorizados',{max:500})],'Enviar convite',b=>mutate(c,'invite',b,'Convite criado. O motorista deverá aceitá-lo.')));p.append(invite);
    const roster=section('Colaboradores');for(const m of d.members){const row=append(el('div','','item'),append(el('div','','row'),el('strong',m.profile.name||m.uid),badge(m.status)),el('p',m.profile.cargo+' · '+(m.profile.registration||'Sem matrícula'),'subtle'));if(m.role==='motorista'&&m.status!=='encerrado')row.append(button('Encerrar vínculo',ev=>{if(confirm('Encerrar o vínculo de '+m.profile.name+'?'))void busy(ev.currentTarget,()=>mutate(c,'end',{uid:m.uid},'Vínculo encerrado.'));},'danger'));roster.append(row);}p.append(roster);
    p.append(corrections(d,c,true));
    const logs=section('Histórico de ações');if(!d.audit.length)logs.append(el('p','Nenhuma ação registrada.','muted'));for(const a of d.audit)logs.append(append(el('div','','item'),el('strong',a.action.replaceAll('_',' ')),el('p',fmt(a.at)+' · '+a.actor_uid,'subtle')));p.append(logs);
  }else{
    const request=section('Solicitar correção de ponto');request.append(el('p','A solicitação será analisada pelo RH. Ela não altera uma marcação oficial automaticamente.','muted'));
    const f=form([field('kind','Tipo de solicitação',{options:{incluir:'Incluir ponto esquecido',corrigir:'Corrigir horário existente'},value:'incluir'}),field('event_type','Marcação',{options:kinds,value:'inicio_jornada'}),field('original_at','Horário original (se for correção)',{type:'datetime-local'}),field('requested_at','Horário solicitado',{type:'datetime-local',required:true}),field('reason','Justificativa',{type:'textarea',required:true,max:1000})],'Enviar solicitação',async b=>{if(b.kind==='corrigir'&&!b.original_at)throw Error('Informe o horário original.');b.original_at=b.original_at?new Date(b.original_at).toISOString():null;b.requested_at=new Date(b.requested_at).toISOString();await mutate(c,'corrections',b,'Solicitação registrada. Acompanhe pelo histórico.');});request.append(f);p.append(request,corrections(d,c,false));
  }
}
function corrections(d,c,admin){
  const s=section(admin?'Solicitações dos colaboradores':'Minhas solicitações');if(!d.corrections.length)s.append(el('p','Nenhuma solicitação registrada.','muted'));
  for(const r of d.corrections){
    const driver=d.members?.find(m=>m.uid===r.uid)?.profile.name;
    const row=append(el('div','','item'),append(el('div','','row'),el('strong',kinds[r.event_type]??r.event_type),badge(r.status)),el('p',(admin?(driver||r.uid)+' · ':'')+(r.kind==='incluir'?'Inclusão':'Correção'),'subtle'));
    if(r.original_at)row.append(el('p','Original: '+fmt(r.original_at)));
    append(row,el('p','Solicitado: '+fmt(r.requested_at)),el('p','Motivo: '+r.reason),el('p','Enviado em '+fmt(r.created_at),'subtle'));
    if(r.review_note)row.append(el('p','Parecer: '+r.review_note),el('p','Analisado em '+fmt(r.reviewed_at),'subtle'));
    if(admin&&r.status==='pendente'){row.append(form([field('decision','Decisão',{options:{aprovada:'Aprovar solicitação',recusada:'Recusar solicitação'},value:'aprovada'}),field('note','Parecer do RH',{type:'textarea',required:true,max:1000})],'Registrar decisão',b=>mutate(c,'corrections/'+r.id+'/review',b,'Decisão registrada; ponto oficial não alterado.')));}
    s.append(row);
  }return s;
}
try{config=await fetch('/api/config').then(r=>r.json());if(!config.apiKey)throw Error();}catch{status('Autenticação indisponível. Tente novamente mais tarde.',true);$('login').querySelector('button').disabled=true;}
