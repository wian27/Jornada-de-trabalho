const MINUTE = 60000;
const GPS_GAP = 30000;
const ACTIVITY_MAX_AGE = 15000;
const VEHICLE_START_KMH = 10;
const GPS_ONLY_START_KMH = 18;
const STOP_KMH = 8;
const authKey = "jornada-auth-v1";
// Keep backup data bounded so continuous recording retains localStorage headroom.
const MAX_HISTORY_CACHE_CHARS = 500_000;
let owner = "", state = {}, watch = null, previous = null, anchor = null, candidate = null, motion = null, message = "";

const parse = (value) => JSON.parse(value || "{}");
const key = (id) => "jornada-cloud-v1:" + id;
const historyCacheKey = (id) => key(id) + ":history";
const save = () => { if (owner) localStorage.setItem(key(owner), JSON.stringify(state)); };
const now = () => Date.now();
const current = () => state.active?.segments.at(-1);

function addEvent(kind, at = now()) {
  const target = state.active ? (state.active.events ??= []) : (state.events ??= []);
  target.push({ kind, at });
}

function segment(type, start) {
  const last = current();
  if (last?.type === type) return;
  // A delayed GPS fix must never create an interval before a recorded point.
  start = Math.max(state.active.start, last?.start ?? state.active.start, start);
  if (last) last.end = start;
  state.active.segments.push({ type, start });
}

function motionBlocksPoint() {
  return current()?.type === "moving" ||
    (state.speedAt != null && now() - state.speedAt <= 8000 && state.speedKmh > STOP_KMH);
}

function setManualCategory(category, at) {
  const last = current();
  if (!last) return;
  // Keep known stopped evidence distinct from work/interval declared without GPS.
  const type = last.type === "stopped" && state.last != null && at - state.last <= GPS_GAP
    ? "stopped" : "gap";
  if (last.type === "stopped" && type === "gap") {
    const boundary = Math.max(last.start, Math.min(at, state.last ?? last.start));
    if (boundary < at) {
      segment("gap", boundary);
      current().category = last.category;
      if (last.manual) current().manual = true;
    }
  }
  current().end = Math.max(current().start, at);
  state.active.segments.push({ type, start: at, category, manual: true });
  state.manualAt = at;
  // Invalidate a motion candidate or queued GPS fixes from before the punch.
  previous = anchor = candidate = motion = null;
}

function metrics(shift, at = now()) {
  // Every live counter is derived from this journey only, not persisted totals.
  // cycle: since the last confirmed pause; drive: safety warning counter.
  const counts = { moving: 0, stopped: 0, gap: 0, work: 0, rest: 0, drive: 0, cycle: 0, reset: false };
  let verifiedPause = 0;
  for (const item of shift?.segments ?? []) {
    // Never advance either driving timer past the last accepted GPS evidence.
    const end = item.end ?? (item.type === "moving" && shift === state.active ? Math.min(at, state.last ?? item.start) : at);
    const duration = Math.max(0, end - item.start);
    counts[item.type] += duration;
    const moving = item.type === "moving";
    // An unobserved interval must not be estimated as driving or qualify a safety pause.
    if (item.type === "gap" && window.AndroidJornadaNative && ["stopped", "break", "work", "resume-pending"].includes(item.category)) {
      counts.stopped += duration;
    }
    if (moving || (item.type === "stopped" && item.category !== "break") ||
        (item.type === "gap" && ["work", "resume-pending"].includes(item.category))) counts.work += duration;
    if (moving) {
      counts.drive += duration;
      counts.cycle += duration;
    }
    if (item.category === "break" && (item.type === "stopped" || item.type === "gap")) {
      counts.rest += duration;
      counts.cycle = 0;
      if (item.type === "stopped") {
        verifiedPause += duration;
        if (verifiedPause >= 30 * MINUTE) {
          counts.drive = 0;
          counts.reset = true;
        }
      } else {
        verifiedPause = 0;
      }
    } else {
      verifiedPause = 0;
    }
  }
  let pauseStart = null, eventRest = 0;
  for (const item of [...(shift?.events ?? [])].sort((a, b) => a.at - b.at)) {
    if (item.kind === "pause" || item.kind === "manual-pause") pauseStart = item.at;
    else if (pauseStart !== null && ["manual-resume", "manual-resume-point", "auto-resume"].includes(item.kind)) {
      eventRest += Math.max(0, item.at - pauseStart);
      pauseStart = null;
    }
  }
  if (pauseStart !== null) eventRest += Math.max(0, (shift?.end ?? at) - pauseStart);
  counts.rest = Math.max(counts.rest, eventRest);
  return counts;
}

