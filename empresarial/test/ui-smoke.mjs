// Optional local smoke test: requires Playwright + Chromium (not runtime dependencies).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { createApp } from '../server.mjs';
import { createStore } from '../store.mjs';
import assert from 'node:assert/strict';
const store=createStore(':memory:');
store.provision('DEMO','Transportadora de teste','rh');
store.invite('DEMO','rh',{uid:'driver',name:'Motorista de Teste',registration:'001',cargo:'Motorista',vehicles:'Caminhão 01'});
const app=createApp({store,config:{firebaseApiKey:'demo-key'},verify:async token=>({uid:token,email:token+'@example.invalid'})});
await new Promise(r=>app.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),headless:true,args:['--no-sandbox']});
try{
  const page=await browser.newPage({viewport:{width:390,height:844}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://identitytoolkit.googleapis.com/**',async route=>{
    const b=route.request().postDataJSON();await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({idToken:b.email.startsWith('rh')?'rh':'driver'})});
  });
  await page.goto('http://127.0.0.1:'+app.address().port);
  const login=async who=>{await page.getByLabel('E-mail').fill(who+'@example.invalid');await page.getByLabel('Senha').fill('test-password');await page.getByRole('button',{name:'Entrar',exact:true}).click();};
  await login('driver');
  await page.getByText('Confirme seu vínculo').waitFor();
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Aceitar vínculo'}).click();
  await page.getByText('Solicitar correção de ponto').waitFor();
  // Ensure offline shell is installed before simulating loss of service.
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;if(!navigator.serviceWorker.controller)await new Promise(r=>navigator.serviceWorker.addEventListener('controllerchange',r,{once:true}));});
  await page.context().setOffline(true);
  await page.getByRole('button',{name:'Registrar ponto',exact:true}).click();
  await page.getByText('Salva no aparelho — pendente',{exact:true}).waitFor();
  assert.equal(store.listPunches('DEMO','driver').punches.length,0);
  // A closed/reloaded offline app may not authenticate, but must not lose the local queue.
  await page.reload();
  await page.getByText('Sem conexão para entrar.',{exact:false}).waitFor();
  await page.context().setOffline(false);
  await page.waitForFunction(()=>!document.querySelector('#login button').disabled);
  await login('driver');
  await page.getByText('Confirmada pelo servidor',{exact:true}).waitFor();
  assert.equal(store.listPunches('DEMO','driver').punches.length,1);
  await page.getByLabel('Horário solicitado').fill('2025-01-01T07:00');
  await page.getByLabel('Justificativa').fill('Marcação esquecida.');
  await page.getByRole('button',{name:'Enviar solicitação'}).click();
  await page.getByText('Em análise',{exact:true}).waitFor();
  assert.equal(await page.locator('body').evaluate(b=>b.scrollWidth>innerWidth),false,'mobile overflow');
  if(process.env.SCREENSHOT)await page.screenshot({path:process.env.SCREENSHOT,fullPage:true});
  await page.getByRole('button',{name:'Sair',exact:true}).click();
  await login('rh');
  await page.getByText('Solicitações dos colaboradores').waitFor();
  await page.getByLabel('Parecer do RH').fill('Conferido.');
  await page.getByRole('button',{name:'Registrar decisão'}).click();
  await page.getByText('Aprovada',{exact:true}).waitFor();
  await page.getByLabel('Data inicial').fill('2025-01-01');
  await page.getByLabel('Data final').fill('2025-01-01');
  await page.getByRole('button',{name:'Consultar espelho'}).click();
  await page.getByText('Marcações consideradas',{exact:true}).waitFor();
  await page.getByText('Ajuste aprovado',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Baixar CSV'}).isEnabled(),true);
  assert.deepEqual(errors,[]);
  console.log('Smoke UI: login, aceite, solicitação, RH, aprovação, sem overflow móvel e sem erros JS.');
}finally{await browser.close();await new Promise(r=>app.close(r));store.close();}
