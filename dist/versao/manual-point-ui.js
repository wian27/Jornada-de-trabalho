import {createManualReminderUI} from "./manual-reminders.js";
import {makeManualPointStore,createPointLocationSource,recordManualPoint,manualPointDate,POINT_STATUS_LABELS} from "./manual-point.js";
const $ = id => document.getElementById(id);
const node = (tag, value, className) => {
  const item = document.createElement(tag);
  if (value != null) item.textContent=value;
  if (className) item.className=className;
  return item;
};

export function createManualPointUI() {
  let owner = null, inFlight = null, limit = 50;
  const store = makeManualPointStore(localStorage);
  const reminders = createManualReminderUI();
  const requestLocation = createPointLocationSource({host:window,geolocation:navigator.geolocation});
  function status(message) { $("manualPointStatus").textContent=message; }
  function render() {
    $("manualPunch").disabled = !owner || !!inFlight;
    const list=$("manualPointHistory");
    list.replaceChildren();
    if (!owner) return;
    let rows;
    try { rows=store.list(owner); }
    catch { status("Não foi possível ler seus pontos locais."); return; }
    const filter=$("manualPointDate").value;
    if (filter) rows=rows.filter(row=>manualPointDate(row).date===filter);
    $("manualPointCount").textContent=rows.length === 1 ? "1 marcação" : rows.length + " marcações";
    $("manualPointMore").hidden=rows.length<=limit;
    if (!rows.length) { list.append(node("p","Nenhuma marcação neste período.","manual-point-empty")); return; }
    for (const row of rows.slice(0,limit)) {
      const item=node("article",null,"manual-point-record");
      const display=manualPointDate(row);
      item.append(node("strong",display.label));
      if (row.status==="ok" && row.location) {
        const fix=row.location;
        item.append(node("span","Latitude " + fix.latitude.toFixed(6) + " · Longitude " + fix.longitude.toFixed(6),"manual-coordinates"));
        item.append(node("small","Precisão estimada: " + Math.ceil(fix.accuracy) + " m"));
        const seconds=Math.round((fix.capturedAt-row.at)/1000);
        if(seconds>1) item.append(node("small","Localização obtida " + seconds + " s após a marcação."));
      } else item.append(node("span",POINT_STATUS_LABELS[row.status] || "Localização não confirmada","manual-location-missing"));
      list.append(item);
    }
  }
  $("manualPointDate").addEventListener("change",()=>{limit=50;render();});
  $("manualPointClearDate").onclick=()=>{$("manualPointDate").value="";limit=50;render();};
  $("manualPointMore").onclick=()=>{limit+=50;render();};
  $("manualPunch").onclick=async()=>{
    if (!owner || inFlight) return;
    // Capture the clock before generating an identifier or opening a permission dialog.
    const at=Date.now(), offsetMinutes=new Date(at).getTimezoneOffset();
    const id=crypto.randomUUID(), account=owner;
    inFlight={id,account};
    try {
      const completion=recordManualPoint(store,account,requestLocation,{id,at,offsetMinutes});
      reminders.punch(id,at);
      status("Horário registrado; buscando localização…");
      render();
      const record=await completion;
      if (owner===account && record) status(record.status==="ok" ? "Ponto salvo com horário e localização." :
        "Horário salvo. " + (POINT_STATUS_LABELS[record.status] || "Localização não confirmada.") + ".");
    } catch {
      if (owner===account) status("Não foi possível concluir o salvamento. Confira o histórico e o espaço do aparelho.");
    } finally {inFlight=null;render();}
  };
  return {
    open(id) {
      owner=id;reminders.open(id);limit=50;$("manualPointDate").value="";status("");
      if (owner) {
        try {store.recover(owner,inFlight?.account===owner?inFlight.id:null);}
        catch {status("Não foi possível recuperar uma marcação anterior.");}
      }
      render();
    },
    erase(id) {reminders.erase(id);store.erase(id);},
    reset() {reminders.reset();owner=null;status("");$("manualPointCount").textContent="";$("manualPointMore").hidden=true;render();}
  };
}
