import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../store.mjs';
import { createApp } from '../server.mjs';
import { capturePunch,createDraft,flushQueue,validReceipt } from '../public/punch-queue.js';
import { randomUUID,createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const setup=(store)=>{
  store.provision('EMP-A','Empresa A','rh-a');
  store.provision('EMP-B','Empresa B','rh-b');
  store.invite('EMP-A','rh-a',{uid:'driver-a',name:'A'});
  store.invite('EMP-A','rh-a',{uid:'driver-c',name:'C'});
  store.invite('EMP-B','rh-b',{uid:'driver-b',name:'B'});
  store.accept('EMP-A','driver-a');store.accept('EMP-A','driver-c');store.accept('EMP-B','driver-b');
};
const payload=(extra={})=>({event_id:randomUUID(),event_type:'inicio_jornada',captured_at:new Date().toISOString(),offset_minutes:-240,...extra});
test('marcações HTTP: idempotência, recibo estável, escopo, preservação e encerramento',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'jornada-pontos-')),filename=join(dir,'data.sqlite');let store=createStore(filename);setup(store);
  const app=createApp({store,config:{firebaseApiKey:'test'},verify:async t=>({uid:t,email:t+'@example.invalid'})});
  await new Promise(r=>app.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>app.close(r));store.close();rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+app.address().port+'/api/companies/';
  const request=async(c,u,b,status=200,query='')=>{
    const r=await fetch(base+c+'/punches'+query,{method:b===undefined?'GET':'POST',headers:{Authorization:'Bearer '+u,...(b!==undefined?{'Content-Type':'application/json'}:{})},body:b===undefined?undefined:JSON.stringify(b)});
    const d=await r.json();assert.equal(r.status,status,JSON.stringify(d));return d;
  };
  const p=payload();
  await request('EMP-A','rh-a',p,403);await request('EMP-A','driver-b',p,403);
  await request('EMP-A','driver-a',{...p,offset_minutes:999},400);
  const r=await request('EMP-A','driver-a',p);
  assert.equal(r.uid,'driver-a');assert.equal(r.company_id,'EMP-A');assert.equal(r.captured_at,p.captured_at);assert.equal(r.offset_minutes,-240);
  assert.equal(r.digest,createHash('sha256').update(JSON.stringify([r.company_id,r.uid,r.event_id,r.event_type,r.captured_at,r.offset_minutes,r.received_at,r.receipt_id,r.clock_status])).digest('hex'));
  // Same ID retries return exactly the previous receipt; no duplicates or overwrites.
  assert.deepEqual(await request('EMP-A','driver-a',p),r);
  const retries=await Promise.all(Array.from({length:5},()=>request('EMP-A','driver-a',p)));
  assert.ok(retries.every(x=>x.receipt_id===r.receipt_id));
  await request('EMP-A','driver-a',{...p,event_type:'fim_jornada'},409);
  assert.equal((await request('EMP-A','driver-a')).punches.length,1);
  assert.equal((await request('EMP-A','driver-c')).punches.length,0);
  assert.equal((await request('EMP-B','rh-b')).punches.length,0);
  await request('EMP-A','rh-b',undefined,403);
  const future=await request('EMP-A','driver-c',payload({captured_at:'2099-01-01T00:00:00.000Z'}));assert.equal(future.clock_status,'revisar');
  assert.equal((await request('EMP-A','rh-a')).punches.length,2);
  store.end('EMP-A','rh-a','driver-a');
  assert.deepEqual(await request('EMP-A','driver-a',p),r);
  await request('EMP-A','driver-a',payload(),403);
  assert.deepEqual((await request('EMP-A','driver-a')).punches,[r]);
  const reopened=createStore(filename);
  try{assert.deepEqual(reopened.listPunches('EMP-A','driver-a').punches.map(x=>({...x})),[r]);assert.deepEqual({...reopened.recordPunch('EMP-A','driver-a',p)},r);}finally{reopened.close();}
  assert.equal(store.detail('EMP-A','rh-a').audit.filter(a=>a.action==='marcacao_recebida').length,2);
  const db=new DatabaseSync(filename);try{assert.throws(()=>db.exec('UPDATE punches SET captured_at=received_at'),/não pode ser alterada/);assert.throws(()=>db.exec('DELETE FROM punches'),/não pode ser excluída/);}finally{db.close();}
});
test('paginação de histórico sem duplicatas, não expõe outra empresa e não bloqueia sequência irregular',()=>{
  const s=createStore(':memory:');try{
    setup(s);
    for(let i=0;i<105;i++)s.recordPunch('EMP-A','driver-a',payload({event_type:i%2?'fim_jornada':'inicio_refeicao'}));
    s.recordPunch('EMP-B','driver-b',payload());
    const page=s.listPunches('EMP-A','rh-a'),rest=s.listPunches('EMP-A','rh-a',page.next_cursor);
    assert.equal(page.punches.length,100);assert.equal(rest.punches.length,5);assert.equal(rest.next_cursor,null);
    assert.equal(new Set([...page.punches,...rest.punches].map(r=>r.receipt_id)).size,105);
    assert.ok([...page.punches,...rest.punches].every(r=>r.company_id==='EMP-A'));
    assert.throws(()=>s.listPunches('EMP-A','driver-a','invalid-cursor'),{status:400});
  }finally{s.close();}
});
function memoryQueue(){
  const map=new Map(), key=r=>r.uid+'|'+r.company_id+'|'+r.event_id;
  return {
    add:async r=>{assert.ok(!map.has(key(r)));map.set(key(r),structuredClone(r));},
    list:async uid=>[...map.values()].filter(r=>r.uid===uid).map(x=>structuredClone(x)),
    update:async (r,fn)=>{const old=map.get(key(r));if(old.status!=='confirmada')map.set(key(r),{...old,...fn(old)});},
  };
}
test('fila: grava antes do envio, perdeu resposta após commit, reconecta e confirma mesmos dados sem duplicar',async()=>{
  const s=createStore(':memory:');setup(s);const q=memoryQueue(),scope={uid:'driver-a',companyId:'EMP-A'},at=new Date();
  try{
    // Explicit storage failure cannot claim success.
    await assert.rejects(()=>capturePunch({add:async()=>{throw Error('storage full');}},scope,'inicio_jornada'),/storage full/);
    const draft=await capturePunch(q,scope,'inicio_jornada',at);
    assert.equal((await q.list(scope.uid))[0].status,'pendente');
    await q.add(createDraft({uid:'driver-b',companyId:'EMP-B',eventType:'inicio_jornada'}));
    let attempts=0,clock=100;
    const send=async(c,p)=>{
      attempts++;assert.equal((await q.list(scope.uid))[0].payload.captured_at,at.toISOString());
      const receipt=s.recordPunch(c,scope.uid,p);
      if(attempts===1)throw Error('Conexão caiu após commit');
      return receipt;
    };
    await flushQueue({queue:q,uid:scope.uid,send,now:()=>clock});
    let row=(await q.list(scope.uid))[0];assert.equal(row.status,'falha');assert.equal(row.receipt,null);assert.equal(row.payload.event_id,draft.event_id);
    assert.equal(s.listPunches('EMP-A','driver-a').punches.length,1);
    await flushQueue({queue:q,uid:scope.uid,send,now:()=>clock});assert.equal(attempts,1);
    clock=row.next_attempt;
    await flushQueue({queue:q,uid:scope.uid,send,now:()=>clock});
    row=(await q.list(scope.uid))[0];assert.equal(row.status,'confirmada');assert.equal(validReceipt(row,row.receipt),true);
    assert.equal(row.receipt.receipt_id,s.listPunches('EMP-A','driver-a').punches[0].receipt_id);
    assert.equal((await q.list('driver-b'))[0].status,'pendente');
    await flushQueue({queue:q,uid:scope.uid,send,now:()=>clock,retryAll:true});assert.equal(attempts,2);
  }finally{s.close();}
});
test('fila rejeita confirmação incorreta, retém falha permanente e oferece reenvio manual',async()=>{
  const q=memoryQueue(),scope={uid:'driver-a',companyId:'EMP-A'};
  await capturePunch(q,scope,'fim_refeicao');let attempts=0;
  await flushQueue({queue:q,uid:scope.uid,send:async()=>{attempts++;return {receipt_id:'errado'};}});
  assert.equal((await q.list(scope.uid))[0].status,'falha');
  await flushQueue({queue:q,uid:scope.uid,retryAll:true,send:async()=>{attempts++;throw Object.assign(Error('blocked'),{status:403});}});
  let row=(await q.list(scope.uid))[0];assert.equal(row.blocked,true);assert.equal(row.status,'falha');assert.equal(row.receipt,null);
  await flushQueue({queue:q,uid:scope.uid,now:()=>row.next_attempt+10000,send:async()=>{attempts++;}});
  assert.equal(attempts,2);
  await flushQueue({queue:q,uid:scope.uid,retryAll:true,send:async()=>{attempts++;throw Object.assign(Error('blocked'),{status:403});}});
  assert.equal(attempts,3);
});
