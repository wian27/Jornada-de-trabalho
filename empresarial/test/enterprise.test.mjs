import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../store.mjs';
import { createApp } from '../server.mjs';
import { firebaseVerifier } from '../auth.mjs';

test('isolamento de empresas, vínculo, dados de RH, correção e auditoria via HTTP',async t=>{
  const store=createStore(':memory:');
  store.provision('FROTA-A','Transportadora A','rh-a');
  store.provision('FROTA-B','Transportadora B','rh-b');
  const valid=new Set(['rh-a','rh-b','driver-a','driver-b','outsider']);
  const app=createApp({store,config:{firebaseApiKey:'test'},verify:async token=>{
    if(!valid.has(token))throw Object.assign(new Error('Token inválido'),{status:401});
    return {uid:token,email:token+'@example.invalid'};
  }});
  await new Promise(r=>app.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>app.close(r));store.close();});
  const base='http://127.0.0.1:'+app.address().port;
  async function call(path,who,b,status=200){
    const r=await fetch(base+'/api'+path,{method:b===undefined?'GET':'POST',headers:{...(who?{Authorization:'Bearer '+who}:{}),...(b===undefined?{}:{'Content-Type':'application/json'})},body:b===undefined?undefined:JSON.stringify(b)});let data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;
  }
  const a='/companies/FROTA-A',b='/companies/FROTA-B';
  await call('/me',null,undefined,401);
  await call(a,'outsider',undefined,403);
  await call(a+'/profile','rh-a',{unit:'Matriz',rules:'Orientações de jornada',contacts:'RH',notices:'Atenção',documents:'Manual'});
  await call(a+'/invite','rh-b',{uid:'driver-a',name:'Motorista A'},403);
  await call(a+'/invite','rh-a',{uid:'driver-a',name:'Motorista A',role:'rh',registration:'42',vehicles:'Veículo 1'});
  await call(b+'/invite','rh-b',{uid:'driver-b',name:'Motorista B'});
  assert.equal((await call('/me','driver-a')).memberships.length,1);
  let d=await call(a,'driver-a');assert.equal(d.member.role,'motorista');assert.equal(d.member.status,'convidado');assert.equal(d.company.profile,undefined);
  await call(a+'/invite','driver-a',{uid:'outsider',name:'Invasor'},403);
  await call(a+'/accept','outsider',{},403);
  await call(a+'/accept','driver-a',{});
  await call(a+'/accept','driver-a',{},409);
  d=await call(a,'driver-a');assert.equal(d.company.profile.unit,'Matriz');assert.equal(d.member.profile.registration,'42');assert.equal(d.members,undefined);assert.equal(d.audit,undefined);
  await call(b,'driver-a',undefined,403);
  await call(a+'/profile','driver-a',{unit:'alterado'},403);
  const req={kind:'corrigir',event_type:'inicio_jornada',original_at:'2025-01-01T07:00:00-04:00',requested_at:'2025-01-01T06:58:00-04:00',reason:'Horário incorreto'};
  await call(a+'/corrections','driver-a',{...req,requested_at:'not-a-date'},400);
  const r=await call(a+'/corrections','driver-a',req);
  await call(a+'/corrections/'+r.id+'/review','driver-a',{decision:'aprovada',note:'x'},403);
  await call(b+'/corrections/'+r.id+'/review','rh-b',{decision:'aprovada',note:'x'},404);
  await call(a+'/corrections/'+r.id+'/review','rh-a',{decision:'aprovada',note:'Confirmação do RH'});
  await call(a+'/corrections/'+r.id+'/review','rh-a',{decision:'recusada',note:'x'},409);
  d=await call(a,'driver-a');assert.equal(d.corrections[0].status,'aprovada');assert.equal(d.corrections[0].original_at,'2025-01-01T11:00:00.000Z');assert.equal(d.corrections[0].reason,'Horário incorreto');
  await call(a+'/end','rh-a',{uid:'rh-a'},409);
  await call(a+'/end','rh-a',{uid:'driver-a'});
  await call(a+'/corrections','driver-a',req,403);
  await call(a+'/invite','rh-a',{uid:'driver-a',name:'Novo'},409);
  d=await call(a,'driver-a');assert.equal(d.member.status,'encerrado');assert.equal(d.company.profile,undefined);assert.equal(d.corrections.length,1);
  const admin=await call(a,'rh-a');assert.equal(admin.audit.some(e=>e.action==='correcao_aprovada'),true);assert.equal(admin.audit.some(e=>e.action==='vinculo_encerrado'),true);
  const html=await fetch(base+'/');assert.equal(html.status,200);assert.match(await html.text(),/Minha Empresa/);assert.match(html.headers.get('content-security-policy'),/frame-ancestors 'none'/);
});
test('Firebase: rejeita token de outro projeto, exige confirmação remota e UID correspondente',async()=>{
  const key='AIza'+'X'.repeat(30),project='projeto-teste';
  const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  const epoch=Math.floor(Date.now()/1000);
  const token=(override={})=>enc({alg:'RS256'})+'.'+enc({aud:project,iss:'https://securetoken.google.com/'+project,sub:'driver-a',iat:epoch-10,exp:epoch+300,...override})+'.signature';
  let calls=0;
  const verifier=firebaseVerifier({firebaseApiKey:key,firebaseProjectId:project},async(_url,opts)=>{calls++;assert.equal(JSON.parse(opts.body).idToken,token());return new Response(JSON.stringify({users:[{localId:'driver-a',email:'driver@example.invalid'}]}),{status:200});});
  await assert.rejects(()=>verifier(token({aud:'outra-empresa'})),{status:401});
  assert.equal(calls,0);
  assert.equal((await verifier(token())).uid,'driver-a');assert.equal(calls,1);
  const mismatch=firebaseVerifier({firebaseApiKey:key,firebaseProjectId:project},async()=>new Response(JSON.stringify({users:[{localId:'other'}]}),{status:200}));
  await assert.rejects(()=>mismatch(token()),{status:401});
  const rejected=firebaseVerifier({firebaseApiKey:key,firebaseProjectId:project},async()=>new Response('{}',{status:400}));
  await assert.rejects(()=>rejected(token()),{status:401});
});
