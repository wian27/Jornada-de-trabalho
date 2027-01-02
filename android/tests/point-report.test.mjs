import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildPointReport, reportRange, duration } from "../../dist/versao/point-report.js";
import { makeReportPdf } from "../../dist/versao/report-pdf.js";

process.env.TZ = "America/Campo_Grande";
const H = 3600000;
const time = (d, hour = 0, min = 0) => new Date(2027, 0, d, hour, min).getTime();
const shift = (id, start, end, segments = [], events = []) => ({id,start,end,segments,events});
const seg = (type,start,end,category,manual) => ({type,start,end,category,manual});
const monthly = (records, options = {}) => buildPointReport(records, {
  period:"month", selected:"2027-01-01", now:time(31,23), ...options
});

test("split work and breaks by local calendar day across midnight", () => {
  const r = monthly([shift("a",time(1,20),time(2,7),[
    seg("moving",time(1,20),time(2,1)), seg("stopped",time(2,1),time(2,2),"break"),
    seg("gap",time(2,2),time(2,5),"work",true), seg("gap",time(2,5),time(2,7))
  ], [{kind:"manual-start",at:time(1,20)},{kind:"finish",at:time(2,7)}])]);
  assert.equal(r.days[0].totals.drive, 4*H);
  assert.equal(r.days[1].totals.drive, H);
  assert.equal(r.days[1].totals.pause, H);
  assert.equal(r.days[1].totals.work,4*H);
  assert.equal(r.days[1].totals.unknown,2*H);
  assert.equal(r.totals.journey,11*H);
  assert.equal(r.totals.work,8*H);
  assert.deepEqual(r.days[0].marks.map(m=>m.kind),["manual-start"]);
  assert.deepEqual(r.days[1].marks.map(m=>m.kind),["finish"]);
  assert.equal(r.days[2].hasData,false);
});

test("month boundary and exact midnight exit are assigned once", () => {
  const records=[shift("a",time(31,22),time(32),[seg("moving",time(31,22),time(32))],
    [{kind:"start",at:time(31,22)},{kind:"finish",at:time(32)}])];
  const jan=monthly(records), feb=monthly(records,{selected:"2027-02-01",now:time(32,2)});
  assert.equal(jan.totals.drive,2*H);
  assert.equal(feb.totals.drive,0);
  assert.equal(feb.days[0].hasData,true);
  assert.equal(feb.days[0].marks[0].kind,"finish");
  assert.equal(jan.days.at(-1).marks.some(m=>m.kind==="finish"),false);
});

test("inter-journey time is separate and bounded by the two journeys", () => {
  const r=monthly([shift("a",time(1,6),time(1,10),[seg("moving",time(1,6),time(1,10))]),
    shift("b",time(2,6),time(2,8),[seg("gap",time(2,6),time(2,8),"work",true)])]);
  assert.equal(r.totals.between,20*H);
  assert.equal(r.totals.pause,0);
  assert.equal(r.totals.journey,6*H);
  assert.equal(r.days[0].totals.between,14*H);
  assert.equal(r.days[1].totals.between,6*H);
  assert.equal(r.days[2].hasData,false);
});

test("duplicate IDs are deduplicated; distinct overlapping journeys count once as conflict", () => {
  const a=shift("a",time(1,8),time(1,12),[seg("moving",time(1,8),time(1,12))]);
  const b=shift("b",time(1,10),time(1,14),[seg("gap",time(1,10),time(1,14),"work",true)]);
  const r=monthly([a,a,b]);
  assert.equal(r.totals.journey,6*H);
  assert.equal(r.totals.conflict,2*H);
  assert.equal(r.totals.work,4*H);
  assert.equal(r.totals.drive,2*H);
  assert.equal(r.days[0].marks.length,4);
});

