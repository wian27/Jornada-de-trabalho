import { GPS_GAP, observe, switchSegment, totals, tracker } from "./model.js";

const $ = (id) => document.getElementById(id);
const key = "jornada-na-estrada-v1";
let data = { active: null, history: [] };
let storageError = false;
try {
  const saved = localStorage.getItem(key);
  if (saved) data = JSON.parse(saved);
} catch {
  storageError = true;
}

const workLimits = new Set([480, 600, 720]);
if (!data.settings || typeof data.settings !== "object") data.settings = {};
if (!workLimits.has(Number(data.settings.workLimitMinutes))) data.settings.workLimitMinutes = 480;
data.settings.workLimitMinutes = Number(data.settings.workLimitMinutes);
data.settings.notificationsEnabled = data.settings.notificationsEnabled === true;

let sensor = tracker();
let pendingResume = false;
let watch = null;
let wakeLock = null;
let installPrompt = null;
let signal = "";
let polling = null;
let generation = 0;
const labels = { moving: "Em movimento", stopped: "Parado", gap: "GPS sem confirmação" };
const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

function save() {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    storageError = true;
    $("gpsNote").textContent = "O navegador bloqueou o armazenamento. O histórico pode ser perdido ao fechar o app.";
  }
}

function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((value) => String(value).padStart(2, "0")).join(":");
}

function renderSettings() {
  $("workLimit").value = String(data.settings.workLimitMinutes);
  const button = $("enableNotifications");
  const status = $("notificationStatus");
  if (!("Notification" in window) || !navigator.serviceWorker) {
    button.disabled = true;
    button.textContent = "Avisos não disponíveis neste navegador";
    status.textContent = "Mantenha o app aberto para ver os avisos na tela.";
  } else if (Notification.permission === "granted" && data.settings.notificationsEnabled) {
    button.disabled = true;
    button.textContent = "Avisos do celular ativados";
    status.textContent = "O aparelho pode mostrar os alertas do app.";
  } else if (Notification.permission === "denied") {
    button.disabled = true;
    button.textContent = "Permita avisos nas configurações do navegador";
    status.textContent = "As notificações foram bloqueadas pelo navegador; os avisos ainda aparecem com o app aberto.";
  } else {
    button.disabled = false;
    button.textContent = "Ativar avisos no celular";
    status.textContent = "Ative a permissão para receber notificações do sistema.";
  }
}

function notifyDriver(key, title, message) {
  const shift = data.active;
  if (!shift) return;
  if (!shift.alerts || typeof shift.alerts !== "object") shift.alerts = {};
  if (shift.alerts[key]) return;
  shift.alerts[key] = Date.now();
  save();
  $("reminderText").textContent = `${title} ${message}`;
  $("reminder").hidden = false;
  if (navigator.vibrate) navigator.vibrate([180, 100, 180]);
  if (data.settings.notificationsEnabled && "Notification" in window && Notification.permission === "granted") {
    void navigator.serviceWorker.ready.then((registration) => registration.showNotification(title, {
      body: message,
      icon: "./icon-192.png",
      tag: `jornada-${key}`,
      data: { url: self.location.href }
    })).catch(() => {});
  }
}

function checkAlerts() {
  const shift = data.active;
  const last = shift?.segments.at(-1);
  if (!shift || !last) return;
  const now = Date.now();
  const countedUntil = last.type === "gap" ? now : (shift.lastFix ?? now);

  if (last.type === "moving") {
    const continuousDriving = Math.max(0, countedUntil - last.start);
    if (continuousDriving >= 5 * 60 * 60_000) {
      notifyDriver(`direcao-${last.start}-aviso`, "Pausa de direção", "faltam 30 minutos para completar 5h30 seguidas em movimento. Planeje uma parada segura.");
    }
    if (continuousDriving >= 5.5 * 60 * 60_000) {
      notifyDriver(`direcao-${last.start}-limite`, "Limite de direção contínua", "você completou 5h30 em movimento. Pare em local seguro para descansar.");
    }
  }

  const counts = totals(shift, countedUntil);
  // Paradas sem classificação entram provisoriamente como trabalho para evitar
  // atrasar um lembrete; o motorista pode marcá-las como intervalo no histórico.
  const work = counts.work + counts.pending;
  const limit = data.settings.workLimitMinutes * 60_000;
  const normal = 8 * 60 * 60_000;
  const extended = 10 * 60 * 60_000;

  if (work >= normal && limit > normal) {
    notifyDriver("jornada-8h", "Jornada de trabalho", "você completou 8 horas de trabalho computado. Confira as regras aplicáveis antes de continuar nas horas extras.");
  }
  if (limit >= extended && work >= extended && limit > extended) {
    notifyDriver("jornada-10h", "Horas extras", "você completou 10 horas de trabalho computado. Continue somente se sua jornada e o acordo aplicável permitirem.");
  }
  if (work >= Math.max(0, limit - 30 * 60_000) && work < limit) {
    notifyDriver(`jornada-${limit}-aviso`, "Fim da jornada se aproximando", "faltam cerca de 30 minutos para o limite diário que você configurou.");
  }
  if (work >= limit) {
    notifyDriver(`jornada-${limit}-limite`, "Limite diário atingido", `você atingiu ${data.settings.workLimitMinutes / 60} horas computadas. Encerre a jornada conforme as regras aplicáveis.`);
  }
}