function gap() {
  if (state.active && state.last) {
    const last = current();
    const carried = ["break", "work", "resume-pending"].includes(last?.category) ? last.category : (motion ?? (last?.type === "moving" ? "moving" : "stopped"));
    segment("gap", state.last);
    if (current()?.type === "gap" && !current().category) current().category = carried;
    if (current()?.type === "gap" && last?.manual && ["break", "work", "resume-pending"].includes(carried)) {
      current().manual = true;
    }
    save();
  }
  previous = anchor = candidate = motion = null;
}

function stop() {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
  gap();
}

function qualifyPause(at) {
  const stop = current();
  if (!state.active || stop?.type !== "stopped" || stop.category === "resume-pending" ||
      stop.category === "work" || stop.category === "break" || stop.qualified30) return;
  const qualifiedAt = stop.start + 30 * MINUTE;
  if (at < qualifiedAt) return;
  stop.category = "break";
  stop.qualified30 = true;
  addEvent("auto-pause", qualifiedAt);
}

function sample(fix) {
  const at = Math.min(fix.timestamp, now());
  const coords = fix.coords;
  if (watch === null || !owner || now() - at > GPS_GAP || !Number.isFinite(coords.accuracy) ||
      coords.accuracy > 35 || (state.finishedAt && at <= state.finishedAt) ||
      (state.last && at < state.last) || (state.manualAt != null && at < state.manualAt) ||
      (state.active && at < state.active.start) || (previous && at <= previous)) return;
  if (previous && at - previous > GPS_GAP) gap();
  previous = at;
  let speed = coords.speed;
  if (!Number.isFinite(speed)) {
    if (!anchor) anchor = { at, coords };
    const seconds = (at - anchor.at) / 1000;
    if (seconds >= 5) {
      const latitude = (coords.latitude - anchor.coords.latitude) * 111195;
      const longitude = (coords.longitude - anchor.coords.longitude) * 111195 *
        Math.cos(coords.latitude * Math.PI / 180);
      speed = Math.max(0, Math.hypot(latitude, longitude) - Math.max(coords.accuracy, anchor.coords.accuracy)) / seconds;
      anchor = { at, coords };
    }
  }
  if (Number.isFinite(speed) && speed >= 0) { state.speedKmh = Math.round(speed * 3.6); state.speedAt = at; }
  // Use the activity captured with THIS fix, not the latest phone activity at drain time.
  const activity = fix.activity;
  const activityRecent = activity && Number.isFinite(activity.at) &&
    at >= activity.at && at - activity.at <= ACTIVITY_MAX_AGE;
  const nonVehicle = activityRecent && activity.confidence >= 60 &&
    ["walking", "on_foot", "running", "bicycle"].includes(activity.kind);
  const inVehicle = activityRecent && activity.confidence >= 75 && activity.kind === "vehicle";
  const kmh = Number.isFinite(speed) && speed >= 0 ? speed * 3.6 : null;
  const minimum = inVehicle ? VEHICLE_START_KMH : GPS_ONLY_START_KMH;
  const observed = nonVehicle ? "stopped" : kmh === null ? null :
    kmh >= minimum ? "moving" : kmh <= STOP_KMH ? "stopped" : null;
  let change;
  if (!observed) {
    candidate = null;
    // Uncertain movement cannot extend driving or automatically qualify as rest.
    // Keep a confirmed pause until genuine vehicle movement is confirmed.
    if (state.active && current()?.type !== "gap" &&
        !["break", "work", "resume-pending"].includes(current()?.category)) {
      segment("gap", at);
      current().category = "unconfirmed";
    }
    if (current()?.type === "gap") motion = null;
  } else if (observed === "stopped" && (nonVehicle || motion === "moving")) {
    if (motion !== "stopped") change = { type: "stopped", at };
    motion = "stopped";
    candidate = null;
  } else if (observed === motion) candidate = null;
  else {
    if (candidate?.type !== observed) candidate = { type: observed, at };
    if (at - candidate.at >= (observed === "moving" ? 6000 : 20000)) {
      motion = observed;
      change = candidate;
      candidate = null;
    }
  }
  if (change?.type === "stopped") state.wait = false;
  if (!state.active && change?.type === "moving" && !state.wait) {
    state.active = { id: crypto.randomUUID(), start: change.at, segments: [], events: state.events ?? [] };
    state.events = [];
    addEvent("start", change.at);
  }
  if (state.active && change) {
    const previousSegment = current();
    if (change.type === "moving" && (previousSegment?.type === "gap" || previousSegment?.category === "break")) addEvent("auto-resume", change.at);
    segment(change.type, change.at);
    if (change.type === "stopped" && previousSegment?.type === "gap" &&
        ["break", "work", "resume-pending"].includes(previousSegment.category)) {
      current().category = previousSegment.category;
      if (previousSegment.manual) current().manual = true;
    }
  }
  state.last = at;
  if (observed === "stopped") qualifyPause(at);
  message = "";
  save();
}

