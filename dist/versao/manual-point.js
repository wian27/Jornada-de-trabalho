// Independent, local-only attendance marks. No journey state, GPS watch or network sync.
export const POINT_LOCATION_WINDOW_MS = 20000;
const PREFIX = "jornada-ponto-manual-v1:";
const unavailable = status => ({status, location: null});
const terminal = new Set(["denied", "unavailable", "timeout", "stale", "interrupted", "storage-error"]);
function prefix(owner) {
  if (typeof owner !== "string" || !owner) throw new Error("Conta não disponível.");
  return PREFIX + encodeURIComponent(owner) + ":";
}

export function normalizePointLocation(result, clickedAt) {
  if (result?.status !== "ok") return unavailable(terminal.has(result?.status) ? result.status : "unavailable");
  const fix = result.location;
  if (!fix || !Number.isFinite(fix.latitude) || Math.abs(fix.latitude) > 90 ||
      !Number.isFinite(fix.longitude) || Math.abs(fix.longitude) > 180 ||
      !Number.isFinite(fix.accuracy) || fix.accuracy < 0 || !Number.isFinite(fix.capturedAt)) {
    return unavailable("unavailable");
  }
  // A later fix must not be attached to an earlier mark, nor a cached old coordinate.
  if (fix.capturedAt < clickedAt || fix.capturedAt > clickedAt + POINT_LOCATION_WINDOW_MS) {
    return unavailable("stale");
  }
  return {status: "ok", location: {latitude: fix.latitude, longitude: fix.longitude,
    accuracy: fix.accuracy, capturedAt: fix.capturedAt}};
}
export function makeManualPointStore(storage) {
  const key = (owner,id) => prefix(owner) + id;
  function read(owner,id) {
    const value = storage.getItem(key(owner,id));
    if (value == null) return null;
    const row = JSON.parse(value);
    return row?.id === id && Number.isFinite(row.at) && Number.isFinite(row.offsetMinutes) ? row : null;
  }
  function list(owner) {
    const base = prefix(owner), rows = [];
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i);
      if (!name?.startsWith(base)) continue;
      try {
        const row = read(owner,name.slice(base.length));
        if (row) rows.push(row);
      } catch { /* Never overwrite an unreadable past record. */ }
    }
    return rows.sort((a,b) => b.at - a.at || b.id.localeCompare(a.id));
  }
  function begin(owner, {id, at, offsetMinutes}) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(id) || !Number.isFinite(at) ||
        !Number.isFinite(offsetMinutes) || Math.abs(offsetMinutes) > 840) throw new Error("Marcação inválida.");
    if (storage.getItem(key(owner,id)) != null) throw new Error("Já existe uma marcação com esse identificador.");
    const row = {id, at, offsetMinutes, status: "pending", location: null};
    storage.setItem(key(owner,id),JSON.stringify(row));
    return row;
  }
  function finish(owner,id,result) {
    const existing = read(owner,id);
    // The account may have been erased or the previous request completed.
    // A late callback cannot recreate deleted records or replace a saved fix.
    if (!existing || existing.status !== "pending") return existing;
    const row = {...existing,...normalizePointLocation(result,existing.at)};
    try { storage.setItem(key(owner,id),JSON.stringify(row)); return row; }
    catch {
      const fallback = {...existing,...unavailable("storage-error")};
      storage.setItem(key(owner,id),JSON.stringify(fallback));
      return fallback;
    }
  }
  function recover(owner,inFlightId = null) {
    for (const row of list(owner)) if (row.status === "pending" && row.id !== inFlightId) {
      finish(owner,row.id,unavailable("interrupted"));
    }
  }
  function erase(owner) {
    const base = prefix(owner), keys = [];
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i);
      if (name?.startsWith(base)) keys.push(name);
    }
    keys.forEach(name => storage.removeItem(name));
  }
  return {list,begin,finish,recover,erase};
}

// The timestamp is saved synchronously BEFORE waiting for permission or location.
export function recordManualPoint(store, owner, requestLocation, {id,at,offsetMinutes}) {
  store.begin(owner,{id,at,offsetMinutes});
  return (async () => {
    let result;
    try { result = await requestLocation(id); }
    catch { result = unavailable("unavailable"); }
    return store.finish(owner,id,result);
  })();
}

// A single request only. Android gets its own permission and one current fix;
// browsers use getCurrentPosition. This module cannot start/stop journey tracking.
export function createPointLocationSource({host, geolocation, timeoutMs = POINT_LOCATION_WINDOW_MS + 1000}) {
  const pending = new Map();
  function complete(id,result) {
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    clearTimeout(item.timer);
    item.resolve(result);
  }
  host.__manualPointLocationResult = (id,result) => complete(id,result);
  return function request(id) {
    return new Promise(resolve => {
      const timer = setTimeout(() => complete(id, unavailable("timeout")),timeoutMs);
      pending.set(id,{resolve,timer});
      const bridge = host.AndroidJornadaNative;
      try {
        if (typeof bridge?.captureManualPointLocation === "function") {
          bridge.captureManualPointLocation(id);
        } else if (bridge) {
          complete(id,unavailable("unavailable"));
        } else if (geolocation) {
          geolocation.getCurrentPosition(position => complete(id,{status:"ok",location:{
            latitude:position.coords.latitude,longitude:position.coords.longitude,
            accuracy:position.coords.accuracy,capturedAt:position.timestamp
          }}), error => complete(id,unavailable(error.code === 1 ? "denied" : error.code === 3 ? "timeout" : "unavailable")),
          {enableHighAccuracy:true,maximumAge:0,timeout:15000});
        } else complete(id,unavailable("unavailable"));
      } catch { complete(id,unavailable("unavailable")); }
    });
  };
}

// Display the local time/offset at the moment of the punch, not today's device zone.
export function manualPointDate(row) {
  const d = new Date(row.at - row.offsetMinutes * 60000);
  const pad = n => String(n).padStart(2,"0");
  const date = String(d.getUTCFullYear()) + "-" + pad(d.getUTCMonth()+1) + "-" + pad(d.getUTCDate());
  const clock = [d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds()].map(pad).join(":");
  const minutes = -row.offsetMinutes;
  const zone = "UTC" + (minutes >= 0 ? "+" : "-") + pad(Math.floor(Math.abs(minutes)/60)) + ":" + pad(Math.abs(minutes)%60);
  return {date,clock,zone,label:date.split("-").reverse().join("/") + " · " + clock + " (" + zone + ")"};
}
export const POINT_STATUS_LABELS = Object.freeze({
  pending:"Buscando localização naquele momento…", denied:"Localização não autorizada",
  unavailable:"Localização indisponível", timeout:"Localização não obtida a tempo",
  stale:"Localização fora do momento da marcação", interrupted:"Captura interrompida",
  "storage-error":"Não foi possível salvar a localização"
});