function write(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value;
}

function renderStatus() {
  const active = data.active;
  const last = active?.segments.at(-1);
  const latest = active ?? data.history[0];
  const now = Date.now();
  const countedUntil = active ? (last.type === "gap" ? now : active.lastFix) : now;
  const counts = totals(latest, countedUntil);
  write("moving", duration(counts.moving));
  write("stopped", duration(counts.stopped));
  write("work", duration(counts.work));
  const badge = watch === null ? "GPS desligado" :
    (sensor.previous && now - sensor.previous.time <= GPS_GAP ? "GPS ativo" : "Aguardando GPS");
  write("badge", badge);
  $("badge").classList.toggle("on", badge === "GPS ativo");
  write("status", signal || (watch === null ?
    (active ? "Jornada em aberto. Reative o GPS para continuar." : "Ative o GPS antes de sair. A jornada começa quando o celular detecta movimento.") :
    (active ? labels[last.type] : data.waitForStop ? "GPS ativo. Aguardando uma parada antes de iniciar outra jornada." : "Monitorando o GPS. Aguardando movimento para iniciar a jornada.")));
  const extras = [];
  if (counts.pending) extras.push(`Paradas a classificar ${duration(counts.pending)}`);
  if (counts.gap) extras.push(`Sem confirmação ${duration(counts.gap)}`);
  const main = active ? `Início às ${clock.format(active.start)}` :
    (latest ? `Última jornada encerrada em ${dateTime.format(latest.end)}` : "Aguardando início da jornada");
  write("details", [main, ...extras].join(" · "));
  write("enable", data.gpsWanted ? "Desativar GPS" : "Ativar GPS");
  $("retry").hidden = !data.gpsWanted || watch !== null;
  $("end").disabled = !active;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderHistory() {
  const container = $("history");
  const old = new Map([...container.querySelectorAll("details")].map((node) => [node.dataset.start, node.open]));
  container.replaceChildren();
  const shifts = data.active ? [data.active, ...data.history] : data.history;
  if (!shifts.length) container.append(element("p", "As jornadas registradas aparecerão aqui.", "empty"));
  for (const shift of shifts) {
    const record = element("details", "", "record");
    record.dataset.start = shift.start;
    record.open = old.get(String(shift.start)) ?? shift === shifts[0];
    const summary = shift.end ? dateTime.format(shift.start) : `Em andamento · ${dateTime.format(shift.start)}`;
    const last = shift.segments.at(-1);
    const counts = totals(shift, shift.end ?? (last.type === "gap" ? Date.now() : shift.lastFix));
    const summaryTotals = element("p");
    if (shift.end) {
      summaryTotals.textContent = `Direção ${duration(counts.moving)} · Parado ${duration(counts.stopped)} · Trabalho ${duration(counts.work)}`;
    }
    record.append(element("summary", summary));
    if (shift.end) {
      record.append(summaryTotals, element("p", `Saída registrada em ${dateTime.format(shift.end)}`));
      const use = element("button", "Calcular descanso desta jornada", "dark");
      use.addEventListener("click", () => {
        $("entry").value = localInput(shift.start);
        $("actual").value = localInput(Math.ceil(shift.end / 1000) * 1000, true);
        $("calculator").requestSubmit();
        $("result").scrollIntoView({ block: "nearest" });
      });
      record.append(use);
    }
    const segments = element("ul");
    shift.segments.forEach((item) => {
      const row = element("li");
      const endText = item.end === null ? "em andamento" : `${dateTime.format(item.end)} · ${duration(item.end - item.start)}`;
      row.append(element("strong", labels[item.type]), element("span", `${dateTime.format(item.start)} → ${endText}`, "time"));
      if (item.type === "stopped") {
        const classification = element("select");
        classification.setAttribute("aria-label", `Classificação da parada às ${clock.format(item.start)}`);
        for (const [value, name] of [["", "A classificar"], ["work", "Trabalho"], ["break", "Intervalo"]]) {
          const option = element("option", name);
          option.value = value;
          classification.append(option);
        }
        classification.value = item.category || "";
        classification.addEventListener("change", () => {
          item.category = classification.value;
          save();
          renderStatus();
          if (shift.end) {
            const updated = totals(shift, shift.end);
            summaryTotals.textContent = `Direção ${duration(updated.moving)} · Parado ${duration(updated.stopped)} · Trabalho ${duration(updated.work)}`;
          }
        });
        row.append(classification);
      }
      segments.append(row);
    });
    record.append(segments);
    container.append(record);
  }
}

function declareGap() {
  if (!data.active || data.active.segments.at(-1).type === "gap") return;
  switchSegment(data.active, "gap", data.active.lastFix);
  save();
  renderHistory();
}

function checkSignal(now) {
  if (!sensor.previous || now - sensor.previous.time <= GPS_GAP) return;
  declareGap();
  sensor = tracker();
  signal = "Sem localização recente. Aguardando o GPS para retomar o registro.";
}

function position(update) {
  if (watch === null) return;
  const now = Date.now();
  const time = Math.min(update.timestamp, now);
  checkSignal(now);
  if (!Number.isFinite(time) || now - time > GPS_GAP ||
      !Number.isFinite(update.coords.accuracy) || update.coords.accuracy > 35) {
    if (!sensor.previous) signal = "Aguardando uma localização mais precisa.";
    renderStatus();
    return;
  }
  if (sensor.previous && time <= sensor.previous.time) return;
  const transition = observe(sensor, {
    time,
    accuracy: update.coords.accuracy,
    latitude: update.coords.latitude,
    longitude: update.coords.longitude,
    speed: update.coords.speed
  });
  signal = "";
  if (transition?.state === "stopped" && data.waitForStop) {
    data.waitForStop = false;
    save();
  }
  if (!data.active && !data.waitForStop && transition?.state === "moving") {
    data.active = { start: transition.time, end: null, lastFix: time, segments: [] };
  }
  if (data.active) {
    data.active.lastFix = time;
    if (transition) {
      switchSegment(data.active, transition.state, transition.time);
      renderHistory();
    }
    save();
  }
  renderStatus();
}

async function keepScreenOn() {
  if (!navigator.wakeLock || document.hidden || watch === null || wakeLock) return;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (watch === null || document.hidden || wakeLock) {
      await lock.release();
      return;
    }
    wakeLock = lock;
    lock.addEventListener("release", () => {
      if (wakeLock === lock) wakeLock = null;
    });
  } catch {
    // The browser may decline the screen lock.
  }
}