function start() {
  if (!owner || !state.wanted || watch !== null || document.hidden) return;
  if (!navigator.geolocation) { message = "Localização indisponível. Abra o app pelo Chrome em HTTPS."; return; }
  message = "Aguardando uma leitura precisa do GPS.";
  watch = navigator.geolocation.watchPosition(sample, (error) => {
    if (error.code === 1) stop();
    message = error.code === 1 ? "Permita a localização no navegador para continuar." : "GPS sem sinal recente.";
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
}

window.AndroidJornada = {
  readSession: () => localStorage.getItem(authKey) ?? "",
  saveSession(value) {
    if (value) localStorage.setItem(authKey, value); else localStorage.removeItem(authKey);
    return true;
  },
  openOwner(id) {
    if (owner === id) return;
    stop();
    owner = id;
    state = parse(localStorage.getItem(key(id)));
    // Older APKs saved these counters across journeys; ignore and remove them.
    delete state.drive;
    delete state.cycleDrive;
    delete state.cycleStartedAt;
    save();
    gap();
    start();
  },
  close(id, remove) {
    if (owner !== id) return;
    stop();
    if (remove) {
      localStorage.removeItem(key(id));
      localStorage.removeItem(historyCacheKey(id));
    }
    owner = "";
    state = {};
  },
  snapshot(id) {
    if (owner !== id) return "{}";
    return JSON.stringify({ wanted: state.wanted, running: watch !== null, active: state.active,
      events: state.active?.events ?? state.pending?.[0]?.events ?? state.events ?? [],
      metrics: metrics(state.active, window.AndroidJornadaNative || state.active?.events?.some(event =>
        ["manual-start", "manual-pause", "manual-resume-point"].includes(event.kind)) ? now() : (state.last ?? now())),
      pointBlocked: motionBlocksPoint(), lastGpsAt: state.last ?? null,
      speedKmh: state.speedAt && now() - state.speedAt <= 8000 ? state.speedKmh : null,
      lastTrip: state.lastTrip, pending: state.pending, message });
  },
  tracking(id, enabled) {
    if (owner !== id) return;
    if (state.wanted !== enabled) addEvent(enabled ? "gps-on" : "gps-off");
    state.wanted = enabled;
    message = "";
    save();
    if (enabled) start(); else stop();
  },
  startManual(id) {
    if (owner !== id || state.active || motionBlocksPoint()) return false;
    const at = now();
    state.active = { id: crypto.randomUUID(), start: at, segments: [
      { type: "gap", start: at, category: "work", manual: true }
    ], events: state.events ?? [] };
    state.events = [];
    state.last = at;
    state.manualAt = at;
    state.wait = false;
    previous = anchor = candidate = motion = null;
    addEvent("manual-start", at);
    save();
    return true;
  },
  pauseManual(id) {
    if (owner !== id || !state.active || motionBlocksPoint() || current()?.category === "break") return false;
    const at = now();
    setManualCategory("break", at);
    addEvent("manual-pause", at);
    save();
    window.AndroidJornadaNative?.acknowledgePausePrompt?.();
    return true;
  },
  resumeManual(id) {
    if (owner !== id || !state.active || motionBlocksPoint() || current()?.category !== "break") return false;
    const at = now();
    setManualCategory("work", at);
    addEvent("manual-resume-point", at);
    save();
    return true;
  },
  finish(id) {
    if (owner !== id || !state.active) return false;
    const manualShift = state.active.events?.some(event => event.kind === "manual-start");
    if (manualShift && motionBlocksPoint()) return false;
    const at = now();
    state.wait = current()?.type === "moving" || (current()?.type === "gap" && current().category === "moving");
    gap();
    current().end = at;
    state.active.end = at;
    state.active.metrics = metrics(state.active, at);
    state.lastTrip = { start: state.active.start, end: at };
    state.finishedAt = at;
    delete state.drive;
    delete state.cycleDrive;
    delete state.cycleStartedAt;
    addEvent("finish", at);
    (state.pending ??= []).push(state.active);
    state.events = [];
    delete state.active;
    delete state.manualAt;
    if (manualShift) {
      // Ending a manual shift must not silently clock the driver back in.
      state.wanted = false;
      stop();
    }
    save();
    window.AndroidJornadaNative?.acknowledgePausePrompt?.();
    return true;
  },
  pause(id) {
    if (owner === id && current()?.type === "stopped" && current().category !== "break") {
      current().category = "break";
      addEvent("pause");
      save();
      window.AndroidJornadaNative?.acknowledgePausePrompt?.();
    }
  },
  classifyStop(id, category) {
    if (owner !== id || current()?.type !== "stopped" || !["work", "break"].includes(category) ||
        current().category === "break" || current().category === "work") return;
    current().category = category;
    addEvent(category === "break" ? "pause" : "stop-work");
    save();
    window.AndroidJornadaNative?.acknowledgePausePrompt?.();
  },
  resume(id) {
    if (owner !== id || current()?.type !== "stopped" || current().category !== "break") return;
    const at = now();
    current().end = Math.max(current().start, at);
    state.active.segments.push({ type: "stopped", start: at, category: "resume-pending" });
    addEvent("manual-resume", at);
    save();
  },
  readHistory(id) {
    if (owner !== id) return "[]";
    try {
      const value = localStorage.getItem(historyCacheKey(id));
      return Array.isArray(JSON.parse(value || "[]")) ? (value || "[]") : "[]";
    } catch { return "[]"; }
  },
  cacheHistory(id, value) {
    if (owner !== id) return false;
    try {
      const records = JSON.parse(value);
      if (!Array.isArray(records)) return false;
      if (value.length <= MAX_HISTORY_CACHE_CHARS) {
        localStorage.setItem(historyCacheKey(id), value);
        return true;
      }
      // Prefer the newest completed records when the full history will not fit.
      const selected = [];
      let size = 2;
      for (const row of records.filter(item => item && Number.isFinite(item.start))
          .sort((a, b) => b.start - a.start)) {
        const entry = JSON.stringify(row);
        const nextSize = size + entry.length + (selected.length ? 1 : 0);
        if (nextSize > MAX_HISTORY_CACHE_CHARS) break;
        selected.push(entry);
        size = nextSize;
      }
      localStorage.setItem(historyCacheKey(id), "[" + selected.join(",") + "]");
      return false;
    } catch { return false; }
  },
  synced(id, shift) {
    if (owner === id) { state.pending = state.pending?.filter((row) => row.id !== shift); save(); }
  },
  openAccountPage(url) { window.open(url, "_blank", "noopener,noreferrer"); }
};

setInterval(() => { if (previous && now() - previous > GPS_GAP) gap(); }, 2000);
document.addEventListener("visibilitychange", () => { if (document.hidden) gap(); else start(); });
window.addEventListener("pagehide", stop);
window.addEventListener("pageshow", start);
if ("serviceWorker" in navigator) void navigator.serviceWorker.register("./sw.js").catch(() => {});


