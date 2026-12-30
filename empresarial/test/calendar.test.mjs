import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createStore} from '../store.mjs';
import {createApp} from '../server.mjs';
import {validDay,monthPeriod,summarizeCalendar} from '../calendar.mjs';

test('calendário mensal: 5 trabalhados, duas folgas, legenda sem inferir ausência; ano bissexto e virada de mês',()=>{
  const period=monthPeriod('2028-02');
  assert.equal(period.to,'2028-02-29');
  assert.equal(monthPeriod('2027-02').to,'2027-02-28');
  assert.equal(monthPeriod('2026-12').to,'2026-12-31');
  assert.equal(validDay('2026-02-29'),false);
  assert.throws(()=>monthPeriod('2028-13'));
  const dates=['01','02','03','04','05'].map(d=>'2028-02-'+d);
  const marks=dates.flatMap(local_day=>[{local_day,event_type:'inicio_jornada'},{local_day,event_type:'fim_jornada'}]);
  const offs=[{day:'2028-02-06',status:'confirmada'},{day:'2028-02-07',status:'confirmada'},{day:'2028-02-08',status:'pendente'}];
  const data=summarizeCalendar(period,marks,offs);
  assert.equal(data.days.length,29);assert.equal(data.totals.worked,5);assert.equal(data.totals.off,2);
  assert.equal(data.totals.pending,1);assert.equal(data.totals.unclassified,21);
  assert.deepEqual(data.days.slice(0,9).map(d=>d.status),['trabalhado','trabalhado','trabalhado','trabalhado','trabalhado','folga','folga','pendente','sem_registro']);
  const conflict=summarizeCalendar(period,[...marks,{local_day:'2028-02-06'}],offs,[{local_day:'2028-02-06'}]);
  assert.equal(conflict.days[5].status,'conflito');assert.equal(conflict.days[5].alert_count,1);
  assert.equal(conflict.totals.worked,6);assert.equal(conflict.totals.off,1);assert.equal(conflict.totals.conflict,1);
});
test('calendário HTTP: ambos os perfis, folga autônoma, RH como lançador, conflito por sincronização tardia, escopo, ajuste entre datas e histórico',async t=>{
  const store=createStore(':memory:');
  store.provision('EMP-A','Empresa A','rh-a');store.provision('EMP-B','Empresa B','rh-b');
  for(const [c,rh,u] of [['EMP-A','rh-a','driver-a'],['EMP-A','rh-a','driver-c'],['EMP-B','rh-b','driver-b']]){
    store.invite(c,rh,{uid:u,name:u});store.accept(c,u);
  }
  const app=createApp({store,config:{firebaseApiKey:'test'},verify:async token=>({uid:token,email:token+'@example.invalid'})});
  await new Promise(r=>app.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>app.close(r));store.close();});
  const base='http://127.0.0.1:'+app.address().port+'/api/companies/';
  async function req(c,u,route,b,status=200){
    const res=await fetch(base+c+'/'+route,{method:b===undefined?'GET':'POST',headers:{Authorization:'Bearer '+u,...(b===undefined?{}:{'Content-Type':'application/json'})},body:b===undefined?undefined:JSON.stringify(b)});
    const d=await res.json();assert.equal(res.status,status,JSON.stringify(d));return d;
  }
  const get=(u='driver-a',target,month='2026-12')=>req('EMP-A',u,'calendar?'+new URLSearchParams({month,...(target?{member:target}:{})}));
  const off=(day,action,version=0,extra={})=>({day,action,version,note:'Conferir escala',...extra});
  const route='calendar/day-off';
  const mark=(at,type)=>({event_id:randomUUID(),event_type:type,captured_at:at,offset_minutes:-240});
  const p=mark('2026-12-03T03:50:00.000Z','inicio_jornada');
  await req('EMP-A','driver-a','punches',p);
  await req('EMP-A','driver-a','punches',mark('2026-12-03T10:00:00.000Z','fim_jornada'));
  let cal=await get();assert.equal(cal.days[1].status,'trabalhado');assert.equal(cal.days[2].status,'trabalhado');
  assert.equal(cal.totals.worked,2);assert.equal(cal.days[0].status,'sem_registro');
  // Old approval/rejection actions are no longer available.
  await req('EMP-A','driver-a',route,off('2026-12-04','confirmar'),409);
  await req('EMP-A','driver-a',route,off('2026-12-04','solicitar',0,{member_id:'driver-c'}),403);
  await req('EMP-A','driver-a',route,off('2026-02-30','solicitar'),400);
  await req('EMP-A','driver-a',route,off('2026-12-04','solicitar',0,{gps:'não permitido'}),400);
  let row=await req('EMP-A','driver-a',route,off('2026-12-04','solicitar'));
  assert.equal(row.status,'pendente');
  cal=await get('rh-a','driver-a');assert.equal(cal.pending_count,1);assert.equal(cal.pending[0].uid,'driver-a');assert.equal(cal.days[3].status,'pendente');
  const other=await get('rh-a','driver-c');assert.equal(other.pending_count,1);assert.equal(other.days[3].status,'sem_registro');
  await req('EMP-A','driver-a','calendar?month=2026-12&member=driver-c',undefined,403);
  await req('EMP-A','rh-b','calendar?month=2026-12&member=driver-a',undefined,403);
  await req('EMP-B','rh-b',route,off('2026-12-04','registrar',1,{member_id:'driver-a'}),403);
  await req('EMP-A','rh-a',route,off('2026-12-04','registrar',0,{member_id:'driver-a'}),409);
  row=await req('EMP-A','rh-a',route,off('2026-12-04','registrar',1,{member_id:'driver-a'}));assert.equal(row.version,2);
  cal=await get();assert.equal(cal.days[3].status,'folga');assert.equal(cal.totals.off,1);
  assert.deepEqual(cal.days,(await get('rh-a','driver-a')).days);
  assert.equal(row.updated_by,'rh-a');assert.equal(row.requested_by,'driver-a');
  // The calendar cannot prevent or erase an actual point, even on a confirmed day off.
  await req('EMP-A','driver-a','punches',mark('2026-12-04T12:00:00.000Z','inicio_jornada'));
  cal=await get();assert.equal(cal.days[3].status,'conflito');assert.equal(cal.totals.worked,3);assert.equal(cal.totals.off,0);
  await req('EMP-A','rh-a',route,off('2026-12-04','cancelar',2,{member_id:'driver-a',note:''}),400);
  await req('EMP-A','driver-a',route,off('2026-12-04','cancelar',2));
  assert.equal((await get()).days[3].status,'trabalhado');
  // No approval: direct driver entry counts on both calendars immediately.
  row=await req('EMP-A','driver-a',route,off('2026-12-05','registrar'));
  assert.equal(row.status,'confirmada');assert.equal(row.updated_by,'driver-a');
  cal=await get();assert.equal(cal.days[4].status,'folga');assert.equal(cal.totals.off,1);
  assert.equal((await get('rh-a','driver-a')).days[4].status,'folga');
  // Driver can also complete or withdraw their own request without waiting for RH.
  await req('EMP-A','driver-a',route,off('2026-12-06','solicitar'));
  await req('EMP-A','driver-a',route,off('2026-12-06','registrar',1));
  await req('EMP-A','driver-a',route,off('2026-12-07','solicitar'));
  await req('EMP-A','rh-a',route,off('2026-12-07','recusar',1,{member_id:'driver-a'}),409);
  await req('EMP-A','driver-a',route,off('2026-12-07','cancelar',1));
  await req('EMP-A','rh-a',route,off('2026-12-08','registrar',0,{member_id:'driver-a'}));
  cal=await get();assert.equal(cal.days[4].status,'folga');assert.equal(cal.days[5].status,'folga');assert.equal(cal.days[6].status,'sem_registro');assert.equal(cal.days[7].status,'folga');assert.equal(cal.totals.off,3);
  // The driver may correct an RH-entered day off as well.
  await req('EMP-A','driver-a',route,off('2026-12-08','cancelar',1));
  assert.equal((await get()).days[7].status,'sem_registro');
  // A correction moving a punch to a different local date changes calendar without modifying original.
  const inc=await req('EMP-A','driver-a','corrections',{kind:'corrigir',event_type:'inicio_jornada',original_event_id:p.event_id,requested_at:'2026-12-03T04:10:00.000Z',offset_minutes:-240,reason:'Corrigir data'});
  await req('EMP-A','rh-a','corrections/'+inc.id+'/review',{decision:'aprovada',note:'Verificado'});
  cal=await get();assert.equal(cal.days[1].status,'sem_registro');assert.equal(cal.days[2].points.length,2);
  assert.ok(cal.days[2].points.some(p=>p.source==='ajuste'));assert.equal(cal.totals.worked,2);
  assert.equal((await get('driver-a',undefined,'2027-01')).days.length,31);
  const audit=store.detail('EMP-A','rh-a').audit;assert.ok(audit.some(a=>a.action==='folga_registrada'));
  store.end('EMP-A','rh-a','driver-a');
  assert.equal((await get()).days[4].status,'folga');
  await req('EMP-A','driver-a',route,off('2026-12-08','solicitar'),403);
  await req('EMP-A','rh-a',route,off('2026-12-08','registrar',0,{member_id:'driver-a'}),403);
});
