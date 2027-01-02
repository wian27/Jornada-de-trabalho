import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeManualPointStore, recordManualPoint, createPointLocationSource, manualPointDate, normalizePointLocation } from "../../dist/versao/manual-point.js";
const click = Date.UTC(2027,0,2,2,59,58);
const point = (id="p1",at=click) => ({id,at,offsetMinutes:240});
const fix = (at=click+100) => ({status:"ok",location:{latitude:-19.1,longitude:-54.6,accuracy:5,capturedAt:at}});
function storage() {
  const data = new Map();
  return {
    get length(){return data.size;},
    key(i){return [...data.keys()][i] ?? null;},
    getItem(k){return data.get(k) ?? null;},
    setItem(k,v){data.set(k,String(v));},
    removeItem(k){data.delete(k);}
  };
}
test("punch persists the click time before one location request without touching journey data",async()=>{
  const s=storage();s.setItem("journey-state","unchanged");
  const store=makeManualPointStore(s);let resolve,calls=0;
  const promise = recordManualPoint(store,"a",id=>{
    calls++;assert.equal(id,"p1");
    assert.deepEqual(store.list("a"),[{...point(),status:"pending",location:null}]);
    return new Promise(r=>{resolve=r;});
  },point());
  assert.equal(calls,1);
  resolve(fix());
  assert.deepEqual(await promise,{...point(),...fix()});
  assert.equal(s.getItem("journey-state"),"unchanged");
  assert.deepEqual(makeManualPointStore(s).list("a"),[{...point(),...fix()}]);
});
test("a failed timestamp write never requests location",()=>{
  const s=storage();s.setItem=()=>{throw Error("full");};
  assert.throws(()=>recordManualPoint(makeManualPointStore(s),"a",()=>{assert.fail("location requested")},point()),/full/);
});
test("browser uses one current fix without a GPS watch",async()=>{
  let calls=0;
  const request=createPointLocationSource({host:{},geolocation:{
    watchPosition(){assert.fail("watch");},
    getCurrentPosition(onSuccess,onError,options){
      calls++;assert.equal(options.maximumAge,0);
      onSuccess({timestamp:click+100,coords:fix().location});
    }
  }});
  assert.deepEqual(await request("p1"),fix());
  assert.equal(calls,1);
});
test("native location request is separate and callback is correlated",async()=>{
  const calls=[];
  const host={AndroidJornadaNative:{
    captureManualPointLocation(id){calls.push(id);},
    startTracking(){assert.fail("tracking started");},
    stopTracking(){assert.fail("tracking stopped");},
    drainFixes(){assert.fail("queue consumed");}
  }};
  const source=createPointLocationSource({host,geolocation:{getCurrentPosition(){assert.fail("browser fallback");}}});
  const result=source("p1");host.__manualPointLocationResult("wrong",fix());
  host.__manualPointLocationResult("p1",fix());
  assert.deepEqual(await result,fix());assert.deepEqual(calls,["p1"]);
});
test("denied, timeout, absent and old fixes keep the timestamp but never invent a location",async()=>{
  const checks=[
    [{status:"denied"},"denied"],
    [{status:"timeout"},"timeout"],
    [fix(click-1),"stale"],
    [fix(click+20001),"stale"],
    [{status:"ok",location:{...fix().location,latitude:100}},"unavailable"],
    [null,"unavailable"]
  ];
  const store=makeManualPointStore(storage());
  for(let i=0;i<checks.length;i++){
    const [result,status]=checks[i];const mark=point("p"+i);
    assert.deepEqual(await recordManualPoint(store,"a",()=>result,mark),{...mark,status,location:null});
  }
});
test("native callback timeout cannot be retroactively replaced",async()=>{
  const host={AndroidJornadaNative:{captureManualPointLocation(){}}};
  const source=createPointLocationSource({host,timeoutMs:5});
  const store=makeManualPointStore(storage());
  const row=await recordManualPoint(store,"a",source,point());
  host.__manualPointLocationResult("p1",fix());
  assert.equal(row.status,"timeout");assert.deepEqual(store.list("a"),[row]);
});
test("isolate local histories, recover interrupted points, and prevent late resurrection",async()=>{
  const s=storage(),store=makeManualPointStore(s);
  store.begin("a",point());
  store.begin("a",point("p2",click+1000));
  await recordManualPoint(store,"a:other",()=>fix(),point());
  store.recover("a","p2");
  assert.equal(store.list("a")[1].status,"interrupted");
  assert.equal(store.list("a")[0].status,"pending");
  assert.equal(store.list("a:other")[0].status,"ok");
  store.erase("a");
  assert.equal(store.finish("a","p2",fix()),null);
  assert.deepEqual(store.list("a"),[]);
  assert.equal(store.list("a:other").length,1);
});
test("saved timezone remains the original local date even after midnight UTC",()=>{
  const date=manualPointDate(point());
  assert.equal(date.date,"2027-01-01");
  assert.equal(date.clock,"22:59:58");assert.equal(date.zone,"UTC-04:00");
});
test("two separate modules in the UI; no manual entry action on journey panel",()=>{
  const html=readFileSync(new URL("../../dist/versao/index.html",import.meta.url),"utf8");
  const app=readFileSync(new URL("../../dist/versao/app.js",import.meta.url),"utf8");
  assert.match(html,/<section id="manualPointPanel"[\s\S]*?id="manualPunch"[\s\S]*?<div id="journeyPanel">/);
  assert.doesNotMatch(html,/id="manualStart"/);
  assert.doesNotMatch(app,/recordJourneyAction\("startManual"/);
  assert.match(html,/id="modeJourney"/);assert.match(html,/id="modeManual"/);
});
test("manual module has no browser watch, tracking service, or cloud calls",()=>{
  const source=readFileSync(new URL("../../dist/versao/manual-point.js",import.meta.url),"utf8");
  assert.doesNotMatch(source,/\.watchPosition\(|\.startTracking\(|\.stopTracking\(|\bfetch\(|saveShift\(/);
  const activity=readFileSync(new URL("../app/src/main/java/br/com/wsdevtech/jornada/MainActivity.kt",import.meta.url),"utf8");
  const capture=activity.slice(activity.indexOf("private fun capturePointFix"),activity.indexOf("private fun reportResult"));
  assert.match(capture,/\.getCurrentLocation\(/);assert.doesNotMatch(capture,/TrackingService\.|startService\(|requestLocationUpdates\(/);
});

import {DEFAULT_REMINDER_MINUTES,reminderSchedule,dueReminders,reminderStore,validReminderMinutes} from "../../dist/versao/manual-reminders.js";
test("default reminders are 4h30, 5h and 5h30 elapsed from manual punch",()=>{
  assert.equal(DEFAULT_REMINDER_MINUTES,330);
  assert.deepEqual(reminderSchedule(DEFAULT_REMINDER_MINUTES).map(a=>a.minutes),[270,300,330]);
  assert.equal(dueReminders(330,270*60000-1).length,0);
  assert.deepEqual(dueReminders(330,270*60000).map(a=>a.index),[0]);
  assert.deepEqual(dueReminders(330,300*60000,1).map(a=>a.index),[1]);
  assert.deepEqual(dueReminders(330,330*60000,3).map(a=>a.index),[2]);
  assert.deepEqual(dueReminders(330,331*60000,7),[]);
});
test("custom duration updates all reminder times and skips impossible advance alerts",()=>{
  assert.deepEqual(reminderSchedule(480).map(a=>a.minutes),[420,450,480]);
  assert.deepEqual(reminderSchedule(45).map(a=>a.minutes),[15,45]);
  assert.deepEqual(reminderSchedule(20).map(a=>a.minutes),[20]);
  assert.deepEqual(reminderSchedule(30).map(a=>a.minutes),[30]);
  assert.equal(validReminderMinutes(0),false);
  assert.equal(validReminderMinutes(10081),false);
  assert.equal(validReminderMinutes(30.5),false);
});
test("reminder config is account-specific and existing cycle retains its original duration",()=>{
  const s=storage(),r=reminderStore(s);
  assert.equal(r.minutes("a"),330);
  r.setMinutes("a",480);
  r.saveActive("a",{id:"first",at:click,minutes:r.minutes("a"),delivered:0});
  r.setMinutes("a",600);
  assert.equal(r.active("a").minutes,480);
  assert.equal(r.minutes("a"),600);
  assert.equal(r.minutes("b"),330);
  r.saveActive("a",{id:"second",at:click+1000,minutes:r.minutes("a"),delivered:0});
  assert.equal(r.active("a").id,"second");
  assert.equal(r.active("a").minutes,600);
  r.clearActive("a");assert.equal(r.active("a"),null);assert.equal(r.minutes("a"),600);
  r.erase("a");assert.equal(r.minutes("a"),330);
});
test("Android alarm scheduling is independent of the journey service and uses elapsed realtime",()=>{
  const file=readFileSync(new URL("../app/src/main/java/br/com/wsdevtech/jornada/ManualPointReminders.kt",import.meta.url),"utf8");
  assert.match(file,/AlarmManager\.ELAPSED_REALTIME_WAKEUP/);
  assert.match(file,/setExactAndAllowWhileIdle/);
  assert.match(file,/setAndAllowWhileIdle/);
  assert.match(file,/ManualPointReminderPolicy\.latestDue/);
  assert.doesNotMatch(file,/TrackingService|LocationServices|startForegroundService/);
});
