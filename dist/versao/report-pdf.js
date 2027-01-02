import { displayDay, dayKey, duration, markTime, intervalEnd, POINT_LABELS, INTERVAL_LABELS,
  TOTAL_FIELDS, REPORT_NOTE } from "./point-report.js";

// Small offline text-PDF writer. Built-in Helvetica with WinAnsi covers Portuguese.
const W = 595.28, H = 841.89, M = 36, RIGHT = W - M, BOTTOM = 56;
const GREEN = "0.095 0.18 0.135", LIGHT = "0.92 0.95 0.90", INK = "0.11 0.16 0.13";
export const MAX_PDF_BYTES = 8 * 1024 * 1024;
function pdfString(value) {
  return "(" + Array.from(String(value), char => {
    const code = char.codePointAt(0);
    if (char === "(" || char === ")" || char === "\\") return "\\" + char;
    if (code >= 32 && code <= 126) return char;
    if (code >= 160 && code <= 255) return "\\" + code.toString(8).padStart(3, "0");
    if (["–", "—", "−"].includes(char)) return "-";
    if (char === "·") return " / ";
    return "?";
  }).join("") + ")";
}
function wrap(value, width) {
  const output = [];
  let line = "";
  for (const word of String(value).split(/\s+/)) {
    if (line && line.length + word.length + 1 > width) { output.push(line); line = ""; }
    if (word.length > width) {
      if (line) { output.push(line); line = ""; }
      for (let i = 0; i < word.length; i += width) {
        const part = word.slice(i, i + width);
        if (part.length === width) output.push(part); else line = part;
      }
    } else line += (line ? " " : "") + word;
  }
  if (line) output.push(line);
  return output;
}

