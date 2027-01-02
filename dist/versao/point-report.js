// Reporting is deliberately separate from the live GPS/point state machine.
// All durations are integer milliseconds; calendar boundaries use the device time zone.
export const POINT_LABELS = Object.freeze({
  start: "Entrada detectada pelo GPS", "manual-start": "Início informado (versão anterior)",
  pause: "Pausa confirmada", "manual-pause": "Início de intervalo manual",
  "stop-work": "Parada classificada como trabalho", "auto-pause": "Pausa reconhecida automaticamente",
  "manual-resume": "Retorno manual", "manual-resume-point": "Retorno ao trabalho manual",
  "auto-resume": "Retomada detectada pelo GPS", finish: "Jornada encerrada",
  "legacy-start": "Início registrado no histórico", "legacy-end": "Fim registrado no histórico"
});
export const INTERVAL_LABELS = Object.freeze({
  drive: "Direção registrada", work: "Trabalho parado / informado",
  pause: "Intervalo / pausa", unknown: "Sem confirmação / classificação",
  conflict: "Registros sobrepostos - revisar", between: "Entre jornadas registradas"
});
export const TOTAL_FIELDS = Object.freeze([
  ["journey", "Jornada"], ["work", "Trabalho total"], ["drive", "Direção"],
  ["pause", "Intervalos"], ["unknown", "Sem confirmação"], ["conflict", "Conflitos"],
  ["between", "Entre jornadas"]
]);
export const REPORT_NOTE = "Controle pessoal. Direção está incluída no trabalho total. Paradas registradas sem pausa entram como trabalho; lacunas não classificadas e conflitos ficam separados. O tempo entre jornadas é apenas o intervalo entre registros, não comprova descanso. Consulte a empresa para o controle oficial.";

export function dayKey(at) {
  const d = new Date(at);
  return [String(d.getFullYear()).padStart(4, "0"), String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0")].join("-");
}

export function reportRange(period, selected) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(selected);
  if (!match || !["day", "month"].includes(period)) throw new Error("Selecione uma data válida.");
  const [, y, m, d] = match.map(Number);
  if (y < 1900 || y > 9998) throw new Error("Selecione uma data válida.");
  const selectedDate = new Date(y, m - 1, d);
  if (dayKey(selectedDate.getTime()) !== selected) throw new Error("Selecione uma data válida.");
  const start = period === "month" ? new Date(y, m - 1, 1) : selectedDate;
  const end = period === "month" ? new Date(y, m, 1) : new Date(y, m - 1, d + 1);
  return { start: start.getTime(), end: end.getTime(),
    label: period === "month" ? String(m).padStart(2, "0") + "/" + y : displayDay(selected),
    fileKey: period === "month" ? selected.slice(0, 7) : selected };
}

export function displayDay(key) { return key.split("-").reverse().join("/"); }
export function duration(value) {
  const sec = Math.floor(Math.max(0, value || 0) / 1000);
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}
export function markTime(at) {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, "0")).join(":");
}
export function intervalEnd(day, at) { return at === day.end ? "24:00:00" : markTime(at); }

function category(segment) {
  if (segment.type === "moving") return "drive";
  if (!["stopped", "gap"].includes(segment.type)) return "unknown";
  if (segment.category === "break") return "pause";
  if (segment.type === "stopped" || ["work", "resume-pending"].includes(segment.category)) return "work";
  return "unknown";
}

function validShifts(shifts, now) {
  const seen = new Set();
  const result = [];
  for (const shift of shifts ?? []) {
    if (!Number.isFinite(shift?.start)) continue;
    const active = shift.end == null;
    const end = active ? now : shift.end;
    if (!Number.isFinite(end) || end < shift.start) continue;
    const id = typeof shift.id === "string" && shift.id ? shift.id : null;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    result.push({ shift, start: shift.start, end, active, id: id ?? "legacy-" + result.length });
  }
  return result.sort((a, b) => a.start - b.start || a.end - b.end);
}

const emptyTotals = () => Object.fromEntries(TOTAL_FIELDS.map(([key]) => [key, 0]));
function addDuration(totals, kind, length) {
  if (kind !== "between") totals.journey += length;
  if (kind === "drive" || kind === "work") totals.work += length;
  if (kind !== "work") totals[kind] += length;
}

function appendInterval(day, kind, start, end) {
  if (end <= start) return;
  const last = day.intervals.at(-1);
  if (last?.kind === kind && last.end === start) last.end = end;
  else day.intervals.push({ kind, start, end });
  addDuration(day.totals, kind, end - start);
}

