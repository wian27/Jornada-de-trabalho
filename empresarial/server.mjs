import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, createStore, code } from './store.mjs';
import { firebaseVerifier } from './auth.mjs';
import { makeMonthlyPdf } from './report-pdf.mjs';
import { createReportMailer,runScheduledReports } from './report-mailer.mjs';
const root=dirname(fileURLToPath(import.meta.url));
const assets={'/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8'],'/punch-queue.js':['punch-queue.js','text/javascript; charset=utf-8'],'/sw.js':['sw.js','text/javascript; charset=utf-8'],'/statement-export.js':['statement-export.js','text/javascript; charset=utf-8'],'/reminders.js':['reminders.js','text/javascript; charset=utf-8']};
export function readConfig(){
  let c={};try{c=JSON.parse(readFileSync(resolve(root,'../dist/versao/config.json'),'utf8'));}catch{}
  return {firebaseApiKey:process.env.FIREBASE_API_KEY||c.firebaseApiKey,firebaseProjectId:process.env.FIREBASE_PROJECT_ID||c.firebaseProjectId,masterUids:(process.env.EMPRESA_MASTER_UIDS??'').split(',').map(s=>s.trim()).filter(Boolean)};
}
export const defaultDb=()=>process.env.EMPRESA_DB||resolve(root,'data/empresa.sqlite');
const json=(res,status,obj)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));};
async function body(req){
  if(!req.headers['content-type']?.startsWith('application/json')) throw new AppError(415,'Formato de dados inválido.');
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>24576)throw new AppError(413,'Dados muito grandes.');chunks.push(chunk);}
  try{const b=JSON.parse(Buffer.concat(chunks));if(!b||typeof b!=='object'||Array.isArray(b))throw Error();return b;}catch{throw new AppError(400,'Dados inválidos.');}
}
export function createApp({store,verify,config,mailer=null}){
  return createServer(async(req,res)=>{
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://identitytoolkit.googleapis.com; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; worker-src 'self'");
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
    try{
      const url=new URL(req.url,'http://localhost'),path=url.pathname,method=req.method;
      if(method==='GET'&&assets[path]){
        const [file,type]=assets[path];res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});return res.end(readFileSync(resolve(root,'public',file)));
      }
      if(method==='GET'&&path==='/api/config')return json(res,200,{apiKey:config.firebaseApiKey});
      if(!path.startsWith('/api/'))return json(res,404,{error:'Página não encontrada.'});
      const match=/^Bearer ([A-Za-z0-9._-]+)$/.exec(req.headers.authorization??'');
      if(!match)throw new AppError(401,'Entre na sua conta.');
      const u=await verify(match[1]);
      if(method==='GET'&&path==='/api/me') return json(res,200,{uid:u.uid,email:u.email,memberships:store.listMemberships(u.uid),master:store.isMaster(u.uid)});
      if(method==='GET'&&path==='/api/master/companies')return json(res,200,store.masterOverview(u.uid));
      if(method==='POST'&&path==='/api/master/companies')return json(res,200,store.masterProvision(u.uid,await body(req)));
      const masterRoute=/^\/api\/master\/companies\/([A-Za-z0-9-]+)\/(assign|revoke|mode)$/.exec(path);
      if(method==='POST'&&masterRoute){const c=code(masterRoute[1]),b=await body(req);const op={assign:'masterAssign',revoke:'masterRevoke',mode:'masterMode'}[masterRoute[2]];return json(res,200,store[op](u.uid,c,b));}
      const p=/^\/api\/companies\/([A-Za-z0-9-]+)(?:\/(.*))?$/.exec(path);
      if(!p)return json(res,404,{error:'Operação não encontrada.'});
      const c=code(p[1]),action=p[2]??'';
      if(method==='GET'&&!action)return json(res,200,store.detail(c,u.uid));
      if(method==='GET'&&action==='punches')return json(res,200,store.listPunches(c,u.uid,url.searchParams.get('cursor')));
      if(method==='GET'&&action==='alerts')return json(res,200,store.pointAlerts(c,u.uid,{resolved:url.searchParams.get('resolved')==='1'}));
      if(method==='GET'&&action==='report-settings')return json(res,200,{...store.reportSettings(c,u.uid),mailConfigured:!!mailer});
      if(method==='GET'&&action==='monthly-report/pdf'){
        const report=store.monthlyReport(c,u.uid,url.searchParams.get('month'));const pdf=await makeMonthlyPdf(report);
        res.writeHead(200,{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="Relatorio-'+c+'-'+report.period.month+'.pdf"','Cache-Control':'no-store','Content-Length':pdf.length});return res.end(pdf);
      }
      if(method==='GET'&&action==='monthly-report')return json(res,200,store.monthlyReport(c,u.uid,url.searchParams.get('month')));
      if(method==='GET'&&action==='calendar')return json(res,200,store.calendar(c,u.uid,{month:url.searchParams.get('month'),memberId:url.searchParams.get('member')}));
      if(method==='GET'&&action==='statement')return json(res,200,store.statement(c,u.uid,{from:url.searchParams.get('from'),to:url.searchParams.get('to'),memberId:url.searchParams.get('member')}));
      if(method!=='POST')return json(res,405,{error:'Método indisponível.'});
      const b=await body(req);
      let result;
      if(action==='accept')result=store.accept(c,u.uid);
      else if(action==='invite')result=store.invite(c,u.uid,b);
      else if(action==='report-recipient')result=store.addReportRecipient(c,u.uid,b);
      else if(action==='report-recipient/disable')result=store.disableReportRecipient(c,u.uid,b);
      else if(action==='report-schedule')result=store.saveReportSchedule(c,u.uid,b,{mailConfigured:!!mailer});
      else if(action==='driver-profile')result=store.updateDriver(c,u.uid,b);
      else if(action==='my-contact')result=store.updateOwnContact(c,u.uid,b);
      else if(action==='end')result=store.end(c,u.uid,b.uid);
      else if(action==='profile')result=store.updateCompany(c,u.uid,b);
      else if(action==='calendar/day-off')result=store.updateDayOff(c,u.uid,b);
      else if(action==='punches')result=store.recordPunch(c,u.uid,b);
      else if(/^alerts\/[a-f0-9-]{36}\/read$/.test(action))result=store.readPointAlert(c,u.uid,action.split('/')[1]);
      else if(action==='corrections')result=store.requestCorrection(c,u.uid,b);
      else if(/^corrections\/[a-f0-9-]{36}\/review$/.test(action))result=store.review(c,u.uid,action.split('/')[1],b);
      else return json(res,404,{error:'Operação não encontrada.'});
      return json(res,200,result);
    }catch(e){if(!(e instanceof AppError))console.error('Falha interna:',e.name);return json(res,e.status??500,{error:e.status?e.message:'Não foi possível concluir a operação.'});}
  });
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  process.umask(0o077);
  const config=readConfig(),verify=firebaseVerifier(config),file=defaultDb();
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const store=createStore(file,{masterUids:config.masterUids});
  let mailer=null;try{mailer=await createReportMailer();}catch(e){console.error('Envio de relatórios desativado: configure SMTP seguro e dependências.');}
  const port=Number(process.env.PORT||8080),host=process.env.HOST||'127.0.0.1';
  const app=createApp({store,verify,config,mailer});
  app.listen(port,host,()=>console.log('Jornada Empresarial em '+host+':'+port));
  const scan=()=>{try{store.scanAllAlerts();}catch(e){console.error('Falha na análise de pontos:',e.name);}};
  scan();setInterval(scan,5*60000).unref();
  let sending=false;const sendReports=async()=>{if(sending||!mailer)return;sending=true;try{await runScheduledReports({store,send:mailer});}catch(e){console.error('Falha no ciclo de relatórios:',e.name);}finally{sending=false;}};
  void sendReports();setInterval(()=>void sendReports(),5*60000).unref();
}
