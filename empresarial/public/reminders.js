// Device-only schedules. Never transmitted by the corporate API.
export const REMINDER_TYPES=['inicio_jornada','inicio_refeicao','fim_refeicao','inicio_repouso','fim_repouso','fim_jornada'];
export const WEEKDAYS=['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
export function validateReminder(r){
  if(!r||typeof r.id!=='string'||!/^[a-z0-9-]{1,64}$/i.test(r.id)||!REMINDER_TYPES.includes(r.type)||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)||!Array.isArray(r.days)||!r.days.length||
    r.days.some(d=>!Number.isInteger(d)||d<0||d>6)||!Number.isInteger(r.advance)||r.advance<0||r.advance>60||
    typeof r.enabled!=='boolean')throw Error('Confira o horário, os dias e a antecedência.');
  return {id:r.id,type:r.type,time:r.time,days:[...new Set(r.days)].sort((a,b)=>a-b),advance:r.advance,enabled:r.enabled};
}
export function reminderKey(uid,company){return 'jornada:reminders:v1:'+encodeURIComponent(uid)+':'+encodeURIComponent(company);}
export function loadReminders(storage,key){
  const raw=JSON.parse(storage.getItem(key)??'[]');
  if(!Array.isArray(raw)||raw.length>30)throw Error('Programação local inválida.');
  return raw.map(validateReminder);
}
export function saveReminders(storage,key,rows){
  if(rows.length>30)throw Error('Limite de 30 lembretes por empresa neste aparelho.');
  const checked=rows.map(validateReminder);
  if(new Set(checked.map(r=>r.id)).size!==checked.length)throw Error('Lembrete duplicado.');
  storage.setItem(key,JSON.stringify(checked));return checked;
}
export function dueReminders(rows,now=new Date(),windowMs=5*60000){
  const matches=[];
  for(const raw of rows){
    const r=validateReminder(raw);if(!r.enabled)continue;
    const [hour,minute]=r.time.split(':').map(Number);
    // Tomorrow is included because an advance reminder can cross midnight.
    for(const shift of [-1,0,1]){
      const target=new Date(now.getFullYear(),now.getMonth(),now.getDate()+shift,hour,minute,0,0);
      if(!r.days.includes(target.getDay()))continue;
      // If the wall time does not exist (DST change), do not silently substitute a new hour.
      if(target.getHours()!==hour||target.getMinutes()!==minute)continue;
      const fire=target.getTime()-r.advance*60000;
      if(now.getTime()<fire||now.getTime()>=fire+windowMs)continue;
      const date=[target.getFullYear(),String(target.getMonth()+1).padStart(2,'0'),String(target.getDate()).padStart(2,'0')].join('-');
      matches.push({reminder:r,occurrence:r.id+':'+date+':'+r.time,target,fire});
    }
  }
  return matches;
}
export function claimReminder(storage,key,occurrence,nowMs=Date.now()){
  const ledgerKey=key+':sent';
  const entries=JSON.parse(storage.getItem(ledgerKey)??'{}');
  if(!entries||typeof entries!=='object'||Array.isArray(entries))throw Error('Histórico local de lembretes inválido.');
  for(const [k,at] of Object.entries(entries))if(typeof at!=='number'||at<nowMs-14*86400000)delete entries[k];
  if(Object.hasOwn(entries,occurrence))return false;
  entries[occurrence]=nowMs;storage.setItem(ledgerKey,JSON.stringify(entries));return true;
}
