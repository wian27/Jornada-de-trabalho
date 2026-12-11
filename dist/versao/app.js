import { deleteAccount, getConfig, listShifts, refreshSession, resetPassword, saveShift, signIn, signUp } from "./account-api.js";

const $ = (id) => document.getElementById(id);
const device = window.AndroidJornada;
const isAndroid = typeof device.notificationSettings === "function";
const GUEST = "00000000-0000-0000-0000-000000000000";
const config = await getConfig().catch(() => null);
const date = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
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

function localTime(timestamp, seconds = false) {
  const value = new Date(timestamp);
  return new Date(timestamp - value.getTimezoneOffset() * 60000).toISOString().slice(0, seconds ? 19 : 16);
}

function txt(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}

function saveSession(data) {
  const next = { access_token: data.access_token, refresh_token: data.refresh_token,
    user: data.user ?? session?.user, expires_at: data.expires_at ?? Date.now() / 1000 + data.expires_in };
  if (!next.user?.id || !next.access_token || !next.refresh_token) throw new Error("Sessão inválida.");
  if (!device.saveSession(JSON.stringify(next))) throw new Error("O aparelho não conseguiu salvar a sessão.");
  session = next;
}

function show(next) {
  session = next;
  $("access").hidden = !!next;
  $("dashboard").hidden = !next;
  if (!next) return;
  device.openOwner(next.user.id);
  txt("who", next.user.email ?? "Teste neste aparelho");
  $("syncButton").hidden = next.guest;
  $("deleteOpen").hidden = next.guest;
  if (next.guest) txt("syncStatus", "Modo local. As jornadas ficam neste aparelho.");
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
  if (!session || session.guest || accountBusy) return;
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
      device.synced(user, shift.id);
    }
    cloud = await listShifts(config, user, access);
    if (session?.user.id !== user) return;
    const fetched = new Set(cloud.map((row) => row.id));
    readyLocal = readyLocal.filter((row) => !fetched.has(row.id));
    txt("syncStatus", "Histórico sincronizado.");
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
  const key = JSON.stringify(shifts);
  if (key === historyKey) return;
  historyKey = key;
  const list = $("history");
  const open = new Set([...list.querySelectorAll("details[open]")].map((item) => item.dataset.id));
  list.replaceChildren();
  if (!shifts.length) {
    list.textContent = "As jornadas encerradas aparecem aqui.";
    return;
  }
  for (const shift of shifts) {
    const row = document.createElement("details");
    row.className = "record";
    row.dataset.id = shift.id;
    row.open = open.has(shift.id);
    const summary = document.createElement("summary");
    summary.textContent = date.format(shift.start) + " · " + time(shift.metrics?.moving) + " de direção";
    const desc = document.createElement("p");
    desc.textContent = `Parado ${time(shift.metrics?.stopped)} · Pausa confirmada ${time(shift.metrics?.rest)} · GPS sem confirmação ${time(shift.metrics?.gap)}`;
    const intervals = document.createElement("ul");
    for (const item of shift.segments ?? []) {
      const line = document.createElement("li");
      const title = item.type === "moving" ? "Em movimento" :
        item.type === "gap" && item.category === "break" ? "Pausa confirmada · GPS sem sinal" :
        item.type === "gap" ? "GPS sem confirmação" : item.category === "break" ? "Pausa confirmada" : "Parada";
      line.textContent = `${title} · ${date.format(item.start)} → ${date.format(item.end)}`;
      intervals.append(line);
    }
    const use = document.createElement("button");
    use.textContent = "Calcular retorno";
    use.onclick = () => {
      $("entry").value = localTime(shift.start);
      $("actual").value = localTime(Math.ceil(shift.end / 1000) * 1000, true);
      $("calculator").requestSubmit();
      $("result").scrollIntoView({ block: "nearest" });
    };
    row.append(summary, desc, intervals);
    if (shift.events?.length) {
      const audit=document.createElement("ul"); audit.className="activity-history";
      const names={"gps-on":"GPS ligado","gps-off":"GPS desligado",start:"Início da jornada",pause:"Pausa confirmada","auto-pause":"Pausa de 30 min reconhecida automaticamente","manual-resume":"Retomada manual","auto-resume":"Retomada detectada pelo GPS",finish:"Jornada encerrada"};
      for(const item of [...shift.events].sort((a,b)=>a.at-b.at)){const line=document.createElement("li");line.textContent=`${names[item.kind] ?? "Ação registrada"} · ${date.format(item.at)}`;audit.append(line);}
      record.append(audit);
    }
    row.append(use); list.append(row);
  }
}

