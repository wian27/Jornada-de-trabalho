import { createManualPointUI } from "./manual-point-ui.js";
import { createPointReportUI } from "./report-ui.js";
import { deleteAccount, getConfig, listShifts, refreshSession, resetPassword, saveShift, signIn, signUp } from "./account-api.js";

const $ = (id) => document.getElementById(id);
const device = window.AndroidJornada;
const pointReport = createPointReportUI();
const manualPoint = createManualPointUI();
function selectMode(manual) {
  $("modeJourney").setAttribute("aria-pressed", String(!manual));
  $("modeManual").setAttribute("aria-pressed", String(manual));
  $("journeyPanel").hidden = manual;
  $("manualPointPanel").hidden = !manual;
}
$("modeJourney").onclick = () => selectMode(false);
$("modeManual").onclick = () => selectMode(true);
const isAndroid = typeof device.notificationSettings === "function";
const GUEST = "00000000-0000-0000-0000-000000000000";
const CYCLE_MS = 24 * 60 * 60 * 1000;
const PAUSE_PROMPT_MS = 5 * 60 * 1000;
const config = await getConfig().catch(() => null);
const date = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const pointDate = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium" });
const eventLabels = { "gps-on":"GPS ligado", "gps-off":"GPS desligado",
  start:"Início da jornada detectado pelo GPS", "manual-start":"Início informado (versão anterior)",
  pause:"Pausa confirmada", "manual-pause":"Início de intervalo registrado pelo motorista",
  "stop-work":"Parada classificada como trabalho", "auto-pause":"Pausa de 30 min reconhecida automaticamente",
  "manual-resume":"Retomada marcada pelo motorista", "manual-resume-point":"Retorno ao trabalho registrado pelo motorista",
  "auto-resume":"Retomada detectada pelo GPS", finish:"Jornada encerrada pelo motorista" };
const pointKinds = new Set(["start", "manual-start", "pause", "manual-pause", "stop-work", "auto-pause",
  "manual-resume", "manual-resume-point", "auto-resume", "finish"]);
let session;
let refreshInFlight;
let syncing = false;
let cloud = [];
let latest = {};
let accountBusy = false;
let historyKey = "";
let readyLocal = [];
let syncAgain = false;
let reachedWebAlert = "";

