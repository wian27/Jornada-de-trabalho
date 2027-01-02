// Countdown and notification scheduling: never read or change the GPS journey.
export const DEFAULT_REMINDER_MINUTES=330;
export const MAX_REMINDER_MINUTES=7*24*60;
export const reminderOffsets=[60,30,0];
export function validReminderMinutes(minutes) {
  return Number.isInteger(minutes) && minutes>=1 && minutes<=MAX_REMINDER_MINUTES;
}
export function reminderSchedule(minutes) {
  if(!validReminderMinutes(minutes)) return [];
  return reminderOffsets.map((offset,index)=>({index,minutes:minutes-offset,offset}))
    .filter(item=>item.minutes>0);
}
export function dueReminders(minutes,elapsed,delivered=0) {
  return reminderSchedule(minutes).filter(item=>elapsed>=item.minutes*60000 && !(delivered & (1<<item.index)));
}
export function durationText(minutes) {
  return Math.floor(minutes/60)+"h"+String(minutes%60).padStart(2,"0");
}
const key=(owner,type)=>"jornada-ponto-lembretes-v1:"+encodeURIComponent(owner)+":"+type;
export function reminderStore(storage) {
  const get=(owner,type)=>storage.getItem(key(owner,type));
  return {
    minutes(owner){const v=Number(get(owner,"duration"));return validReminderMinutes(v)?v:DEFAULT_REMINDER_MINUTES;},
    setMinutes(owner,minutes){if(!validReminderMinutes(minutes))throw Error("Duração inválida");storage.setItem(key(owner,"duration"),String(minutes));},
    active(owner){
      try {const a=JSON.parse(get(owner,"active"));return a?.id && Number.isFinite(a.at) && validReminderMinutes(a.minutes)?a:null;}
      catch{return null;}
    },
    saveActive(owner,active){storage.setItem(key(owner,"active"),JSON.stringify(active));},
    clearActive(owner){storage.removeItem(key(owner,"active"));},
    erase(owner){storage.removeItem(key(owner,"active"));storage.removeItem(key(owner,"duration"));}
  };
}
const messages=[
  ["Ponto manual: falta 1 hora","Planeje uma parada segura antes do próximo ponto."],
  ["Ponto manual: faltam 30 minutos","Prepare-se para registrar o próximo ponto quando estiver parado."],
  ["Ponto manual: hora de bater o ponto","O tempo corrido programado terminou. Bata o ponto novamente em local seguro."]
];
const $=id=>document.getElementById(id);
export function createManualReminderUI(storage=localStorage,host=window) {
  const store=reminderStore(storage);
  let owner=null,active=null,problem="";
  const bridge=host.AndroidJornadaNative;
  const native=!!bridge;
  function nativeStatus() {
    try{return JSON.parse(bridge.manualReminderStatus());}catch{return {};}
  }
  function render() {
    if(!owner)return;
    const state=native?nativeStatus():{};
    const n=native?state.notifications:typeof Notification!=="undefined" && Notification.permission==="granted";
    $("manualReminderNotify").hidden=!!n;
    $("manualReminderExact").hidden=!native || !!state.exact;
    $("manualReminderStop").hidden=!active;
    const notes=[];
    if(!n) notes.push("Permita notificações para receber os avisos.");
    if(native && !state.exact) notes.push("Sem permissão de alarmes exatos, o Android pode atrasar os avisos.");
    if(!native) notes.push("Na web, os lembretes dependem da página em execução; use o app Android para alertas em segundo plano.");
    $("manualReminderPermissions").textContent=notes.join(" ");
    const duration=store.minutes(owner);
    const timings=reminderSchedule(duration).map(item=>durationText(item.minutes)).join(" · ");
    $("manualReminderPreview").textContent="Avisos após "+timings+" da próxima batida.";
    if(problem){
      $("manualReminderStatus").textContent=problem;
      return;
    }
    if(!active) {$("manualReminderStatus").textContent="Os lembretes começam na próxima batida de ponto.";return;}
    const elapsed=native && state.id===active.id && Number.isFinite(state.elapsed)?state.elapsed:Math.max(0,Date.now()-active.at);
    const pending=reminderSchedule(active.minutes).filter(item=>item.minutes*60000>elapsed);
    if(!pending.length) $("manualReminderStatus").textContent="Tempo programado de "+durationText(active.minutes)+" atingido. Bata o ponto quando estiver parado.";
    else $("manualReminderStatus").textContent="Ciclo atual: "+durationText(active.minutes)+". Próximo aviso em "+durationText(Math.ceil((pending[0].minutes*60000-elapsed)/60000))+".";
  }
  function webDue() {
    if(native||!owner||!active)return;
    const items=dueReminders(active.minutes,Math.max(0,Date.now()-active.at),active.delivered||0);
    if(!items.length)return;
    const last=items.at(-1),[title,body]=messages[last.index];
    active={...active,delivered:items.reduce((mask,item)=>mask|(1<<item.index),active.delivered||0)};
    try{store.saveActive(owner,active);}catch{problem="Não foi possível atualizar o estado dos lembretes.";return;}
    if(typeof Notification!=="undefined" && Notification.permission==="granted"){
      const show=()=>{try{new Notification(title,{body,tag:"jornada-manual-point"});}catch{}};
      if(navigator.serviceWorker?.controller) navigator.serviceWorker.ready.then(reg=>reg.showNotification(title,{body,tag:"jornada-manual-point"})).catch(show);
      else show();
    }
  }
  function arm() {
    if(!active||!native)return;
    try{
      const state=nativeStatus();
      if(state.id!==active.id && !bridge.scheduleManualReminders(active.id,String(active.at),active.minutes)) throw Error("schedule");
    } catch{problem="O ponto foi salvo, mas não foi possível programar os alarmes. Abra o aplicativo novamente.";}
  }
  function loadFields() {
    const minutes=store.minutes(owner);
    $("manualReminderHours").value=String(Math.floor(minutes/60));
    $("manualReminderMinutes").value=String(minutes%60);
  }
  $("manualReminderSave").onclick=()=>{
    if(!owner)return;
    const h=$("manualReminderHours"),m=$("manualReminderMinutes");
    if(!h.reportValidity()||!m.reportValidity())return;
    const duration=h.valueAsNumber*60+m.valueAsNumber;
    if(!validReminderMinutes(duration)) {
      $("manualReminderConfigStatus").textContent="Escolha entre 1 minuto e 168 horas.";
      return;
    }
    try{
      store.setMinutes(owner,duration);
      $("manualReminderConfigStatus").textContent="Configuração salva para a próxima batida.";
    }catch{$("manualReminderConfigStatus").textContent="Não foi possível salvar a configuração.";}
    render();
  };
  $("manualReminderNotify").onclick=async()=>{
    if(native) bridge.manualReminderNotificationSettings?.();
    else if(typeof Notification!=="undefined" && Notification.permission==="default") await Notification.requestPermission().catch(()=>{});
    else $("manualReminderConfigStatus").textContent="Ative as notificações nas permissões do navegador.";
    render();
  };
  $("manualReminderExact").onclick=()=>bridge.manualReminderExactSettings?.();
  $("manualReminderStop").onclick=()=>{
    if(!owner||!active)return;
    try{
      if(native)bridge.stopManualReminders(active.id);
      store.clearActive(owner);active=null;problem="";
      render();
    }catch{problem="Não foi possível cancelar os lembretes. Confira as configurações.";render();}
  };
  setInterval(()=>{if(owner){webDue();render();}},15000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden && owner){webDue();render();}});
  return {
    open(id) {
      owner=id;active=null;problem="";
      $("manualReminderConfigStatus").textContent="";
      try{
        active=store.active(owner);
        // Native state from a different account/cleared cycle must not fire.
        if(native){const state=nativeStatus();if(state.id && state.id!==active?.id)bridge.stopManualReminders(state.id);}
        loadFields();arm();webDue();render();
      }catch{problem="Não foi possível recuperar os lembretes.";render();}
    },
    punch(id,at) {
      if(!owner)return;
      problem="";
      try{
        const previous=active;
        active={id,at,minutes:store.minutes(owner),delivered:0};
        store.saveActive(owner,active);
        if(native && previous)bridge.stopManualReminders(previous.id);
        arm();webDue();render();
      }catch{problem="O ponto foi registrado, mas houve falha ao configurar os lembretes.";render();}
    },
    erase(id){if(owner===id && active && native)bridge.stopManualReminders(active.id);store.erase(id);if(owner===id)active=null;},
    reset(){if(owner && active){if(native)bridge.stopManualReminders(active.id);store.clearActive(owner);}owner=null;active=null;problem="";}
  };
}
