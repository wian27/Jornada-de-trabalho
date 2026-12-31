const monthStr=(y,m)=>String(y).padStart(4,'0')+'-'+String(m).padStart(2,'0');
export function localClock(at,timezone){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(at);
  const p=Object.fromEntries(parts.map(x=>[x.type,x.value]));return {month:p.year+'-'+p.month,day:Number(p.day),time:p.hour+':'+p.minute};
}
export function adjacentMonth(month,delta){
  const [y,m]=month.split('-').map(Number),d=new Date(Date.UTC(y,m-1+delta,1));
  return monthStr(d.getUTCFullYear(),d.getUTCMonth()+1);
}
export function validZone(zone){
  if(typeof zone!=='string'||zone.length>80)return false;
  try{new Intl.DateTimeFormat('en',{timeZone:zone}).format();return true;}catch{return false;}
}
export function firstCycle(schedule,at=new Date()){
  const local=localClock(at,schedule.timezone);
  // Do not send immediately if an administrator enables a new program after this month's due time.
  return local.day>schedule.day||(local.day===schedule.day&&local.time>=schedule.time)?adjacentMonth(local.month,1):local.month;
}
export function dueMonth(schedule,at=new Date()){
  if(!schedule.enabled)return null;
  const local=localClock(at,schedule.timezone);
  if(local.month<schedule.first_cycle||local.day<schedule.day||(local.day===schedule.day&&local.time<schedule.time))return null;
  return adjacentMonth(local.month,-1);
}