function disableGPS() {
  generation++;
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
  clearInterval(polling);
  sensor = tracker();
  signal = "";
  if (wakeLock) void wakeLock.release();
  declareGap();
  renderStatus();
}

function startGPS() {
  if (watch !== null || !data.gpsWanted || document.hidden) return;
  if (!navigator.geolocation || !window.isSecureContext) {
    signal = "Abra o app por HTTPS em um navegador com acesso à localização.";
    renderStatus();
    return;
  }
  if (storageError) save();
  const run = ++generation;
  const options = { enableHighAccuracy: true, maximumAge: 0, timeout: 12_000 };
  const receive = (update) => { if (run === generation) position(update); };
  const fail = (error) => {
    if (run !== generation) return;
    if (error.code === 1) {
      disableGPS();
      signal = "A localização está bloqueada. Permita o GPS nas configurações do navegador e tente novamente.";
    } else if (!sensor.previous) {
      signal = "Localização indisponível. Verifique se o GPS do celular está ligado.";
    }
    renderStatus();
  };
  signal = "Solicitando acesso à localização.";
  watch = navigator.geolocation.watchPosition(receive, fail, options);
  let requesting = false;
  polling = setInterval(() => {
    if (document.hidden || requesting || Date.now() - (sensor.previous?.time ?? 0) < 7_000) return;
    requesting = true;
    navigator.geolocation.getCurrentPosition(
      (update) => { requesting = false; receive(update); },
      (error) => { requesting = false; fail(error); },
      options
    );
  }, 8_000);
  void keepScreenOn();
  renderStatus();
}

function localInput(value, seconds = false) {
  const date = new Date(value);
  return new Date(value - date.getTimezoneOffset() * 60_000).toISOString().slice(0, seconds ? 19 : 16);
}

function setGPS(wanted) {
  data.gpsWanted = wanted;
  save();
  if (wanted) startGPS();
  else disableGPS();
}

function renderProfile(editing = false) {
  $("profileForm").hidden = Boolean(data.profileName) && !editing;
  $("profileSaved").hidden = !data.profileName || editing;
  $("profileName").value = data.profileName ?? "";
  write("profileLabel", data.profileName ? `Olá, ${data.profileName}` : "");
}