function renderActivity() {
  const list = $("activityLog");
  const resumeGroupExpanded = list.querySelector("details[data-auto-resume-group]")?.open ?? false;
  list.replaceChildren();
  const activityShift = latest.active ?? [...(latest.pending ?? []), ...readyLocal, ...cloud].sort((a,b)=>b.start-a.start)[0];
  const events = [...(activityShift?.events ?? latest.events ?? [])].sort((a,b)=>a.at-b.at);
  const labels = { "gps-on":"GPS ligado", "gps-off":"GPS desligado", start:"Início da jornada detectado pelo GPS", pause:"Pausa confirmada", "auto-pause":"Pausa de 30 min reconhecida automaticamente", "manual-resume":"Retomada marcada pelo motorista", "auto-resume":"Retomada detectada pelo GPS", finish:"Jornada encerrada" };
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
    if (item.kind === "pause") pauseStart = item.at;
    else if (pauseStart !== null && (item.kind === "manual-resume" || item.kind === "auto-resume")) {
      eventRest += Math.max(0,item.at-pauseStart); pauseStart = null;
    }
  }
  if (pauseStart !== null) eventRest += Math.max(0,(activityShift?.end ?? Date.now())-pauseStart);
  const rest=Math.max(0,metrics.rest ?? 0,eventRest);
  txt("activityWork",time(Math.max(0,(metrics.moving ?? 0)+(metrics.stopped ?? 0)-rest)));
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
  const segments = active?.segments ?? [];
  let currentPause = 0;
  for (let i = segments.length - 1; i >= 0; i--) {
    const item = segments[i];
    const isStopped = item.type === "stopped" && item.category !== "resume-pending";
    const isGpsGapDuringStop = item.type === "gap" && item.category !== "moving";
    if (!isStopped && !isGpsGapDuringStop) break;
    currentPause += Math.max(0, (item.end ?? Date.now()) - item.start);
  }
  txt("rest", time(currentPause));
  $("restLabel").textContent = "Pausa atual";
  renderActivity();
  txt("gps", latest.running ? "GPS monitorando" : latest.wanted ? "GPS aguardando" : "GPS desligado");
  txt("gpsToggle", latest.wanted ? "Desativar GPS" : "Iniciar jornada");
  $("retryGps").hidden = !latest.wanted || latest.running;
  $("finish").disabled = !active;
  $("break").disabled = !latest.running || current?.type !== "stopped" || current.category === "break";
  $("resume").disabled = !latest.running || current?.type !== "stopped" || current.category !== "break";
  const stopped = current?.type === "stopped";
  const gap = current?.type === "gap";
  const drive = metrics.drive ?? 0;
  const alert = drive >= 330 * 60000 ? "Você atingiu 5h30 de direção registrada. Pare assim que for seguro." :
    drive >= 300 * 60000 ? "Faltam até 30 min para 5h30. Procure um local seguro." :
    drive >= 270 * 60000 ? "Falta até 1h para 5h30. Planeje a parada." : "";
  txt("hint", latest.message || (gap ? "GPS sem confirmação. A lacuna fica no histórico." :
    stopped && current.category === "break" ? "Pausa de 30 min reconhecida. Direção desde a pausa reiniciada automaticamente." :
    alert || (stopped ? "Parada atual. Ao completar 30 min, Direção desde a pausa será reiniciada." :
    active ? "Em movimento" : "O registro começa quando o GPS confirma movimento.")));
  if (!isAndroid && alert && reachedWebAlert !== alert && latest.running) {
    reachedWebAlert = alert;
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      navigator.serviceWorker?.ready.then((worker) => worker.showNotification("Aviso de direção", { body: alert })).catch(() => {});
    }
  }
  if (!alert) reachedWebAlert = "";
  $("notificationNotice").hidden = !isAndroid || latest.alerts !== false;
  const distinct = new Map();
  for (const shift of [...(latest.pending ?? []), ...readyLocal, ...cloud]) distinct.set(shift.id, shift);
  renderHistory([...distinct.values()].sort((a, b) => b.start - a.start));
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
$("finish").onclick = () => {
  if (!latest.active || !confirm("Encerrar a jornada agora? O monitoramento GPS continua ativo.")) return;
  const id = session.user.id;
  device.finish(id);
  setTimeout(() => { if (session?.user.id === id) { render(); void sync(); } }, 400);
};
$("break").onclick = () => device.pause(session.user.id);
$("resume").onclick = () => device.resume(session.user.id);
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
    txt("accessStatus", "Conta e jornadas sincronizadas excluídas.");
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
  const returnAt = Math.ceil(((actual ?? planned) + $("rest").valueAsNumber * 3600000) / 60000) * 60000;
  txt("result", `Saída planejada: ${date.format(planned)}\n${actual === null ? "Retorno estimado" : "Retorno após a saída real"}: ${date.format(returnAt)}\nDescanso entre jornadas aplicado: ${$("rest").valueAsNumber} h`);
}
$("calculator").addEventListener("submit", (event) => { event.preventDefault(); calculateSchedule(); });
$("calculate").addEventListener("click", calculateSchedule);

$("entry").value = localTime(Date.now());
txt("gpsNotice", isAndroid ?
  "O Android mantém o GPS ativo com uma notificação, inclusive com a tela apagada. Confirme a pausa somente quando estiver descansando, com o caminhão parado." :
  "Na web, mantenha a página visível durante o registro. A versão Android usa GPS em segundo plano.");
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
} else {
  try {
    const saved = device.readSession();
    if (saved) show(JSON.parse(saved));
  } catch { device.saveSession(""); }
}
setInterval(render, 1000);
setInterval(sync, 60000);
window.addEventListener("online", sync);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { render(); void sync(); } });
