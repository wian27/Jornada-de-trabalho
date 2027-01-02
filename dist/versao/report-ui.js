import { buildPointReport, dayKey, displayDay, duration, markTime, intervalEnd, POINT_LABELS,
  INTERVAL_LABELS, TOTAL_FIELDS } from "./point-report.js";
import { makeReportPdf } from "./report-pdf.js";

const $ = id => document.getElementById(id);
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};

export function createPointReportUI() {
  let context = null, signature = "", report = null, exporting = false;
  const status = value => { $("reportExportStatus").textContent = value; };
  $("reportDate").value = dayKey(Date.now());

  function calculate(now = Date.now()) {
    return buildPointReport(context?.shifts ?? [], {
      period: $("reportPeriod").value, selected: $("reportDate").value,
      now, lastGpsAt: context?.lastGpsAt, owner: context?.owner
    });
  }
  function draw(value) {
    report = value;
    $("reportInfo").textContent = value.label + " · Fuso: " + value.zone +
      (value.provisional ? " · Provisório (jornada em andamento)" : "") +
      " · Dados disponíveis no aparelho.";
    const summary = $("reportTotals");
    summary.replaceChildren();
    for (const [key, name] of TOTAL_FIELDS) {
      const card = element("div", null, "report-kpi");
      card.append(element("span", name), element("strong", duration(value.totals[key])));
      summary.append(card);
    }
    const container = $("reportRows");
    const open = new Set([...container.querySelectorAll("details[open]")].map(node => node.dataset.day));
    container.replaceChildren();
    const days = value.days.filter(day => day.hasData);
    if (!days.length) container.append(element("p", "Nenhum registro disponível no período.", "report-empty"));
    else {
      for (const day of days) {
        const detail = element("details", null, "report-day");
        detail.dataset.day = day.key;
        detail.open = value.period === "day" || open.has(day.key);
        const heading = element("summary");
        heading.append(element("strong", displayDay(day.key)),
          element("span", "Trabalho " + duration(day.totals.work) + (day.active ? " · Em andamento" : "")));
        detail.append(heading);
        const stats = element("dl", null, "report-day-stats");
        for (const [key, label] of TOTAL_FIELDS) {
          stats.append(element("dt", label), element("dd", duration(day.totals[key])));
        }
        detail.append(stats);
        detail.append(element("h3", "Eventos da jornada"));
        if (day.marks.length) {
          const marks = element("ul", null, "report-marks");
          for (const mark of day.marks) marks.append(element("li", markTime(mark.at) + " · " + POINT_LABELS[mark.kind]));
          detail.append(marks);
        } else detail.append(element("p", "Nenhum novo evento neste dia."));
        if (day.intervals.length) {
          detail.append(element("h3", "Períodos"));
          const intervals = element("ul", null, "report-intervals");
          for (const part of day.intervals) {
            const row = element("li");
            row.append(element("span", INTERVAL_LABELS[part.kind]),
              element("strong", duration(part.end - part.start)),
              element("small", markTime(part.start) + " – " + intervalEnd(day, part.end)));
            intervals.append(row);
          }
          detail.append(intervals);
        }
        container.append(detail);
      }
    }
    $("reportExport").disabled = !value.hasData || exporting;
  }
  function refresh(force = false) {
    if (!context) return;
    const now = Date.now();
    const next = JSON.stringify([$("reportPeriod").value, $("reportDate").value,
      context.owner, context.shifts, context.shifts.some(row => row.end == null) ? Math.floor(now / 60000) : 0]);
    if (!force && next === signature) return;
    signature = next;
    try { draw(calculate(now)); }
    catch (error) {
      report = null; $("reportExport").disabled = true;
      $("reportInfo").textContent = error.message || "Não foi possível preparar o relatório.";
      $("reportTotals").replaceChildren(); $("reportRows").replaceChildren();
    }
  }
  for (const id of ["reportPeriod", "reportDate"]) $(id).addEventListener("change", () => {
    if (!exporting) status("");
    refresh(true);
  });
  $("reportRefresh").onclick = () => refresh(true);
  function complete(message) {
    exporting = false;
    $("reportExport").disabled = !report?.hasData;
    status(message);
  }
  window.__reportExportResult = message => complete(String(message));
  $("reportExport").onclick = () => {
    if (!context || exporting) return;
    try {
      draw(calculate());
      if (!report.hasData) return;
      const bytes = makeReportPdf(report);
      const filename = "Jornada-relatorio-" + report.fileKey + ".pdf";
      if (typeof window.AndroidJornadaNative?.saveReportPdf === "function") {
        exporting = true; $("reportExport").disabled = true;
        status("Escolha onde salvar o PDF.");
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x4000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
        window.AndroidJornadaNative.saveReportPdf(filename, btoa(binary));
      } else if (window.AndroidJornadaNative) {
        complete("Atualize o APK para exportar o PDF.");
      } else {
        const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
        const link = element("a"); link.href = url; link.download = filename;
        document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        complete("PDF preparado para download.");
      }
    } catch (error) { complete(error.message || "Não foi possível exportar o PDF."); }
  };
  return {
    update(next) { context = next; refresh(); },
    reset() {
      context = null; signature = ""; report = null;
      $("reportTotals").replaceChildren(); $("reportRows").replaceChildren();
      $("reportInfo").textContent = ""; $("reportExport").disabled = true;
      if (!exporting) status("");
    }
  };
}
