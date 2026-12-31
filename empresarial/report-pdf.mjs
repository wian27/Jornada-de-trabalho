import { createRequire } from 'node:module';
const {PDFDocument,StandardFonts,rgb}=createRequire(import.meta.url)('pdf-lib');

const types={inicio_jornada:'Início de jornada',inicio_refeicao:'Início de refeição',fim_refeicao:'Fim de refeição',inicio_repouso:'Início de repouso',fim_repouso:'Fim de repouso',fim_jornada:'Fim de jornada',outro:'Outro'};
const states={trabalhado:'Com ponto',folga:'Folga registrada',pendente:'A lançar',conflito:'Divergência',sem_registro:'Sem registro'};
const ink=rgb(.10,.17,.15),muted=rgb(.34,.40,.38),green=rgb(.08,.42,.27),line=rgb(.85,.89,.87),pale=rgb(.95,.97,.96),white=rgb(1,1,1);
const W=595.28,H=841.89,M=38,CW=W-2*M;
function date(iso){return iso.split('-').reverse().join('/');}
function markLine(p){
  const local=new Date(Date.parse(p.at)+p.offset_minutes*60000).toISOString().slice(11,19),abs=Math.abs(p.offset_minutes);
  const zone=(p.offset_minutes<0?'-':'+')+String(Math.floor(abs/60)).padStart(2,'0')+':'+String(abs%60).padStart(2,'0');
  return (types[p.event_type]??'Outro')+'  '+local+'  UTC'+zone+(p.source==='ajuste'?' [ajuste]':'')+(p.clock_status==='revisar'?' [conferir horário]':'');
}
// Built-in WinAnsi fonts reliably cover Portuguese. Unsupported characters are
// substituted visibly, never silently omitted. CSV retains the full Unicode text.
function safe(value,font){
  return [...String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').normalize('NFC')].map(ch=>{try{font.encodeText(ch);return ch;}catch{return '?';}}).join('');
}
function wrap(value,width,font,size){
  const s=safe(value,font),out=[];let current='';
  for(const word of s.split(/\s+/)){
    let rest=word;
    if(current&&font.widthOfTextAtSize(current+' '+rest,size)<=width){current+=' '+rest;continue;}
    if(current){out.push(current);current='';}
    while(rest&&font.widthOfTextAtSize(rest,size)>width){let n=1;while(n<rest.length&&font.widthOfTextAtSize(rest.slice(0,n+1),size)<=width)n++;out.push(rest.slice(0,n));rest=rest.slice(n);}
    current=rest;
  }
  if(current||!out.length)out.push(current);return out;
}
export async function makeMonthlyPdf(report){
  const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(safe('Relatório mensal | '+report.company.name+' | '+report.period.month,font));doc.setAuthor('Ecossistema WS');
  let page,y,sectionTitle,sectionSub,cols=[],headers=[];
  const txt=(value,x,yy,size=10,b=false,color=ink)=>page.drawText(safe(value,b?bold:font),{x,y:yy,size,font:b?bold:font,color});
  const rule=(yy)=>page.drawLine({start:{x:M,y:yy},end:{x:W-M,y:yy},thickness:.55,color:line});
  function newPage(title,sub=''){
    page=doc.addPage([W,H]);sectionTitle=title;sectionSub=sub;y=H-38;
    page.drawRectangle({x:0,y:H-8,width:W,height:8,color:green});
    txt('JORNADA NA ESTRADA  |  ECOSSISTEMA WS',M,y,9,true,green);y-=25;
    txt(title,M,y,19,true);y-=19;
    const company=safe(report.company.name,font)+'  ·  '+report.period.month;
    for(const l of wrap(company,CW,font,10)){txt(l,M,y,10,false,muted);y-=13;}
    if(sub)for(const l of wrap(sub,CW,font,10)){txt(l,M,y,10,false,muted);y-=13;}
    y-=12;
  }
  function tableHead(){
    page.drawRectangle({x:M,y:y-8,width:CW,height:23,color:green});
    let x=M;
    headers.forEach((h,i)=>{txt(h,x+6,y,9,true,white);x+=cols[i];});y-=19;
  }
  function row(values,{shade=false}={}){
    const lines=values.map((v,i)=>Array.isArray(v)?v.flatMap(l=>wrap(l,cols[i]-12,font,9)):wrap(v,cols[i]-12,font,9));
    const max=Math.max(...lines.map(a=>a.length));
    // Split very long daily mark lists across pages without truncating events.
    let index=0;
    while(index<max){
      if(y<100){newPage(sectionTitle,sectionSub.replace(/ · Continuação$/,'')+' · Continuação');tableHead();}
      const capacity=Math.max(1,Math.floor((y-91)/12)),count=Math.min(max-index,capacity),height=count*12+6;
      if(shade)page.drawRectangle({x:M,y:y-height+10,width:CW,height,color:pale});
      let x=M;
      lines.forEach((ls,i)=>{for(let j=0;j<count;j++){let value=ls[index+j];if(index>0&&j===0&&i===0&&!value)value='cont.';if(value)txt(value,x+6,y-j*12,9);}x+=cols[i];});
      y-=height;rule(y+10);index+=count;
      if(index<max){newPage(sectionTitle,sectionSub.replace(/ · Continuação$/,'')+' · Continuação');tableHead();}
    }
  }
  newPage('Relatório mensal de pontos','Período: '+date(report.period.from)+' a '+date(report.period.to));
  const t=report.workers.reduce((a,w)=>({worked:a.worked+w.totals.worked,off:a.off+w.totals.off,conflict:a.conflict+w.totals.conflict,pending:a.pending+w.totals.pending}),{worked:0,off:0,conflict:0,pending:0});
  const cards=[['Colaboradores',report.workers.length],['Dias com ponto',t.worked],['Folgas registradas',t.off],['Divergências',t.conflict]];
  const cardW=(CW-18)/4;
  for(let i=0;i<cards.length;i++){const x=M+i*(cardW+6);page.drawRectangle({x,y:y-48,width:cardW,height:54,color:pale});txt(String(cards[i][1]),x+9,y-16,18,true,green);txt(cards[i][0],x+9,y-34,8,false,muted);}
  y-=70;txt('Resumo por colaborador',M,y,12,true);y-=23;
  cols=[235,72,72,68,CW-447];headers=['Colaborador / matrícula','Com ponto','Folgas','Diverg.','A lançar'];tableHead();
  if(!report.workers.length)row(['Nenhum colaborador no relatório','','','','']);
  for(const [i,w] of report.workers.entries())row([w.worker.name+' / '+(w.worker.registration||'Sem matrícula'),w.totals.worked,w.totals.off,w.totals.conflict,w.totals.pending],{shade:i%2===0});
  for(const w of report.workers){
    newPage('Detalhamento diário',w.worker.name+'  |  Matrícula: '+(w.worker.registration||'Não informada')+'  |  Vínculo: '+w.worker.status);
    txt('Dias com ponto: '+w.totals.worked+'    Folgas: '+w.totals.off+'    Divergências: '+w.totals.conflict,M,y,10,true,green);y-=25;
    cols=[66,103,CW-169];headers=['Data','Situação','Marcações efetivas (horário local e fuso)'];tableHead();
    for(const [i,d] of w.days.entries())row([date(d.day),states[d.status]+(d.alert_count?' | '+d.alert_count+' alerta(s)':''),d.points.length?d.points.map(markLine):'Sem marcação'],{shade:i%2===0});
  }
  const pages=doc.getPages();
  for(const [i,p] of pages.entries()){
    page=p;rule(58);
    txt('Relatório técnico de homologação. Não substitui espelho oficial ou folha de pagamento.',M,43,8,false,muted);
    txt('Dados de ponto recebidos; dias sem registro não são classificados como faltas.',M,31,8,false,muted);
    const no=(i+1)+' / '+pages.length;txt(no,W-M-font.widthOfTextAtSize(no,8),19,8,false,muted);
  }
  return Buffer.from(await doc.save());
}