test("overlapping or absent segments are reported, not silently assumed as work", () => {
  const r=monthly([shift("a",time(1,8),time(1,12),[
    seg("moving",time(1,8),time(1,10)),seg("stopped",time(1,9),time(1,11),"break")
  ])]);
  assert.equal(r.totals.drive,H);
  assert.equal(r.totals.pause,H);
  assert.equal(r.totals.conflict,H);
  assert.equal(r.totals.unknown,H);
});

test("open movement is never estimated past the latest GPS fix", () => {
  const r=monthly([shift("a",time(1,8),null,[seg("moving",time(1,8),null)])],
    {now:time(1,10),lastGpsAt:time(1,9)});
  assert.equal(r.provisional,true);
  assert.equal(r.totals.drive,H);
  assert.equal(r.totals.unknown,H);
  assert.equal(r.totals.journey,2*H);
  assert.equal(r.days[0].marks.some(m=>m.kind==="legacy-end"),false);
});

test("manual work and pauses continue without GPS, preserving original marks", () => {
  const r=monthly([shift("a",time(1,8),null,[
    seg("gap",time(1,8),time(1,9),"work",true),seg("gap",time(1,9),null,"break",true)
  ],[{kind:"manual-start",at:time(1,8)},{kind:"manual-pause",at:time(1,9)}])],
    {now:time(1,10)});
  assert.equal(r.totals.work,H);
  assert.equal(r.totals.pause,H);
  assert.equal(r.totals.drive,0);
  assert.equal(r.days[0].active,true);
});

test("a GPS-qualified stopped pause is bounded by evidence while active", () => {
  const r=monthly([shift("x",time(1,8),null,[seg("stopped",time(1,8),null,"break")])],
    {now:time(1,10),lastGpsAt:time(1,9)});
  assert.equal(r.totals.pause,H);
  assert.equal(r.totals.unknown,H);
});

test("actual calendar days including leap month and daylight saving transitions", () => {
  assert.equal(reportRange("month","2028-02-29").end-reportRange("month","2028-02-29").start,29*24*H);
  assert.throws(()=>reportRange("day","2027-02-29"));
  assert.throws(()=>reportRange("week","2027-01-01"));
  const saved=process.env.TZ;
  try {
    process.env.TZ="America/New_York";
    const spring=reportRange("day","2027-03-14"), fall=reportRange("day","2027-11-07");
    assert.equal(spring.end-spring.start,23*H);
    assert.equal(fall.end-fall.start,25*H);
    // Brazil's historical DST began at midnight; the following day must still start at midnight.
    process.env.TZ="America/Sao_Paulo";
    const brazil=reportRange("day","2018-11-04");
    assert.equal(brazil.end-brazil.start,23*H);
    const month=buildPointReport([], {period:"month", selected:"2018-11-04"});
    assert.equal(month.days[3].end-month.days[3].start,23*H);
    assert.equal(month.days[4].end-month.days[4].start,24*H);
  } finally {process.env.TZ=saved;}
});

test("monthly totals equal the sum of daily totals; journey does not include between", () => {
  const r=monthly([shift("a",time(1,20),time(3,3),[seg("moving",time(1,20),time(3,3))]),
    shift("b",time(4,0),time(4,1),[seg("gap",time(4,0),time(4,1),"break")])]);
  for(const key of Object.keys(r.totals)) assert.equal(r.totals[key],r.days.reduce((n,d)=>n+d.totals[key],0));
  assert.equal(r.totals.journey,r.totals.work+r.totals.pause+r.totals.unknown+r.totals.conflict);
  assert.equal(duration(129*H+60000),"129:01:00");
});