$("profileForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $("profileName");
  const name = input.value.trim();
  if (!name) {
    input.setCustomValidity("Digite um nome ou apelido.");
    input.reportValidity();
    return;
  }
  data.profileName = name;
  if (typeof data.gpsWanted !== "boolean") setGPS(true);
  else save();
  renderProfile();
});
$("profileName").addEventListener("input", () => $("profileName").setCustomValidity(""));
$("editProfile").addEventListener("click", () => {
  renderProfile(true);
  $("profileName").focus();
});

$("workLimit").addEventListener("change", () => {
  data.settings.workLimitMinutes = Number($("workLimit").value);
  save();
  checkAlerts();
});
$("enableNotifications").addEventListener("click", async () => {
  if (!("Notification" in window)) return;
  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  data.settings.notificationsEnabled = permission === "granted";
  save();
  renderSettings();
  if (permission === "granted") {
    $("reminderText").textContent = "Avisos do celular ativados. O app alertará durante o monitoramento.";
    $("reminder").hidden = false;
  }
});
$("dismissReminder").addEventListener("click", () => { $("reminder").hidden = true; });

$("enable").addEventListener("click", () => setGPS(!data.gpsWanted));
$("retry").addEventListener("click", startGPS);
$("end").addEventListener("click", () => {
  const shift = data.active;
  if (!shift) return;
  const now = Date.now();
  checkSignal(now);
  const last = shift.segments.at(-1);
  if (last.type !== "gap" && now > shift.lastFix) declareGap();
  shift.segments.at(-1).end = now;
  shift.end = now;
  data.history.unshift(shift);
  data.active = null;
  data.waitForStop = sensor.state !== "stopped" && last.type === "moving";
  sensor = tracker();
  renderStatus();
  save();
  renderHistory();
  $("entry").value = localInput(shift.start);
  $("actual").value = localInput(Math.ceil(shift.end / 1000) * 1000, true);
  $("calculator").requestSubmit();
});

$("calculator").addEventListener("submit", (event) => {
  event.preventDefault();
  const entry = new Date($("entry").value).getTime();
  const planned = entry + ($("target").valueAsNumber + $("breaks").valueAsNumber) * 60_000;
  const actual = $("actual").value ? new Date($("actual").value).getTime() : null;
  const result = $("result");
  result.hidden = false;
  result.replaceChildren();
  if (actual !== null && actual < entry) {
    result.append(element("p", "Informe uma saída real igual ou posterior à entrada."));
    return;
  }
  const rest = $("rest").valueAsNumber;
  const earliest = (actual ?? planned) + rest * 3_600_000;
  result.append(
    element("p", `Saída prevista · ${dateTime.format(planned)}`),
    element("strong", `${actual === null ? "Retorno estimado" : "Retorno pelo descanso informado"} · ${dateTime.format(Math.ceil(earliest / 60_000) * 60_000)}`),
    element("p", `Descanso de ${rest.toLocaleString("pt-BR")} h a partir da saída ${actual === null ? "prevista" : "real"}.`)
  );
});

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener("appinstalled", () => { $("install").hidden = true; });
if (matchMedia("(display-mode: standalone)").matches) $("install").hidden = true;
$("install").addEventListener("click", async () => {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    await prompt.prompt();
    return;
  }
  window.alert("No Chrome do Android, abra o menu ⋮, toque em “Instalar app” ou “Adicionar à tela inicial” e confirme.");
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) save();
  else {
    checkSignal(Date.now());
    if (pendingResume) {
      pendingResume = false;
      startGPS();
    }
    void keepScreenOn();
    renderStatus();
  }
});
window.addEventListener("pagehide", () => {
  disableGPS();
  save();
});
window.addEventListener("pageshow", () => {
  if (document.hidden) pendingResume = Boolean(data.gpsWanted);
  else startGPS();
});
setInterval(() => {
  checkSignal(Date.now());
  renderStatus();
  checkAlerts();
}, 1000);
if ("serviceWorker" in navigator) void navigator.serviceWorker.register("./sw.js").catch(() => {});
$("entry").value = localInput(Date.now());
if (data.active) declareGap();
if (storageError) save();
renderProfile();
renderSettings();
renderHistory();
renderStatus();

const listing = "https://play.google.com/store/apps/details?id=br.com.wsdevtech.jornada";
void fetch("./play-store.json", { cache: "no-store" }).then((result) => result.json()).then((config) => {
  if (config.url !== listing) return;
  $("playStore").href = listing;
  $("playStore").hidden = false;
  $("playPending").hidden = true;
}).catch(() => {});
