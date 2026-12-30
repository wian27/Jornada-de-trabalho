// Civil dates, not durations or payroll calculations. All punch dates come
// from the offset saved on the effective corporate event.
export function validDay(day){
  return typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&day>='1900-01-01'&&day<='2199-12-31'&&Number.isFinite(Date.parse(day+'T00:00:00.000Z'))&&new Date(day+'T00:00:00.000Z').toISOString().slice(0,10)===day;
}
export function monthPeriod(month){
  if(typeof month!=='string'||!validDay(month+'-01'))throw new RangeError('Informe um mês válido.');
  const from=month+'-01',start=new Date(from+'T00:00:00.000Z');
  const end=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0));
  return {from,to:end.toISOString().slice(0,10),month};
}
export function summarizeCalendar(period,marks,offs,alerts=[]){
  const days=[],byDay=new Map(),offMap=new Map(offs.map(r=>[r.day,r])),alertMap=new Map();
  for(const mark of marks){
    if(!byDay.has(mark.local_day))byDay.set(mark.local_day,[]);
    byDay.get(mark.local_day).push(mark);
  }
  for(const a of alerts)alertMap.set(a.local_day,(alertMap.get(a.local_day)??0)+1);
  const totals={worked:0,off:0,pending:0,conflict:0,unclassified:0};
  for(let n=Date.parse(period.from);n<=Date.parse(period.to);n+=86400000){
    const day=new Date(n).toISOString().slice(0,10),points=byDay.get(day)??[],off=offMap.get(day)??null;
    const hasPoints=points.length>0, confirmed=off?.status==='confirmada', pending=off?.status==='pendente';
    const status=confirmed&&hasPoints?'conflito':hasPoints?'trabalhado':confirmed?'folga':pending?'pendente':'sem_registro';
    const alert_count=alertMap.get(day)??0;
    if(hasPoints)totals.worked++;
    if(status==='folga')totals.off++;
    if(pending)totals.pending++;
    if(status==='conflito')totals.conflict++;
    if(status==='sem_registro')totals.unclassified++;
    days.push({day,status,points,off,alert_count});
  }
  return {days,totals};
}