test("daily and monthly PDFs contain complete valid cross-reference offsets", () => {
  const records=Array.from({length:31},(_,i)=>shift("shift-"+i,time(i+1,8),time(i+1,17),
    [seg("moving",time(i+1,8),time(i+1,12)),seg("gap",time(i+1,12),time(i+1,13),"break",true),
     seg("gap",time(i+1,13),time(i+1,17),"work",true)]));
  for (const period of ["day","month"]) {
    const pdf=makeReportPdf(monthly(records,{period,owner:"Motorista (teste) \\ relatório",selected:"2027-01-01"}));
    const body=Buffer.from(pdf).toString("ascii");
    assert.ok(body.startsWith("%PDF-1.4\n"));
    assert.ok(body.endsWith("%%EOF\n"));
    const xref=Number(/startxref\n(\d+)\n/.exec(body)[1]);
    assert.equal(body.slice(xref,xref+4),"xref");
    const [,count]=/xref\n0 (\d+)/.exec(body.slice(xref));
    const lines=body.slice(xref).split("\n").slice(3,Number(count)+2);
    for(let i=0;i<lines.length;i++){
      const offset=Number(lines[i].slice(0,10));
      assert.equal(body.slice(offset,offset+String(i+1).length+6),(i+1)+" 0 obj");
    }
    assert.match(body,/Relat\\363rio da jornada/);
    assert.match(body,/Motorista \\\(teste\\\)/);
    assert.match(body,/In\\355cio registrado no hist\\363rico/);
    if(period==="month") { assert.match(body,/31\/01\/2027/); assert.ok(Number(/\/Count (\d+)/.exec(body)[1])>1); }
  }
});

test("empty report is not exported",()=>{
  const r=monthly([]);
  assert.equal(r.hasData,false);
  assert.throws(()=>makeReportPdf(r),/Não há registros/);
});

test("report controls have unique DOM IDs and labels",()=>{
  const html=readFileSync(new URL("../../dist/versao/index.html",import.meta.url),"utf8");
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const name of ["reportPeriod","reportDate","reportExport","reportRefresh","reportTotals","reportRows","reportExportStatus"]) assert.ok(ids.includes(name));
});

test("UI produces PDF bytes and reports native save result",async()=>{
  class Node {
    children=[]; dataset={}; value=""; disabled=false; textContent="";
    append(...nodes){this.children.push(...nodes);}
    replaceChildren(...nodes){this.children=nodes;}
    querySelectorAll(){return [];}
    addEventListener(){}
  }
  const nodes=new Map();
  globalThis.document={getElementById(id){if(!nodes.has(id))nodes.set(id,new Node());return nodes.get(id);},createElement(){return new Node();}};
  const saved=[];
  globalThis.window={AndroidJornadaNative:{saveReportPdf(filename,data){saved.push({filename,data});}}};
  try {
    const {createPointReportUI}=await import("../../dist/versao/report-ui.js");
    const ui=createPointReportUI();
    document.getElementById("reportPeriod").value="day";
    document.getElementById("reportDate").value="2027-01-01";
    ui.update({shifts:[shift("a",time(1,8),time(1,9),[seg("moving",time(1,8),time(1,9))])],owner:"Teste"});
    assert.equal(document.getElementById("reportExport").disabled,false);
    document.getElementById("reportExport").onclick();
    assert.equal(saved.length,1);assert.equal(saved[0].filename,"Jornada-relatorio-2027-01-01.pdf");
    assert.ok(Buffer.from(saved[0].data,"base64").toString("ascii").startsWith("%PDF-"));
    assert.equal(document.getElementById("reportExport").disabled,true);
    window.__reportExportResult("PDF salvo com sucesso.");
    assert.equal(document.getElementById("reportExportStatus").textContent,"PDF salvo com sucesso.");
    ui.reset();
    assert.equal(document.getElementById("reportExport").disabled,true);
  } finally { delete globalThis.document;delete globalThis.window; }
});

test("packaged APK reporting modules match the tested sources",()=>{
  const directory=process.env.JORNADA_APK_REPORT_DIR;
  if(!directory) return;
  for(const file of ["point-report.js","report-pdf.js","report-ui.js","manual-point.js","manual-point-ui.js","manual-reminders.js"]){
    assert.deepEqual(readFileSync(resolve(directory,file)),readFileSync(new URL("../../dist/versao/"+file,import.meta.url)));
  }
});
