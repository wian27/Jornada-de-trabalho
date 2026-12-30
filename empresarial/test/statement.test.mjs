import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createStore } from '../store.mjs';
import { createApp } from '../server.mjs';
import { makeStatementCsv } from '../public/statement-export.js';

function seed(store){
  store.provision('EMP-A','Transportadora A','rh-a');
  store.provision('EMP-B','Transportadora B','rh-b');
  for(const [c,rh,m] of [['EMP-A','rh-a','driver-a'],['EMP-A','rh-a','driver-c'],['EMP-B','rh-b','driver-b']]){
    store.invite(c,rh,{uid:m,name:m,registration:m==='driver-a'?'42':'43'});store.accept(c,m);
  }
}
const payload=(at,type='inicio_jornada',offset=-240)=>({event_id:randomUUID(),event_type:type,captured_at:at,offset_minutes:offset});
test('espelho HTTP por período local, correção vinculada entre datas, preservação, inclusão e segregação',async t=>{
  const store=createStore(':memory:');seed(store);
  const app=createApp({store,config:{firebaseApiKey:'test'},verify:async t=>({uid:t,email:t+'@example.invalid'})});
  await new Promise(r=>app.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>app.close(r));store.close();});
  const base='http://127.0.0.1:'+app.address().port+'/api/companies/';
  async function request(c,u,route,b,status=200){
    const r=await fetch(base+c+'/'+route,{method:b===undefined?'GET':'POST',headers:{Authorization:'Bearer '+u,...(b===undefined?{}:{'Content-Type':'application/json'})},body:b===undefined?undefined:JSON.stringify(b)});
    const d=await r.json();assert.equal(r.status,status,JSON.stringify(d));return d;
  }
  const original=payload('2025-02-02T03:50:00.000Z','inicio_refeicao');
  const other=payload('2025-02-01T19:00:00.000Z','fim_jornada');
  const foreign=payload('2025-02-02T01:00:00.000Z');
  const a=await request('EMP-A','driver-a','punches',original);
  // Point came from 23:50 on the prior local day.
  await request('EMP-A','driver-a','punches',other);
  await request('EMP-A','driver-c','punches',foreign);
  await request('EMP-B','driver-b','punches',payload('2025-02-01T14:00:00.000Z'));
  await request('EMP-A','driver-a','punches',{...payload('2025-02-01T17:00:00.000Z'),gps:{latitude:0,longitude:0}},400);
  const q=(from,to,member)=>'statement?'+new URLSearchParams({from,to,...(member?{member}:{})});
  let view=await request('EMP-A','rh-a',q('2025-02-01','2025-02-01','driver-a'));
  assert.equal(view.originals.length,2);assert.equal(view.effective.length,2);
  assert.equal(view.originals.find(x=>x.event_id===original.event_id).local_day,'2025-02-01');
  assert.ok(view.originals.every(x=>x.uid==='driver-a'));
  await request('EMP-A','driver-a',q('2025-02-01','2025-02-01','driver-c'),undefined,403);
  await request('EMP-A','rh-a',q('2025-02-01','2025-02-01','driver-b'),undefined,403);
  await request('EMP-A','rh-b',q('2025-02-01','2025-02-01','driver-a'),undefined,403);
  await request('EMP-A','rh-a',q('2025-02-30','2025-03-01','driver-a'),undefined,400);
  await request('EMP-A','rh-a',q('2025-01-01','2025-12-31','driver-a'),undefined,400);
  const correction={kind:'corrigir',event_type:'fim_refeicao',original_event_id:original.event_id,requested_at:'2025-02-02T04:10:00.000Z',offset_minutes:-240,reason:'Data após meia-noite local'};
  await request('EMP-A','driver-a','corrections',{...correction,original_event_id:foreign.event_id},404);
  await request('EMP-A','driver-a','corrections',{...correction,original_at:'2020-01-01T00:00:00.000Z'},400);
  const corr=await request('EMP-A','driver-a','corrections',correction);
  await request('EMP-A','driver-a','corrections',correction,409);
  view=await request('EMP-A','driver-a',q('2025-02-01','2025-02-02'));
  assert.equal(view.adjustments.length,0);assert.equal(view.effective.length,2);
  await request('EMP-A','driver-a','corrections/'+corr.id+'/review',{decision:'aprovada',note:'x'},403);
  await request('EMP-B','rh-b','corrections/'+corr.id+'/review',{decision:'aprovada',note:'x'},404);
  const approval=await request('EMP-A','rh-a','corrections/'+corr.id+'/review',{decision:'aprovada',note:'Conferido'});
  assert.ok(approval.adjustment_id);
  await request('EMP-A','rh-a','corrections/'+corr.id+'/review',{decision:'aprovada',note:'Duplicado'},409);
  view=await request('EMP-A','rh-a',q('2025-02-01','2025-02-01','driver-a'));
  assert.equal(view.originals.length,2);assert.equal(view.effective.length,1);
  assert.equal(view.originals.find(x=>x.event_id===original.event_id).adjustment_id,approval.adjustment_id);
  assert.equal(view.adjustments.length,1);assert.equal(view.adjustments[0].original_at,a.captured_at);
  view=await request('EMP-A','driver-a',q('2025-02-02','2025-02-02'));
  assert.equal(view.originals.length,0);assert.equal(view.effective.length,1);
  assert.equal(view.effective[0].source,'ajuste');assert.equal(view.effective[0].event_type,'fim_refeicao');
  assert.equal(view.effective[0].local_day,'2025-02-02');
  assert.equal(view.adjustments[0].original_local_day,'2025-02-01');
  // A retry of original still returns its exact previously issued receipt.
  assert.deepEqual(await request('EMP-A','driver-a','punches',original),a);
  const inclusion={kind:'incluir',event_type:'inicio_jornada',original_event_id:null,requested_at:'2025-02-02T15:00:00.000Z',offset_minutes:-240,reason:'Ponto esquecido'};
  const inc=await request('EMP-A','driver-a','corrections',inclusion);
  const refused=await request('EMP-A','driver-a','corrections',{...inclusion,requested_at:'2025-02-02T16:00:00.000Z'});
  await request('EMP-A','rh-a','corrections/'+inc.id+'/review',{decision:'aprovada',note:'Inclusão confirmada'});
  await request('EMP-A','rh-a','corrections/'+refused.id+'/review',{decision:'recusada',note:'Sem confirmação'});
  view=await request('EMP-A','rh-a',q('2025-02-01','2025-02-02','driver-a'));
  assert.equal(view.originals.length,2);assert.equal(view.adjustments.length,2);assert.equal(view.effective.length,3);
  assert.ok(view.effective.every(x=>x.at!=='2025-02-02T16:00:00.000Z'));
  assert.ok(view.adjustments.every(x=>x.uid==='driver-a'));
  assert.equal(view.worker.registration,'42');
  store.end('EMP-A','rh-a','driver-a');
  assert.equal((await request('EMP-A','driver-a',q('2025-02-01','2025-02-02'))).effective.length,3);
  assert.equal((await request('EMP-A','rh-a',q('2025-02-01','2025-02-02','driver-a'))).effective.length,3);
});
test('migração mantém solicitações antigas, impede aplicação sem vínculo e protege ajustes aprovados',()=>{
  const dir=mkdtempSync(join(tmpdir(),'jornada-espelho-')),file=join(dir,'test.sqlite');
  let store=createStore(file);
  try{
    seed(store);store.close();
    const db=new DatabaseSync(file);
    const legacyId=randomUUID();
    db.exec('DROP INDEX corrections_member_original;ALTER TABLE corrections DROP COLUMN original_event_id;ALTER TABLE corrections DROP COLUMN offset_minutes;');
    db.prepare('INSERT INTO corrections VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(legacyId,'EMP-A','driver-a','corrigir','inicio_jornada','2025-01-01T10:00:00.000Z','2025-01-01T10:05:00.000Z','Registro antigo','pendente','2025-01-01T12:00:00.000Z',null,null,null);
    db.close();
    store=createStore(file);
    assert.equal(store.detail('EMP-A','driver-a').corrections[0].original_event_id,null);
    assert.throws(()=>store.review('EMP-A','rh-a',legacyId,{decision:'aprovada',note:'x'}),{status:409});
    assert.equal(store.detail('EMP-A','driver-a').corrections[0].status,'pendente');
    store.review('EMP-A','rh-a',legacyId,{decision:'recusada',note:'Reenviar com identificação'});
    const c=store.requestCorrection('EMP-A','driver-a',{kind:'incluir',event_type:'inicio_jornada',requested_at:'2025-01-01T10:00:00.000Z',offset_minutes:-240,reason:'Esquecido'});
    const adjustment=store.review('EMP-A','rh-a',c.id,{decision:'aprovada',note:'OK'});
    const check=new DatabaseSync(file);
    try{assert.throws(()=>check.prepare('UPDATE punch_adjustments SET event_type=? WHERE id=?').run('fim_jornada',adjustment.adjustment_id),/não pode ser alterado/);assert.throws(()=>check.prepare('DELETE FROM punch_adjustments WHERE id=?').run(adjustment.adjustment_id),/não pode ser excluído/);}finally{check.close();}
    assert.equal(store.statement('EMP-A','driver-a',{from:'2025-01-01',to:'2025-01-01'}).effective.length,1);
  }finally{try{store.close();}catch{}rmSync(dir,{recursive:true,force:true});}
});
test('exportação CSV contém camadas e previne injeção de fórmulas',()=>{
  const report={company:{name:'=Empresa',id:'EMP'},worker:{name:'@Nome',registration:'001'},period:{from:'2025-01-01',to:'2025-01-02'},originals:[{event_id:'x',local_day:'2025-01-01',event_type:'inicio_jornada',captured_at:'2025-01-01T10:00:00.000Z',offset_minutes:-240,receipt_id:'r',adjustment_id:'a'}],adjustments:[{id:'a',local_day:'2025-01-02',event_type:'inicio_jornada',effective_at:'2025-01-02T10:00:00.000Z',offset_minutes:-240,original_event_id:'x',reason:'  =SUM(1;2)',review_note:'Texto "com aspas"',approved_at:'2025-01-05T00:00:00.000Z',reviewed_by:'rh'}],effective:[{id:'a',source:'ajuste',local_day:'2025-01-02',event_type:'inicio_jornada',at:'2025-01-02T10:00:00.000Z',offset_minutes:-240,original_event_id:'x'}]};
  const result=makeStatementCsv(report);
  assert.ok(result.startsWith('\uFEFF'));
  assert.match(result,/"'=Empresa"/);assert.match(result,/"'@Nome"/);assert.match(result,/"'  =SUM\(1;2\)"/);
  assert.match(result,/"-240"/);assert.match(result,/"Texto ""com aspas"""/);
  assert.match(result,/"ORIGINAL"/);assert.match(result,/"AJUSTE"/);assert.match(result,/"APURADO"/);
});
