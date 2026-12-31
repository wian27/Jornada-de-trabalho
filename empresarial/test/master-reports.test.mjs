import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {createStore} from '../store.mjs';
import {createApp} from '../server.mjs';
import {firstCycle,dueMonth} from '../report-schedule.mjs';
import {runScheduledReports,createReportMailer} from '../report-mailer.mjs';
import {makeMonthlyPdf} from '../report-pdf.mjs';
const {PDFDocument}=createRequire(import.meta.url)('pdf-lib');
const recipient={name:'Responsável A',email:'rh@example.invalid',email_confirm:'rh@example.invalid',reference:'Autorização de teste'};
const when=new Date('2026-11-01T12:00:00Z'),due=new Date('2026-11-05T13:01:00Z');
const schedule={enabled:true,day:5,time:'09:00',timezone:'America/Campo_Grande',reference:'Autorização teste',version:0};
function seed(){
  const store=createStore(':memory:',{masterUids:['master']});
  store.provision('EMP-A','Transportadora A','rh-a');
  store.provision('EMP-B','Transportadora B','rh-b');
  store.setServiceMode('EMP-A','assistido',{actor:'master',reference:'Contrato teste'});
  store.assignRh('EMP-A','ws-a',{kind:'ws',actor:'master',reference:'Contrato teste'});
  store.invite('EMP-A','ws-a',{uid:'driver-a',name:'João da Silva',whatsapp:'(67) 90000-0000',contact_email:'driver@example.invalid'});
  store.accept('EMP-A','driver-a');
  store.recordPunch('EMP-A','driver-a',{event_id:randomUUID(),event_type:'inicio_jornada',captured_at:'2026-10-02T11:00:00.000Z',offset_minutes:-240});
  return store;
}
test('Master autenticado, atribuição auditada sem acesso implícito aos pontos, PDF e gestão de destinatários protegidos',async t=>{
  const store=seed();
  const app=createApp({store,verify:async token=>({uid:token}),config:{firebaseApiKey:'test'}});
  await new Promise(r=>app.listen(0,'127.0.0.1',r));t.after(async()=>{await new Promise(r=>app.close(r));store.close();});
  const root='http://127.0.0.1:'+app.address().port+'/api/';
  async function request(path,u,body,expected=200){
    const r=await fetch(root+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+u,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
    assert.equal(r.status,expected,await r.clone().text().then(x=>x.slice(0,140)));return r;
  }
  const a='companies/EMP-A/';
  assert.equal((await (await request('me','master')).json()).master,true);
  assert.equal((await (await request('me','ws-a')).json()).master,false);
  await request('master/companies','ws-a',undefined,403);
  const overview=await (await request('master/companies','master')).json();
  assert.equal(overview.companies.length,2);assert.ok(!JSON.stringify(overview).includes('driver@example.invalid'));
  await request('master/companies/EMP-A/assign','ws-a',{uid:'invasor',name:'Invasor',kind:'ws',reference:'fake'},403);
  await request('master/companies','master',{company_id:'EMP-C',name:'Empresa C',admin_uid:'rh-c',mode:'proprio',kind:'empresa',reference:'Contrato C'});
  await request('master/companies/EMP-A/assign','master',{uid:'ws-2',kind:'ws',name:'Operador 2',reference:'Contrato'});
  assert.equal(store.detail('EMP-A','ws-2').member.rh_kind,'ws');
  await request('master/companies/EMP-A/revoke','master',{uid:'ws-2',reference:'Fim da autorização'});
  await request(a+'monthly-report/pdf?month=2026-10','ws-2',undefined,403);
  await request(a+'monthly-report/pdf?month=2026-10','master',undefined,403);
  await request(a+'monthly-report/pdf?month=2026-10','driver-a',undefined,403);
  const res=await request(a+'monthly-report/pdf?month=2026-10','ws-a');
  assert.equal(res.headers.get('content-type'),'application/pdf');const pdf=await PDFDocument.load(await res.arrayBuffer());assert.ok(pdf.getPageCount()>=2);
  await request(a+'report-settings','driver-a',undefined,403);
  await request(a+'report-recipient','ws-a',recipient,403);
  await request(a+'report-recipient','rh-b',recipient,403);
  await request(a+'report-recipient','master',{...recipient,email_confirm:'other@example.invalid'},400);
  await request(a+'report-recipient','master',recipient);
  const settings=await (await request(a+'report-settings','ws-a')).json();assert.equal(settings.canManage,false);assert.equal(settings.recipients[0].email,recipient.email);
  assert.equal(settings.mailConfigured,false);
  await request(a+'report-schedule','rh-a',schedule,409);
  await request(a+'report-schedule','rh-a',{...schedule,enabled:false});
  assert.equal(store.reportSettings('EMP-A','rh-a').schedule.enabled,0);
  assert.ok(store.detail('EMP-A','rh-a').audit.some(a=>a.action==='acesso_rh_concedido'));
});
test('programação em fuso local, competência anterior, não dispara imediatamente após horário e não duplica',async()=>{
  assert.equal(firstCycle(schedule,when),'2026-11');
  assert.equal(firstCycle(schedule,due),'2026-12');
  assert.equal(dueMonth({...schedule,first_cycle:'2026-11'},new Date('2026-11-05T12:59:00Z')),null);
  assert.equal(dueMonth({...schedule,first_cycle:'2026-11'},due),'2026-10');
  assert.equal(dueMonth({...schedule,first_cycle:'2026-11'},new Date('2027-01-05T13:01:00Z')),'2026-12');
  assert.equal(await createReportMailer({}),null);
  const store=seed();
  try{
    store.addReportRecipient('EMP-A','master',recipient);
    store.saveReportSchedule('EMP-A','rh-a',schedule,{mailConfigured:true,at:when});
    const calls=[];
    const send=async ({recipient,report,pdf})=>{calls.push({email:recipient.email,month:report.period.month,company:report.company.id,pdf:pdf.subarray(0,4).toString()});};
    await runScheduledReports({store,send,at:new Date('2026-11-05T12:59:00Z')});assert.equal(calls.length,0);
    await Promise.all([runScheduledReports({store,send,at:due}),runScheduledReports({store,send,at:due})]);
    assert.deepEqual(calls,[{email:'rh@example.invalid',month:'2026-10',company:'EMP-A',pdf:'%PDF'}]);
    await runScheduledReports({store,send,at:new Date('2026-11-06T13:01:00Z')});assert.equal(calls.length,1);
    assert.equal(store.reportSettings('EMP-A','master').deliveries[0].status,'enviado');
    const current=store.reportSettings('EMP-A','rh-a');
    store.addReportRecipient('EMP-A','rh-a',{...recipient,email:'new@example.invalid',email_confirm:'new@example.invalid'});
    assert.equal(store.reportSettings('EMP-A','rh-a').schedule.enabled,0);
    assert.throws(()=>store.saveReportSchedule('EMP-A','rh-a',{...schedule,version:current.schedule.version},{mailConfigured:true,at:when}),{status:409});
    const next=store.reportSettings('EMP-A','master').schedule;
    store.saveReportSchedule('EMP-A','rh-a',{...schedule,version:next.version},{mailConfigured:true,at:when});
    // Revocation occurring during PDF production cancels the dispatch.
    const r=store.reportSettings('EMP-A','master').recipients.find(r=>r.email==='new@example.invalid');
    await runScheduledReports({store,send,at:due,makePdf:async report=>{store.disableReportRecipient('EMP-A','master',{id:r.id,reference:'Revogado'});return makeMonthlyPdf(report);}});
    assert.equal(calls.length,1);assert.ok(store.reportSettings('EMP-A','master').deliveries.some(d=>d.status==='cancelado'));
  }finally{store.close();}
});
test('falha SMTP inconclusiva é registrada sem reenvio automático; modo próprio pausa programação',async()=>{
  const store=seed();try{
    store.addReportRecipient('EMP-A','rh-a',recipient);
    store.saveReportSchedule('EMP-A','rh-a',schedule,{mailConfigured:true,at:when});
    let calls=0;const send=async()=>{calls++;throw Error('Timeout após envio');};
    await runScheduledReports({store,send,at:due});await runScheduledReports({store,send,at:due});
    assert.equal(calls,1);assert.equal(store.reportSettings('EMP-A','master').deliveries[0].status,'incerto');
    store.masterMode('master','EMP-A',{mode:'proprio',reference:'Fim do atendimento'});
    assert.equal(store.reportSettings('EMP-A','master').schedule.enabled,0);
    assert.throws(()=>store.reportSettings('EMP-A','ws-a'),{status:403});
  }finally{store.close();}
});
