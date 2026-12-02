import { client, getConfig } from "./account-api.js";

const $ = (id) => document.getElementById(id);
const device = window.AndroidJornada;
const isAndroid = typeof device.notificationSettings === "function";
const GUEST = "00000000-0000-0000-0000-000000000000";
const config = await getConfig().catch(() => null);
const api = config ? client(config) : null;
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
    refreshInFlight = api("/auth/v1/token?grant_type=refresh_token", {
      method: "POST", body: { refresh_token: current.refresh_token }
    }).then((reply) => {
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
      await api("/rest/v1/jornada_registros?on_conflict=id", {
        method: "POST", token: access, prefer: "resolution=ignore-duplicates,return=minimal",
        body: { id: shift.id, user_id: user, started_at: new Date(shift.start).toISOString(),
          ended_at: new Date(shift.end).toISOString(), segments: shift.segments, metrics: shift.metrics }
      });
      if (session?.user.id !== user) return;
      readyLocal = [shift, ...readyLocal.filter((row) => row.id !== shift.id)];
      device.synced(user, shift.id);
    }
    const rows = [];
    for (let from = 0; ; from += 250) {
      const page = await api(`/rest/v1/jornada_registros?select=id,started_at,ended_at,segments,metrics&order=started_at.desc,id.desc&limit=250&offset=${from}`, { token: access });
      if (session?.user.id !== user) return;
      rows.push(...page);
      if (page.length < 250) break;
    }
    cloud = rows.map((row) => ({ ...row, start: Date.parse(row.started_at), end: Date.parse(row.ended_at) }));
    const fetched = new Set(cloud.map((row) => row.id));
    readyLocal = readyLocal.filter((row) => !fetched.has(row.id));
    txt("syncStatus", "Histórico sincronizado.");
  } catch (error) {
    if (session?.user.id !== user) return;
    if (["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "user_not_found"].includes(error.code)) {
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
    row.append(summary, desc, intervals, use);
    list.append(row);
  }
}

function render() {
  if (!session) return;
  latest = snapshot();
  const metrics = latest.metrics ?? {};
  const active = latest.active;
  const current = active?.segments?.at(-1);
  txt("cycle", time(metrics.drive));
  txt("moving", time(metrics.moving));
  txt("stopped", time(metrics.stopped));
  txt("gps", latest.running ? "GPS monitorando" : latest.wanted ? "GPS aguardando" : "GPS desligado");
  txt("gpsToggle", latest.wanted ? "Desativar GPS" : "Ativar GPS");
  $("retryGps").hidden = !latest.wanted || latest.running;
  $("finish").disabled = !active;
  $("break").disabled = !latest.running || current?.type !== "stopped" || current.category === "break";
  const stopped = current?.type === "stopped";
  const gap = current?.type === "gap";
  const drive = metrics.drive ?? 0;
  const alert = drive >= 330 * 60000 ? "Você atingiu 5h30 de direção registrada. Pare assim que for seguro." :
    drive >= 300 * 60000 ? "Faltam até 30 min para 5h30. Procure um local seguro." :
    drive >= 270 * 60000 ? "Falta até 1h para 5h30. Planeje a parada." : "";
  txt("hint", latest.message || (gap ? "GPS sem confirmação. A lacuna fica no histórico." :
    stopped && current.category === "break" ? "Pausa registrada. O contador reinicia após 30 min com a parada confirmada." :
    alert || (stopped ? "Parado. Confirme a pausa se você iniciou um descanso." :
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
    const redirect = encodeURIComponent(config.accountUrl);
    const reply = await api(signup ? "/auth/v1/signup?redirect_to=" + redirect :
      "/auth/v1/token?grant_type=password", { method: "POST", body: { email, password } });
    if (!reply?.access_token) {
      txt("accessStatus", "Confira seu e-mail. Depois de confirmar o cadastro, volte para entrar.");
      return;
    }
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
    await api("/auth/v1/recover?redirect_to=" + encodeURIComponent(config.accountUrl),
      { method: "POST", body: { email: email.value.trim() } });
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
$("notificationSettings").onclick = () => device.notificationSettings?.();
$("syncButton").onclick = sync;
$("logout").onclick = async () => {
  if (accountBusy) return;
  if (!confirm("Sair da conta e interromper o registro neste aparelho?")) return;
  accountBusy = true;
  try {
    if (!session.guest && navigator.onLine) {
      const access = await token();
      await api("/auth/v1/logout?scope=local", { method: "POST", token: access }).catch(() => {});
    }
  } catch { /* Local sign-out is available offline. */ }
  finally {
    clearAccount();
    accountBusy = false;
  }
};
$("deleteOpen").onclick = () => { $("deleteForm").hidden = false; $("deletePassword").focus(); };
$("cancelDelete").onclick = () => { $("deletePassword").value = ""; $("deleteForm").hidden = true; };
$("deleteForm").onsubmit = async (event) => {
  event.preventDefault();
  if (accountBusy) return;
  accountBusy = true;
  txt("accountStatus", "Excluindo conta…");
  try {
    const reply = await api("/auth/v1/token?grant_type=password", {
      method: "POST", body: { email: session.user.email, password: $("deletePassword").value }
    });
    await api("/rest/v1/rpc/jornada_excluir_conta", { method: "POST", body: {}, token: reply.access_token });
    clearAccount(true);
    txt("accessStatus", "Conta e jornadas sincronizadas excluídas.");
  } catch (error) { txt("accountStatus", error.message || "Não foi possível excluir a conta."); }
  finally { $("deletePassword").value = ""; accountBusy = false; }
};
$("calculator").onsubmit = (event) => {
  event.preventDefault();
  const start = new Date($("entry").value).getTime();
  const planned = start + ($("target").valueAsNumber + $("pauses").valueAsNumber) * 60000;
  const actual = $("actual").value ? new Date($("actual").value).getTime() : null;
  $("result").hidden = false;
  if (!Number.isFinite(start) || (actual !== null && (!Number.isFinite(actual) || actual < start))) {
    txt("result", "Informe uma saída real igual ou posterior à entrada.");
    return;
  }
  const returnAt = Math.ceil(((actual ?? planned) + $("rest").valueAsNumber * 3600000) / 60000) * 60000;
  txt("result", `Saída prevista · ${date.format(planned)}\n${actual === null ? "Retorno estimado" : "Retorno pelo descanso informado"} · ${date.format(returnAt)}`);
};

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
  txt("accessDescription", "O Supabase ainda não está configurado nesta versão. Você pode testar o GPS e os horários no próprio aparelho.");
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
