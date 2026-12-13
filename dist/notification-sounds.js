(() => {
  "use strict";
  const DB = "ws-notification-sounds-v1";
  const SETTINGS = "ws.notificationSounds.v1";
  const TONES = ["padrao", "curto", "duplo", "suave"];
  const toneNames = { padrao: "Toque WS", curto: "Bipe curto", duplo: "Dois bipes", suave: "Toque suave" };
  const categories = new Map();
  let dbPromise;
  let context;
  function db() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("audio", { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }
  async function sounds() {
    const d = await db();
    return new Promise((resolve, reject) => {
      const r = d.transaction("audio").objectStore("audio").getAll();
      r.onsuccess = () => resolve(r.result || []);
      r.onerror = () => reject(r.error);
    });
  }
  async function saveSound(item) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const r = d.transaction("audio", "readwrite").objectStore("audio").put(item);
      r.onsuccess = resolve;
      r.onerror = () => reject(r.error);
    });
  }
  function prefs() {
    try { return JSON.parse(localStorage.getItem(SETTINGS) || "{}"); } catch { return {}; }
  }
  function setPrefs(value) { localStorage.setItem(SETTINGS, JSON.stringify(value)); }
  async function syncNative(category, value) {
    const bridge = window.AndroidNavigation || window.AndroidJornadaNative;
    if (!bridge || typeof bridge.setNotificationSound !== "function") return;
    if (value.startsWith("custom:")) {
      const item = (await sounds().catch(() => [])).find(x => x.id === value.slice(7));
      if (!item) return;
      const bytes = new Uint8Array(await item.blob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      bridge.setNotificationSound(category, "custom", btoa(binary), item.blob.type || "audio/mpeg");
    } else {
      bridge.setNotificationSound(category, value, "", "");
    }
  }
  function selected(category) { return prefs()[category] || "padrao"; }
  function builtin(id) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    context ||= new AC();
    if (context.state === "suspended") void context.resume();
    const tones = id === "duplo" ? [660, 880] : id === "suave" ? [523] : id === "curto" ? [880] : [740];
    const start = context.currentTime + 0.02;
    tones.forEach((frequency, index) => {
      const osc = context.createOscillator();
      const gain = context.createGain();
      const at = start + index * 0.16;
      osc.type = id === "suave" ? "sine" : "triangle";
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.16, at + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.13);
      osc.connect(gain).connect(context.destination);
      osc.start(at);
      osc.stop(at + 0.14);
    });
    return true;
  }
  async function play(category = "geral") {
    const value = selected(category);
    if (value.startsWith("custom:")) {
      const item = (await sounds().catch(() => [])).find(x => x.id === value.slice(7));
      if (item) {
        const url = URL.createObjectURL(item.blob);
        const player = new Audio(url);
        player.volume = 0.85;
        player.onended = player.onerror = () => URL.revokeObjectURL(url);
        try { await player.play(); return true; } catch { URL.revokeObjectURL(url); }
      }
    }
    return builtin(value);
  }
  function categoryFor(title, options = {}) {
    const text = [title, options.body, options.tag].join(" ").toLowerCase();
    for (const [key, label] of categories) {
      if (key !== "geral" && (text.includes(key) || text.includes(label.toLowerCase()))) return key;
    }
    if (/radar|lombada|quebra-mola/.test(text) && categories.has("radar")) return "radar";
    if (/pol[ií]cia|prf|pmrv/.test(text) && categories.has("policia")) return "policia";
    if (/jornada|dire[cç][aã]o|pausa/.test(text) && categories.has("jornada")) return "jornada";
    if (/finance|lan[cç]amento|conta|pagamento/.test(text) && categories.has("financeiro")) return "financeiro";
    if (/miss[aã]o|lembrete/.test(text) && categories.has("lembrete")) return "lembrete";
    return categories.has("geral") ? "geral" : categories.keys().next().value;
  }
  function interceptNotifications() {
    if ("Notification" in window && !window.Notification.__wsSoundHooked) {
      const Native = window.Notification;
      const Wrapped = new Proxy(Native, {
        construct(target, args, newTarget) {
          const options = args[1] || {};
          if (document.visibilityState === "visible" && !options.silent) {
            const category = categoryFor(args[0], options);
            if (category) void play(category);
            args[1] = { ...options, silent: true };
          }
          return Reflect.construct(target, args, newTarget);
        }
      });
      Object.defineProperty(Wrapped, "__wsSoundHooked", { value: true });
      window.Notification = Wrapped;
    }
    if ("ServiceWorkerRegistration" in window) {
      const prototype = ServiceWorkerRegistration.prototype;
      if (!prototype.__wsSoundHooked && typeof prototype.showNotification === "function") {
        const original = prototype.showNotification;
        prototype.showNotification = function(title, options = {}) {
          if (document.visibilityState === "visible" && !options.silent) {
            const category = categoryFor(title, options);
            if (category) void play(category);
            options = { ...options, silent: true };
          }
          return original.call(this, title, options);
        };
        Object.defineProperty(prototype, "__wsSoundHooked", { value: true });
      }
    }
  }
  const html = value => String(value).replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char]);
  async function mount(root) {
    const defs = (root.dataset.categories || "geral:Outros avisos").split(",").map(pair => {
      const parts = pair.split(":");
      return [parts[0].trim(), (parts[1] || parts[0]).trim()];
    }).filter(row => row[0]);
    defs.forEach(row => categories.set(row[0], row[1]));
    root.innerHTML = `<div class="ws-sound-card"><h3>🔔 Galeria de toques</h3>
      <p>Escolha e teste o som de cada aviso. Os arquivos importados ficam salvos somente neste aparelho.</p>
      <div class="ws-sound-rows"></div>
      <label class="ws-sound-upload">Importar áudio <input type="file" accept="audio/*"></label>
      <small class="ws-sound-note">Áudio de até 2 MB e 10 segundos. Formatos aceitos dependem do aparelho.</small>
      <div class="ws-sound-status" role="status" aria-live="polite"></div></div>`;
    const style = document.createElement("style");
    style.textContent = ".ws-sound-card{border:1px solid #d5e0da;border-radius:14px;padding:14px;margin:14px 0;background:#f9fcfa;color:inherit}.ws-sound-card h3{margin:0 0 6px}.ws-sound-card p,.ws-sound-note{font-size:13px;opacity:.78}.ws-sound-rows{display:grid;gap:9px;margin:12px 0}.ws-sound-row{display:grid;grid-template-columns:minmax(95px,1fr) minmax(130px,1.2fr) auto;align-items:center;gap:8px}.ws-sound-row select,.ws-sound-row button,.ws-sound-upload{font:inherit;padding:9px;border:1px solid #aabbb0;border-radius:9px;background:#fff;color:#183126}.ws-sound-upload{display:inline-flex;gap:9px;align-items:center;cursor:pointer}.ws-sound-upload input{max-width:180px}.ws-sound-status{font-size:13px;margin-top:8px;min-height:1.2em}@media(max-width:480px){.ws-sound-row{grid-template-columns:1fr auto}.ws-sound-row label{grid-column:1/-1}}";
    document.head.append(style);
    const status = root.querySelector(".ws-sound-status");
    async function render() {
      const custom = await sounds().catch(() => []);
      const list = root.querySelector(".ws-sound-rows");
      list.innerHTML = defs.map(([key, label]) => {
        const options = TONES.map(id => `<option value="${id}">${toneNames[id]}</option>`).join("") +
          custom.map(item => `<option value="custom:${item.id}">${html(item.name)}</option>`).join("");
        return `<div class="ws-sound-row"><label for="ws-sound-${html(key)}">${html(label)}</label><select id="ws-sound-${html(key)}" data-category="${html(key)}">${options}</select><button type="button" data-preview="${html(key)}">▶ Ouvir</button></div>`;
      }).join("");
      const current = prefs();
      list.querySelectorAll("select[data-category]").forEach(select => {
        select.value = current[select.dataset.category] || "padrao";
        select.onchange = () => { setPrefs({ ...prefs(), [select.dataset.category]: select.value }); void syncNative(select.dataset.category, select.value); status.textContent = "Toque salvo neste aparelho."; };
      });
      list.querySelectorAll("[data-preview]").forEach(button => button.onclick = async () => {
        status.textContent = await play(button.dataset.preview) ? "Prévia do toque." : "Não foi possível reproduzir este áudio.";
      });
    }
    root.querySelector('input[type="file"]').onchange = async event => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      if (!file.type.startsWith("audio/") || file.size > 2 * 1024 * 1024) {
        status.textContent = "Escolha um áudio de até 2 MB.";
        event.target.value = "";
        return;
      }
      const url = URL.createObjectURL(file);
      const audio = new Audio(url);
      const length = await new Promise(resolve => {
        audio.onloadedmetadata = () => resolve(audio.duration);
        audio.onerror = () => resolve(Infinity);
      });
      URL.revokeObjectURL(url);
      if (!Number.isFinite(length) || length <= 0 || length > 10) {
        status.textContent = "O áudio precisa ter até 10 segundos e ser reproduzível neste aparelho.";
        event.target.value = "";
        return;
      }
      const id = crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2);
      await saveSound({ id, name: file.name.slice(0, 60), blob: file });
      await render();
      status.textContent = "Áudio importado. Selecione-o no tipo de aviso desejado.";
      event.target.value = "";
    };
    await render();
  }
  function scan() {
    document.querySelectorAll("[data-ws-sound-gallery]").forEach(root => {
      if (!root.dataset.mounted) { root.dataset.mounted = "1"; void mount(root); }
    });
    interceptNotifications();
  }
  window.WSNotificationSounds = { play, settings: prefs };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", scan, { once: true }); else scan();
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
})();