export function makeReportPdf(report) {
  if (!report?.hasData) throw new Error("Não há registros neste período.");
  const pages = []; let page, y;
  const text = (x, cy, value, size = 10, bold = false, color = INK) =>
    page.push(color + " rg BT /" + (bold ? "F2" : "F1") + " " + size + " Tf 1 0 0 1 " +
      x + " " + cy + " Tm " + pdfString(value) + " Tj ET");
  const rect = (x, cy, w, h, color) => page.push(color + " rg " + x + " " + cy + " " + w + " " + h + " re f");
  const line = (cy) => page.push("0.83 0.87 0.84 RG 0.5 w " + M + " " + cy + " m " + RIGHT + " " + cy + " l S");
  function newPage() {
    page = []; pages.push(page);
    rect(0, H - 104, W, 104, GREEN);
    text(M, H - 31, "JORNADA NA ESTRADA", 10, true, "0.86 0.96 0.66");
    text(M, H - 57, "Relatório da jornada " + (report.period === "month" ? "mensal" : "diário"), 19, true, "1 1 1");
    text(M, H - 78, report.label + " | " + report.zone, 10, false, "1 1 1");
    text(M, H - 94, "Gerado em " + displayDay(dayKey(report.generatedAt)) + " " + markTime(report.generatedAt) +
      (report.provisional ? " | Dados em andamento" : ""), 9, false, "1 1 1");
    y = H - 126;
    for (const item of wrap("Conta: " + (report.owner || "Registro local"), 82).slice(0, 4)) {
      text(M, y, item, 9); y -= 13;
    }
    y -= 9;
  }
  function room(height, continuation) {
    if (y - height >= BOTTOM) return;
    newPage();
    if (continuation) { text(M, y, continuation, 11, true); y -= 20; }
  }
  function paragraph(value, size = 9) {
    for (const item of wrap(value, 92)) {
      room(14); text(M, y, item, size); y -= 13;
    }
    y -= 6;
  }
  newPage();
  text(M, y, "Totais do período", 13, true); y -= 19;
  for (const [key, label] of TOTAL_FIELDS) {
    room(18);
    text(M + 6, y, label, 10); text(207, y, duration(report.totals[key]), 10, true);
    line(y - 5); y -= 18;
  }
  y -= 5;
  paragraph(REPORT_NOTE);
  paragraph("O relatório inclui os dados disponíveis no aparelho e na última sincronização. Dias sem registros não comprovam ausência de trabalho.");
  if (report.provisional) paragraph("Relatório provisório: uma jornada em andamento pode sofrer alterações com novas marcações ou leituras.");
  const headers = ["Data", "Jornada", "Trabalho", "Direção", "Pausa", "Sem conf.", "Conflito", "Entre jorn."];
  const columns = [M, 103, 166, 229, 292, 355, 418, 481];
  function tableHead() {
    rect(M - 3, y - 6, RIGHT - M + 6, 18, LIGHT);
    headers.forEach((h, i) => text(columns[i], y, h, 8, true));
    y -= 21;
  }
  room(50);
  text(M, y, "Resumo por dia (hh:mm:ss)", 12, true); y -= 20;
  tableHead();
  for (const day of report.days.filter(d => d.hasData)) {
    if (y - 20 < BOTTOM) { newPage(); text(M, y, "Resumo por dia (continuação)", 12, true); y -= 20; tableHead(); }
    const cells = [displayDay(day.key), ...TOTAL_FIELDS.map(([key]) => duration(day.totals[key]))];
    cells.forEach((cell, i) => text(columns[i], y, cell, 8));
    line(y - 5); y -= 17;
  }
  y -= 12;
  for (const day of report.days.filter(d => d.hasData)) {
    const heading = displayDay(day.key) + (day.active ? " - em andamento" : "");
    room(57, "Detalhamento por dia");
    text(M, y, heading, 12, true); y -= 17;
    if (day.marks.length) {
      room(28, heading + " (continuação)");
      text(M, y, "Eventos da jornada", 10, true); y -= 15;
      for (const mark of day.marks) {
        room(14, heading + " - marcações (continuação)");
        text(M + 5, y, markTime(mark.at), 9, true);
        text(M + 79, y, POINT_LABELS[mark.kind], 9); y -= 14;
      }
    } else { room(14, heading + " (continuação)"); text(M, y, "Nenhum novo evento neste dia.", 9); y -= 14; }
    if (day.intervals.length) {
      room(28, heading + " (continuação)"); text(M, y, "Períodos registrados", 10, true); y -= 15;
      for (const interval of day.intervals) {
        room(14, heading + " - períodos (continuação)");
        text(M + 5, y, markTime(interval.start) + " - " + intervalEnd(day, interval.end), 9);
        text(M + 135, y, INTERVAL_LABELS[interval.kind], 9);
        text(RIGHT - 53, y, duration(interval.end - interval.start), 9, true);
        y -= 14;
      }
    }
    y -= 9;
  }
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"
  ];
  const pageIds = [];
  pages.forEach((commands, i) => {
    commands.push("0.42 0.46 0.43 rg BT /F1 8 Tf 1 0 0 1 " + M + " 29 Tm " +
      pdfString("Controle pessoal | Página " + (i + 1) + " de " + pages.length) + " Tj ET");
    const stream = commands.join("\n") + "\n";
    const contentId = objects.length + 1;
    objects.push("<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream");
    const pageId = objects.length + 1; pageIds.push(pageId);
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + W + " " + H +
      "] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents " + contentId + " 0 R >>");
  });
  objects[1] = "<< /Type /Pages /Count " + pageIds.length + " /Kids [" + pageIds.map(id => id + " 0 R").join(" ") + "] >>";
  let body = "%PDF-1.4\n"; const offsets = [0];
  objects.forEach((object, i) => {
    offsets.push(body.length); body += (i + 1) + " 0 obj\n" + object + "\nendobj\n";
  });
  const xref = body.length;
  body += "xref\n0 " + offsets.length + "\n0000000000 65535 f \n" +
    offsets.slice(1).map(x => String(x).padStart(10, "0") + " 00000 n \n").join("") +
    "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  if (body.length > MAX_PDF_BYTES) throw new Error("Relatório muito grande. Exporte por dia.");
  return new TextEncoder().encode(body);
}
