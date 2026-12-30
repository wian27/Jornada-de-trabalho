// CSV is a technical export of the filtered statement, not a payroll calculation.
const header=['Empresa','Colaborador','Matrícula','Período inicial','Período final','Camada','Data local','Tipo de marcação','Horário UTC','Deslocamento UTC (min)','Identificador','Original vinculado','Recibo','Situação','Justificativa','Parecer RH','Aprovado em UTC','Responsável RH'];
function cell(value){
  let s=String(value??'');
  // Elect spreadsheet text when input could be interpreted as a formula.
  if(typeof value!=='number'&&/^[\s\u0000-\u001f]*[=+\-@]/u.test(s))s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
export function makeStatementCsv(report,kinds={}){
  const base=[report.company.name,report.worker.name,report.worker.registration,report.period.from,report.period.to];
  const rows=[];
  const row=(...values)=>rows.push([...base,...values]);
  for(const p of report.originals)row('ORIGINAL',p.local_day,kinds[p.event_type]??p.event_type,p.captured_at,p.offset_minutes,p.event_id,'',p.receipt_id,p.adjustment_id?'Original preservado; substituído no espelho':p.clock_status==='revisar'?'Horário a revisar':'Original vigente','','','','');
  for(const a of report.adjustments)row('AJUSTE',a.local_day,kinds[a.event_type]??a.event_type,a.effective_at,a.offset_minutes,a.id,a.original_event_id,'','Aprovado',a.reason,a.review_note,a.approved_at,a.reviewed_by);
  for(const e of report.effective)row('APURADO',e.local_day,kinds[e.event_type]??e.event_type,e.at,e.offset_minutes,e.id,e.original_event_id,e.receipt_id,e.source==='ajuste'?'Ajuste aprovado':'Original vigente','','','','');
  return '\uFEFF'+[header,...rows].map(r=>r.map(cell).join(';')).join('\r\n')+'\r\n';
}

// Company-scoped operational report: no phone, email, GPS or payroll data.
export function makeMonthlyCsv(report,kinds={}){
  const header=['Empresa','Mês','Camada','Colaborador','Matrícula','Vínculo','Data local','Situação do dia','Marcações efetivas (horário local com fuso)','Dias com ponto','Folgas registradas','Divergências','Pedidos de lançamento','Alertas em aberto'];
  const status={trabalhado:'Com ponto',folga:'Folga registrada',pendente:'Pedido de lançamento',conflito:'Divergência',sem_registro:'Sem registro'};
  const rows=[header];
  for(const group of report.workers){
    const prefix=[report.company.name,report.period.month],person=[group.worker.name,group.worker.registration,group.worker.status];
    const t=group.totals;
    rows.push([...prefix,'RESUMO',...person,'','','',t.worked,t.off,t.conflict,t.pending,'']);
    for(const day of group.days){
      const points=day.points.map(p=>{
        const dt=new Date(Date.parse(p.at)+p.offset_minutes*60000).toISOString().slice(11,19);
        const abs=Math.abs(p.offset_minutes),offset=(p.offset_minutes<0?'-':'+')+String(Math.floor(abs/60)).padStart(2,'0')+':'+String(abs%60).padStart(2,'0');
        return (kinds[p.event_type]??p.event_type)+' '+dt+' UTC'+offset+(p.source==='ajuste'?' (ajuste aprovado)':'')+(p.clock_status==='revisar'?' (horário a conferir)':'');
      }).join(' | ');
      rows.push([...prefix,'DIA',...person,day.day,status[day.status],points,'','','','',day.alert_count]);
    }
  }
  return '\uFEFF'+rows.map(row=>row.map(cell).join(';')).join('\r\n')+'\r\n';
}