function time(milliseconds = 0) {
  const minutes = Math.floor(Math.max(0, milliseconds) / 60000);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function durationLabel(milliseconds = 0) {
  const totalMinutes = Math.floor(Math.max(0, milliseconds) / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h${String(minutes).padStart(2, "0")}`;
}

function localDateKey(timestamp) {
  const value = new Date(timestamp);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function selectedHistoryRange() {
  const selected = $("historyDate").value || localDateKey(Date.now());
  const [year, month, day] = selected.split("-").map(Number);
  const start = new Date(year, month - 1, day);
  const end = new Date(start);
  const period = $("historyPeriod").value;
  if (period === "week") {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    end.setTime(start.getTime());
    end.setDate(end.getDate() + 7);
  } else if (period === "month") {
    start.setDate(1);
    end.setFullYear(start.getFullYear(), start.getMonth() + 1, 1);
  } else if (period === "year") {
    start.setMonth(0, 1);
    end.setFullYear(start.getFullYear() + 1, 0, 1);
  } else {
    end.setDate(end.getDate() + 1);
  }
  return { start: start.getTime(), end: end.getTime() };
}

function buildCycles(shift, now = Date.now()) {
  if (!Number.isFinite(shift?.start)) return [];
  const active = !Number.isFinite(shift.end);
  const end = active ? now : shift.end;
  if (end <= shift.start) return [];
  const result = [];
  for (let index = 0, start = shift.start; start < end; index++, start += CYCLE_MS) {
    const cycleEnd = Math.min(start + CYCLE_MS, end);
    const complete = !active || cycleEnd >= start + CYCLE_MS;
    const segments = [];
    const totals = { moving: 0, breaks: 0, other: 0, gap: 0, work: 0 };
    for (const item of shift.segments ?? []) {
      const itemStart = Math.max(start, item.start);
      const itemEnd = Math.min(cycleEnd, item.end ?? end);
      if (itemEnd <= itemStart) continue;
      const type = item.type === "moving" ? "drive" :
        (item.category === "break" ? "break" : item.category === "work" && item.manual ? "work" :
          item.type === "gap" ? "gap" : "other");
      const piece = { type, start: itemStart, end: itemEnd };
      const previous = segments.at(-1);
      if (previous?.type === type && previous.end === itemStart) previous.end = itemEnd;
      else segments.push(piece);
      if (type === "drive") totals.moving += itemEnd - itemStart;
      else if (type === "break") totals.breaks += itemEnd - itemStart;
      else if (type === "gap") totals.gap += itemEnd - itemStart;
      else if (type === "work") totals.work += itemEnd - itemStart;
      else totals.other += itemEnd - itemStart;
    }
    result.push({ id: `${shift.id ?? shift.start}-cycle-${index}`, index, shift, start, end: cycleEnd,
      complete, elapsed: cycleEnd - start, segments, totals });
  }
  return result;
}

function appendCycleTimeline(container, cycle) {
  container.replaceChildren();
  container.setAttribute("aria-label", `Ciclo de 24 horas: direção ${durationLabel(cycle.totals.moving)}, pausa ${durationLabel(cycle.totals.breaks)}, outros períodos ${durationLabel(cycle.totals.other + cycle.totals.gap)}, trabalho informado ${durationLabel(cycle.totals.work)}`);
  for (const part of cycle.segments) {
    const block = document.createElement("span");
    block.className = `cycle-${part.type}`;
    block.style.width = `${Math.min(100, (part.end - part.start) / CYCLE_MS * 100)}%`;
    block.title = `${part.type === "drive" ? "Direção" : part.type === "break" ? "Pausa" : part.type === "gap" ? "GPS sem confirmação" : part.type === "work" ? "Trabalho informado" : "Parada"} · ${durationLabel(part.end - part.start)}`;
    container.append(block);
  }
  const remaining = Math.max(0, CYCLE_MS - cycle.elapsed);
  if (remaining) {
    const empty = document.createElement("span");
    empty.className = "cycle-empty";
    empty.style.width = `${remaining / CYCLE_MS * 100}%`;
    container.append(empty);
  }
}

function renderCycle(shift) {
  const now = shift?.end ?? Date.now();
  const cycles = buildCycles(shift, now);
  const cycle = cycles.at(-1);
  const timeline = $("cycleTimeline");
  if (!cycle) {
    timeline.replaceChildren(Object.assign(document.createElement("span"), { className: "cycle-empty" }));
    txt("cycleClock", "00:00 / 24:00");
    txt("cycleSummary", "O ciclo aparece quando a jornada começar.");
    return;
  }
  appendCycleTimeline(timeline, cycle);
  txt("cycleClock", `${time(cycle.elapsed)} / 24:00`);
  txt("cycleSummary", `Ciclo ${cycle.index + 1} · Direção ${durationLabel(cycle.totals.moving)} · Pausa ${durationLabel(cycle.totals.breaks)} · Trabalho informado ${durationLabel(cycle.totals.work)} · Outros períodos ${durationLabel(cycle.totals.other + cycle.totals.gap)}${cycle.complete ? " · Ciclo concluído" : " · Em andamento"}`);
}

function localTime(timestamp, seconds = false) {
  const value = new Date(timestamp);
  return new Date(timestamp - value.getTimezoneOffset() * 60000).toISOString().slice(0, seconds ? 19 : 16);
}

function txt(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}

function saveSession(data) {
  const next = { access_token: data.access_token, refresh_token: data.refresh_token,
    user: data.user ? { ...data.user, email: data.user.email ?? (data.user.id === session?.user?.id ? session.user.email : undefined) } : session?.user, expires_at: data.expires_at ?? Date.now() / 1000 + data.expires_in };
  if (!next.user?.id || !next.access_token || !next.refresh_token) throw new Error("Sessão inválida.");
  if (!device.saveSession(JSON.stringify(next))) throw new Error("O aparelho não conseguiu salvar a sessão.");
  session = next;
}

function show(next) {
  session = next;
  $("access").hidden = !!next;
  $("dashboard").hidden = !next;
  if (!next) { pointReport.reset(); manualPoint.reset(); return; }
  device.openOwner(next.user.id);
  manualPoint.open(next.user.id);
  selectMode(false);
  cloud = next.guest ? [] : JSON.parse(device.readHistory(next.user.id));
  txt("who", next.user.email ?? "Teste neste aparelho");
  txt("pointStatus", "");
  $("syncButton").hidden = next.guest || !config;
  $("deleteOpen").hidden = next.guest || !config;
  if (next.guest) txt("syncStatus", "Modo local. As jornadas ficam neste aparelho.");
  else if (!config) txt("syncStatus", "Sem conexão com a configuração. Usando os registros locais disponíveis.");
  historyKey = "";
  render();
  void sync();
}

async function token() {
  if (session.expires_at > Date.now() / 1000 + 60) return session.access_token;
  if (!refreshInFlight) {
    const current = session;
    refreshInFlight = refreshSession(config, current.refresh_token).then((reply) => {
      if (session?.user.id !== current.user.id) throw new Error("A conta mudou durante a sincronização.");
      saveSession(reply);
      return session.access_token;
    }).finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}

function clearAccount(removeLocal = false) {
  if (removeLocal) manualPoint.erase(session.user.id);
  device.close(session.user.id, removeLocal);
  device.saveSession("");
  cloud = [];
  readyLocal = [];
  latest = {};
  $("deleteForm").hidden = true;
  $("deletePassword").value = "";
  show(null);
}

function snapshot() {
  return JSON.parse(device.snapshot(session.user.id) || "{}");
}

async function sync() {
  if (!session || session.guest || accountBusy || !config) return;
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  const user = session.user.id;
  txt("syncStatus", "Sincronizando…");
  try {
    const access = await token();
    for (const shift of snapshot().pending ?? []) {
      if (session?.user.id !== user) return;
      await saveShift(config, user, access, shift);
      if (session?.user.id !== user) return;
      readyLocal = [shift, ...readyLocal.filter((row) => row.id !== shift.id)];
      // Retain a usable offline copy before removing the pending record.
      const cached = new Map([...cloud, ...readyLocal].map(row => [row.id, row]));
      const completeCache = device.cacheHistory(user, JSON.stringify([...cached.values()]));
      if (completeCache || JSON.parse(device.readHistory(user)).some(row => row.id === shift.id)) device.synced(user, shift.id);
    }
    const downloaded = await listShifts(config, user, access);
    if (session?.user.id !== user) return;
    cloud = downloaded;
    const cached = device.cacheHistory(user, JSON.stringify(cloud));
    const fetched = new Set(cloud.map((row) => row.id));
    readyLocal = readyLocal.filter((row) => !fetched.has(row.id));
    txt("syncStatus", cached ? "Histórico sincronizado." : "Histórico sincronizado. Cópia offline parcial por limite de armazenamento.");
  } catch (error) {
    if (session?.user.id !== user) return;
    if (["TOKEN_EXPIRED", "INVALID_REFRESH_TOKEN", "USER_NOT_FOUND"].includes(error.code)) {
      clearAccount();
      txt("accessStatus", "Entre novamente para retomar a sincronização.");
    } else {
      txt("syncStatus", "Sincronização indisponível. As jornadas novas ficam no aparelho até a próxima tentativa.");
    }
  } finally {
    syncing = false;
    render();
    if (syncAgain) {
      syncAgain = false;
      void sync();
    }
  }
}

function renderHistory(shifts) {
  const filter = selectedHistoryRange();
  const cycles = shifts.flatMap((shift) => buildCycles(shift).filter((cycle) =>
    (cycle.complete || Number.isFinite(shift.end)) && cycle.end > filter.start && cycle.start < filter.end));
  const key = JSON.stringify({ cycles: cycles.map((item) => [item.id, item.end, item.totals, item.shift.events]), period: $("historyPeriod").value, date: $("historyDate").value });
  if (key === historyKey) return;
  historyKey = key;
  const list = $("history");
  const open = new Set([...list.querySelectorAll("details[open]")].map((item) => item.dataset.id));
  list.replaceChildren();
  if (!cycles.length) {
    list.textContent = "Nenhum ciclo registrado neste período.";
    return;
  }
  for (const cycle of cycles) {
    const row = document.createElement("details");
    row.className = "cycle-record";
    row.dataset.id = cycle.id;
    row.open = open.has(cycle.id);
    const summary = document.createElement("summary");
    summary.textContent = `${date.format(cycle.start)} · Ciclo ${cycle.index + 1} · ${cycle.elapsed >= CYCLE_MS ? "24 horas" : "período final"}`;
    const desc = document.createElement("p");
    desc.textContent = `Direção ${time(cycle.totals.moving)} · Pausa ${time(cycle.totals.breaks)} · Trabalho informado ${time(cycle.totals.work)} · Outros períodos ${time(cycle.totals.other)} · GPS sem confirmação ${time(cycle.totals.gap)}`;
    const timeline = document.createElement("div");
    timeline.className = "cycle-timeline";
    timeline.setAttribute("role", "img");
    appendCycleTimeline(timeline, cycle);
    const span = document.createElement("small");
    span.textContent = `${date.format(cycle.start)} → ${date.format(cycle.end)} · ${time(cycle.elapsed)} registrados`;
    const intervals = document.createElement("ul");
    for (const item of cycle.segments) {
      const line = document.createElement("li");
      const title = item.type === "drive" ? "Direção" : item.type === "break" ? "Pausa" : item.type === "gap" ? "GPS sem confirmação" : item.type === "work" ? "Trabalho informado" : "Parada ou trabalho";
      line.textContent = `${title} · ${date.format(item.start)} → ${date.format(item.end)} · ${time(item.end - item.start)}`;
      intervals.append(line);
    }
    row.append(summary, desc, timeline, span, intervals);
    const points = (cycle.shift.events ?? []).filter(item => pointKinds.has(item.kind) &&
      item.at >= cycle.start && (item.at < cycle.end || (cycle.end === cycle.shift.end && item.at === cycle.end)));
    if (points.length) {
      const heading = document.createElement("strong");
      heading.textContent = "Eventos da jornada";
      const records = document.createElement("ul");
      records.className = "point-records";
      for (const item of [...points].sort((a, b) => a.at - b.at)) {
        const record = document.createElement("li");
        record.textContent = pointDate.format(item.at) + " · " + eventLabels[item.kind];
        records.append(record);
      }
      row.append(heading, records);
    }
    if (Number.isFinite(cycle.shift.end) && cycle.end === cycle.shift.end) {
      const use = document.createElement("button");
      use.textContent = "Calcular retorno desta jornada";
      use.onclick = () => {
        $("entry").value = localTime(cycle.shift.start);
        $("actual").value = localTime(Math.ceil(cycle.shift.end / 1000) * 1000, true);
        $("calculator").requestSubmit();
        $("result").scrollIntoView({ block: "nearest" });
      };
      row.append(use);
    }
    list.append(row);
  }
}

function renderActivity() {
  const list = $("activityLog");
  const promptStop = latest.active?.segments?.at(-1);
  const promptElapsed = promptStop?.type === "stopped" && promptStop.category !== "break" &&
    promptStop.category !== "work" && promptStop.category !== "resume-pending" ? Date.now() - promptStop.start : 0;
  $("pausePrompt").hidden = promptElapsed < PAUSE_PROMPT_MS;
  const resumeGroupExpanded = list.querySelector("details[data-auto-resume-group]")?.open ?? false;
  list.replaceChildren();
  const activityShift = latest.active ?? [...(latest.pending ?? []), ...readyLocal, ...cloud].sort((a,b)=>b.start-a.start)[0];
  const events = [...(activityShift?.events ?? latest.events ?? [])].sort((a,b)=>a.at-b.at);
  const labels = eventLabels;
  if (!events.length) {
    const empty=document.createElement("li"); empty.textContent="Os registros aparecerão quando você iniciar a jornada."; list.append(empty);
  } else {
    const resumeEvents = events.filter((item) => item.kind === "auto-resume");
    let resumeGroupAdded = false;
    for (const item of events) {
      if (item.kind === "auto-resume" && resumeEvents.length > 1) {
        if (resumeGroupAdded) continue;
        resumeGroupAdded = true;
        const row = document.createElement("li"), details = document.createElement("details");
        details.dataset.autoResumeGroup = "true";
        details.open = resumeGroupExpanded;
        const summary = document.createElement("summary"), label = document.createElement("span");
        const count = document.createElement("span"), firstTime = document.createElement("time");
        label.className = "activity-summary-label";
        label.textContent = labels["auto-resume"];
        count.className = "activity-count";
        count.textContent = `${resumeEvents.length} retomadas`;
        firstTime.dateTime = new Date(resumeEvents[0].at).toISOString();
        firstTime.textContent = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(resumeEvents[0].at);
        summary.append(label, count, firstTime);
        details.append(summary);
        const history = document.createElement("ul");
        history.className = "activity-sublist";
        for (const resume of resumeEvents) {
          const entry = document.createElement("li"), time = document.createElement("time");
          entry.append(document.createTextNode(labels["auto-resume"]));
          time.dateTime = new Date(resume.at).toISOString();
          time.textContent = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(resume.at);
          entry.append(time);
          history.append(entry);
        }
        details.append(history);
        row.className = "activity-group";
        row.append(details);
        list.append(row);
        continue;
      }
      const row = document.createElement("li"), label = document.createElement("span"), at = document.createElement("time");
      label.textContent = labels[item.kind] ?? "Ação registrada";
      at.dateTime = new Date(item.at).toISOString();
      at.textContent = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" }).format(item.at);
      row.append(label, at);
      list.append(row);
    }
  }
  const metrics=latest.active ? latest.metrics ?? {} : activityShift?.metrics ?? latest.metrics ?? {};
  const eventItems = activityShift?.events ?? latest.events ?? [];
  let pauseStart = null, eventRest = 0;
  for (const item of [...eventItems].sort((a,b)=>a.at-b.at)) {
    if (item.kind === "pause" || item.kind === "manual-pause") pauseStart = item.at;
    else if (pauseStart !== null && ["manual-resume", "manual-resume-point", "auto-resume"].includes(item.kind)) {
      eventRest += Math.max(0,item.at-pauseStart); pauseStart = null;
    }
  }
  if (pauseStart !== null) eventRest += Math.max(0,(activityShift?.end ?? Date.now())-pauseStart);
  const rest=Math.max(0,metrics.rest ?? 0,eventRest);
  txt("activityWork",time(metrics.work ?? Math.max(0,(metrics.moving ?? 0)+(metrics.stopped ?? 0)-rest)));
  txt("activityRest",time(rest));
}

function render() {
  if (!session) return;
  latest = snapshot();
  const metrics = latest.metrics ?? {};
  const active = latest.active;
  const current = active?.segments?.at(-1);
  txt("cycle", time(metrics.cycle ?? metrics.drive));
  txt("moving", time(metrics.moving));
  txt("stopped", time(metrics.stopped));
  const mostRecent = active ?? [...(latest.pending ?? []), ...readyLocal, ...cloud].sort((a, b) => b.start - a.start)[0];
  renderCycle(mostRecent);
  const segments = active?.segments ?? [];
  let currentPause = 0;
  for (let i = segments.length - 1; i >= 0; i--) {
    const item = segments[i];
    const isStopped = item.type === "stopped" && !["resume-pending", "work"].includes(item.category);
    const isGpsGapDuringStop = item.type === "gap" && !["moving", "work", "resume-pending"].includes(item.category);
    if (!isStopped && !isGpsGapDuringStop) break;
    currentPause += Math.max(0, (item.end ?? Date.now()) - item.start);
  }
  txt("rest", time(currentPause));
  $("restLabel").textContent = "Pausa atual";
  renderActivity();
  txt("gps", latest.running ? "GPS monitorando" : latest.wanted ? "GPS aguardando" : "GPS desligado");
  txt("gpsToggle", latest.wanted ? "Desativar GPS" : "Ativar GPS");
  $("retryGps").hidden = !latest.wanted || latest.running;
  $("finish").disabled = !active || latest.pointBlocked;
  $("break").disabled = !active || latest.pointBlocked || current?.category === "break";
  $("resume").disabled = !active || latest.pointBlocked || current?.category !== "break";
  const stopped = current?.type === "stopped";
  const gap = current?.type === "gap";
  const drive = metrics.drive ?? 0;
  const alert = drive >= 330 * 60000 ? "Você atingiu 5h30 de direção registrada. Pare assim que for seguro." :
    drive >= 300 * 60000 ? "Faltam até 30 min para 5h30. Procure um local seguro." :
    drive >= 270 * 60000 ? "Falta até 1h para 5h30. Planeje a parada." : "";
  txt("hint", latest.message || (gap && current?.category === "break" ? "Intervalo registrado. GPS sem confirmação." :
    gap && current?.manual && current?.category === "work" ? "Trabalho informado pelo motorista. Direção ainda sem confirmação do GPS." :
    gap ? "GPS sem confirmação. A lacuna fica no histórico." :
    stopped && current.category === "break" ? "Pausa confirmada. Cronômetro do ciclo zerado; os avisos de direção são reiniciados após 30 min de pausa registrada." :
    alert || (stopped ? "Parada atual. Confirme uma pausa ou aguarde o reconhecimento após 30 min." :
    active ? "Em movimento" : "Ative o GPS para início automático da jornada.")));
  if (!isAndroid && alert && reachedWebAlert !== alert && latest.running) {
    reachedWebAlert = alert;
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      navigator.serviceWorker?.ready.then((worker) => worker.showNotification("Aviso de direção", { body: alert })).catch(() => {});
    }
  }
  if (!alert) reachedWebAlert = "";
  $("notificationNotice").hidden = !isAndroid || latest.alerts !== false;
  const distinct = new Map();
  for (const shift of [...cloud, ...readyLocal, ...(latest.pending ?? [])]) distinct.set(shift.id, shift);
  if (latest.active) distinct.set(latest.active.id, latest.active);
  const history = [...distinct.values()].sort((a, b) => b.start - a.start);
  renderHistory(history);
  pointReport.update({ shifts: history, lastGpsAt: latest.lastGpsAt, owner: session.user.email ?? (session.guest ? "Registro local" : "Conta autenticada") });
}

async function authAction(signup) {
  if (accountBusy) return;
  accountBusy = true;
  txt("accessStatus", "Aguarde…");
  try {
    const email = $("email").value.trim();
    const password = $("password").value;
    const reply = await (signup ? signUp(config, email, password) : signIn(config, email, password));
    saveSession(reply);
    show(session);
    txt("accessStatus", "");
  } catch (error) {
    txt("accessStatus", error.message || "Não foi possível entrar.");
  } finally {
    $("password").value = "";
    accountBusy = false;
    void sync();
  }
}

$("login").onsubmit = (event) => {
  event.preventDefault();
  void authAction(event.submitter?.value === "signup");
};
$("recover").onclick = async () => {
  const email = $("email");
  if (!email.reportValidity()) return;
  try {
    await resetPassword(config, email.value.trim());
    txt("accessStatus", "Se houver uma conta, você receberá o link para redefinir a senha.");
  } catch (error) { txt("accessStatus", error.message); }
};
$("offline").onclick = () => show({ guest: true, user: { id: GUEST } });
$("gpsToggle").onclick = () => {
  device.tracking(session.user.id, !latest.wanted);
  if (!isAndroid && !latest.wanted && typeof Notification !== "undefined" &&
      Notification.permission === "default") void Notification.requestPermission().catch(() => {});
};
$("retryGps").onclick = () => device.tracking(session.user.id, true);
function recordJourneyAction(action, description) {
  if (!session || !device[action](session.user.id)) {
    txt("pointStatus", "Não foi possível registrar. Confira a jornada e mantenha o veículo parado.");
    render();
    return false;
  }
  txt("pointStatus", description + " · " + pointDate.format(Date.now()));
  render();
  return true;
}
$("finish").onclick = () => {
  if (!latest.active) return;
  const manual = latest.active.events?.some(event => event.kind === "manual-start");
  if (!confirm(manual ? "Encerrar a jornada iniciada na versão anterior e desligar o GPS?" :
      "Encerrar a jornada agora? O GPS continuará ativo para detectar nova jornada.")) return;
  if (recordJourneyAction("finish", "Jornada encerrada")) void sync();
};
$("break").onclick = () => recordJourneyAction("pauseManual", "Início do intervalo registrado");
$("resume").onclick = () => recordJourneyAction("resumeManual", "Retorno registrado");
$("confirmPause").onclick = () => device.pause(session.user.id);
$("confirmWork").onclick = () => device.classifyStop(session.user.id, "work");
for (const id of ["historyPeriod", "historyDate"]) {
  $(id).addEventListener("change", () => { historyKey = ""; render(); });
}
$("notificationSettings").onclick = () => device.notificationSettings?.();
$("syncButton").onclick = sync;
$("logout").onclick = async () => {
  if (accountBusy) return;
  if (!confirm("Sair da conta e interromper o registro neste aparelho?")) return;
  accountBusy = true;
  clearAccount();
  accountBusy = false;
};
$("deleteOpen").onclick = () => { $("deleteForm").hidden = false; $("deletePassword").focus(); };
$("cancelDelete").onclick = () => { $("deletePassword").value = ""; $("deleteForm").hidden = true; };
$("deleteForm").onsubmit = async (event) => {
  event.preventDefault();
  if (accountBusy) return;
  accountBusy = true;
  txt("accountStatus", "Excluindo conta…");
  try {
    const reply = await signIn(config, session.user.email, $("deletePassword").value);
    await deleteAccount(config, session.user.id, reply.access_token);
    clearAccount(true);
    txt("accessStatus", "Conta, jornadas sincronizadas e pontos manuais locais excluídos.");
  } catch (error) { txt("accountStatus", error.message || "Não foi possível excluir a conta."); }
  finally { $("deletePassword").value = ""; accountBusy = false; }
};
function calculateSchedule() {
  const form = $("calculator");
  if (!form.reportValidity()) return;
  const start = new Date($("entry").value).getTime();
  const planned = start + ($("target").valueAsNumber + $("pauses").valueAsNumber) * 60000;
  const actual = $("actual").value ? new Date($("actual").value).getTime() : null;
  const result = $("result");
  result.hidden = false;
  if (!Number.isFinite(start) || !Number.isFinite(planned) ||
      (actual !== null && (!Number.isFinite(actual) || actual < start))) {
    txt("result", "Confira os horários: a saída real deve ser igual ou posterior ao início.");
    return;
  }
  const returnAt = Math.ceil(((actual ?? planned) + $("restHours").valueAsNumber * 3600000) / 60000) * 60000;
  txt("result", `Saída planejada: ${date.format(planned)}\n${actual === null ? "Retorno estimado" : "Retorno após a saída real"}: ${date.format(returnAt)}\nDescanso entre jornadas aplicado: ${$("restHours").valueAsNumber} h`);
}
$("calculator").addEventListener("submit", (event) => { event.preventDefault(); calculateSchedule(); });
$("calculate").addEventListener("click", calculateSchedule);

$("entry").value = localTime(Date.now());
$("historyDate").value = localDateKey(Date.now());
txt("gpsNotice", isAndroid ?
  "O Android mantém o GPS ativo com uma notificação, inclusive com a tela apagada. Confirme a pausa somente quando estiver descansando, com o caminhão parado." :
  "Na web, mantenha a página visível para acompanhamento do GPS. O ponto manual é separado do monitoramento GPS.");
if (config?.accountUrl?.startsWith("https://")) {
  $("footer").hidden = false;
  $("privacy").onclick = () => device.openAccountPage(new URL("privacidade.html", config.accountUrl).href);
  $("accountPage").onclick = () => device.openAccountPage(config.accountUrl);
}
if (!isAndroid) {
  const storeLink = "https://play.google.com/store/apps/details?id=br.com.wsdevtech.jornada";
  $("playLink").hidden = config?.playStoreUrl !== storeLink;
  $("playPending").hidden = !$("playLink").hidden;
  if (!$("playLink").hidden) $("playLink").href = storeLink;
}
if (!config) {
  $("login").hidden = true;
  $("offline").hidden = false;
  txt("accessDescription", "O Firebase ainda não está configurado nesta versão. Você pode testar o GPS e os horários neste aparelho.");
}
try {
  const saved = device.readSession();
  if (saved) show(JSON.parse(saved));
} catch { device.saveSession(""); }
setInterval(render, 1000);
setInterval(sync, 60000);
window.addEventListener("online", sync);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { render(); void sync(); } });