export function buildPointReport(shifts, { period = "day", selected = dayKey(Date.now()),
    now = Date.now(), lastGpsAt = null, owner = "Registro local" } = {}) {
  const range = reportRange(period, selected);
  const rows = [];
  const byKey = new Map();
  for (let at = range.start; at < range.end;) {
    const current = new Date(at);
    const next = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
    const day = { key: dayKey(at), start: at, end: next.getTime(), totals: emptyTotals(),
      intervals: [], marks: [], active: false };
    rows.push(day); byKey.set(day.key, day); at = day.end;
  }
  const records = validShifts(shifts, now);
  const events = [];
  const edge = (start, end, object, set) => {
    start = Math.max(range.start, start); end = Math.min(range.end, end);
    if (end <= start) return;
    events.push({ at: start, object, set, add: true }, { at: end, object, set, add: false });
  };
  let previousEnd = null;
  for (const record of records) {
    const { shift, start, end, active } = record;
    if (previousEnd !== null && start > previousEnd) {
      edge(previousEnd, start, { kind: "between" }, "between");
    }
    previousEnd = Math.max(previousEnd ?? end, end);
    edge(start, end, record, "shifts");
    for (const segment of Array.isArray(shift.segments) ? shift.segments : []) {
      if (!Number.isFinite(segment?.start)) continue;
      let segmentEnd = segment.end == null ? end : segment.end;
      if (!Number.isFinite(segmentEnd)) continue;
      const kind = category(segment);
      // Active GPS-derived open periods may not be extended past the last GPS fix.
      // Explicit manual work/interval may continue without GPS, but not direction.
      if (active && segment.end == null && (segment.type === "moving" ||
        (segment.type === "stopped" && !segment.manual && !["work", "resume-pending"].includes(segment.category)))) {
        segmentEnd = Math.min(segmentEnd, Number.isFinite(lastGpsAt) ? lastGpsAt : segment.start);
      }
      edge(Math.max(start, segment.start), Math.min(end, segmentEnd), { kind, record }, "segments");
    }
    if (active) for (const day of rows) {
      if (start < day.end && end >= day.start) day.active = true;
    }
    const marks = (Array.isArray(shift.events) ? shift.events : []).filter(item =>
      Object.hasOwn(POINT_LABELS, item?.kind) && Number.isFinite(item.at) &&
      item.at >= start && item.at <= end);
    if (!marks.some(x => ["start", "manual-start", "legacy-start"].includes(x.kind))) {
      marks.push({ kind: "legacy-start", at: start });
    }
    if (!active && !marks.some(x => ["finish", "legacy-end"].includes(x.kind))) {
      marks.push({ kind: "legacy-end", at: end });
    }
    for (const mark of marks) {
      if (mark.at < range.start || mark.at >= range.end) continue;
      const day = byKey.get(dayKey(mark.at));
      if (day) day.marks.push({ kind: mark.kind, at: mark.at, shiftId: record.id });
    }
  }
  const activeSets = { shifts: new Set(), segments: new Set(), between: new Set() };
  // Sweep sorted edges and day boundaries to avoid duplicated time in overlapping records.
  for (const day of rows) events.push({ at: day.start }, { at: day.end });
  events.sort((a, b) => a.at - b.at);
  let i = 0, dayIndex = 0;
  while (i < events.length) {
    const at = events[i].at;
    while (i < events.length && events[i].at === at) {
      const e = events[i++];
      if (e.set) activeSets[e.set][e.add ? "add" : "delete"](e.object);
    }
    const next = events[i]?.at;
    if (next == null || next <= at) continue;
    while (rows[dayIndex]?.end <= at) dayIndex++;
    const day = rows[dayIndex];
    if (!day) continue;
    let kind;
    if (activeSets.shifts.size > 1 || activeSets.segments.size > 1) kind = "conflict";
    else if (activeSets.shifts.size === 1) kind = activeSets.segments.values().next().value?.kind ?? "unknown";
    else if (activeSets.between.size) kind = "between";
    if (kind) appendInterval(day, kind, at, next);
  }
  const totals = emptyTotals();
  for (const day of rows) {
    day.marks.sort((a, b) => a.at - b.at);
    for (const [key] of TOTAL_FIELDS) totals[key] += day.totals[key];
    day.hasData = day.intervals.length > 0 || day.marks.length > 0;
  }
  return { period, ...range, owner, generatedAt: now,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Horário do aparelho",
    days: rows, totals, hasData: rows.some(day => day.hasData), provisional: rows.some(day => day.active) };
}
