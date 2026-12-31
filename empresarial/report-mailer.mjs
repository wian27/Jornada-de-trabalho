import { makeMonthlyPdf } from './report-pdf.mjs';

function address(s){return typeof s==='string'&&/^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s);}
// No network or credentials are required for local development. Real SMTP is
// explicitly enabled on the server with a validated sender and encrypted transport.
export async function createReportMailer(env=process.env){
  if(env.EMPRESA_REPORT_MAIL_ENABLED!=='1')return null;
  const {SMTP_HOST:host,SMTP_USER:user,SMTP_PASS:pass,SMTP_FROM:from}=env;
  const port=Number(env.SMTP_PORT??465),secure=port===465;
  if(!host||!/^[a-z0-9.-]+$/i.test(host)||![465,587].includes(port)||!user||!pass||!address(from))throw Error('Configuração SMTP incompleta ou inválida.');
  const {default:nodemailer}=await import('nodemailer');
  const transport=nodemailer.createTransport({host,port,secure,requireTLS:!secure,auth:{user,pass},tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},connectionTimeout:15000,greetingTimeout:15000,socketTimeout:60000,disableFileAccess:true,disableUrlAccess:true});
  return async ({recipient,report,pdf})=>{
    if(!address(recipient.email))throw Error('Destinatário inválido.');
    const result=await transport.sendMail({from,to:recipient.email,subject:'Relatório mensal de pontos | '+report.company.id+' | '+report.period.month,
      text:'Segue o relatório técnico de pontos da competência '+report.period.month+'. O arquivo é destinado exclusivamente à empresa autorizada. Consulte o responsável pelo controle de ponto em caso de divergência.\n\nEcossistema WS',
      attachments:[{filename:'Relatorio-'+report.company.id+'-'+report.period.month+'.pdf',content:pdf,contentType:'application/pdf'}]});
    if(!result.accepted?.some(a=>String(a).toLowerCase()===recipient.email.toLowerCase()))throw Error('Sem aceite SMTP confirmado.');
  };
}
export async function runScheduledReports({store,send,at=new Date(),makePdf=makeMonthlyPdf}){
  if(!send)return;
  store.recoverReportDeliveries(at);
  for(const job of store.dueReportDeliveries(at)){
    const id=store.claimReportDelivery(job,at);if(!id)continue;
    let report,pdf;
    try{
      report=store.buildDeliveryReport(id);
      if(!report){store.finishReportDelivery(id,'cancelado','Autorização ou programação alterada.');continue;}
      pdf=await makePdf(report);
      if(pdf.length>8*1024*1024)throw Error('Arquivo acima do limite.');
    }catch{store.finishReportDelivery(id,'falhou','Não foi possível preparar o PDF; consulte o relatório manual.');continue;}
    // Recheck after asynchronous PDF generation and immediately before dispatch.
    const recipient=store.currentReportDelivery(id);
    if(!recipient){store.finishReportDelivery(id,'cancelado','Autorização ou programação alterada.');continue;}
    try{await send({recipient,report,pdf});store.finishReportDelivery(id,'enviado','Aceito pelo servidor de e-mail; entrega final não confirmada.');}
    catch{store.finishReportDelivery(id,'incerto','Falha ou resposta SMTP inconclusiva; confira antes de reenviar.');}
  }
}
