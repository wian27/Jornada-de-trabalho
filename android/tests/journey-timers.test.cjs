const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const original = fs.readFileSync(path.join(__dirname, '../../dist/versao/web-device.js'), 'utf8');
const minute = 60000;
const start = 1000000000;
const id = 'driver';
function harness({ native = false, saved = {} } = {}) {
  let timestamp = start;
  const storage = new Map([['jornada-cloud-v1:' + id, JSON.stringify(saved)]]);
  const window = { addEventListener() {} };
  let acknowledgments = 0;
  if (native) window.AndroidJornadaNative = { acknowledgePausePrompt: () => { acknowledgments++; }, startTracking: () => true, stopTracking() {}, drainFixes: () => "[]" };
  const context = vm.createContext({
    window, Date: { now: () => timestamp },
    crypto: { randomUUID: () => 'new-shift' },
    localStorage: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    navigator: { geolocation: { watchPosition: () => 1, clearWatch() {} } },
    document: { hidden: false, addEventListener() {} },
    setInterval() {}
  });
  vm.runInContext(native && process.env.JORNADA_APK_DEVICE ? fs.readFileSync(process.env.JORNADA_APK_DEVICE, "utf8") : original, context);
  const device = window.AndroidJornada;
  device.openOwner(id);
  device.tracking(id, true);
  return {
    device, storage, context, acknowledgments: () => acknowledgments,
    metrics: () => JSON.parse(device.snapshot(id)).metrics,
    snapshot: () => JSON.parse(device.snapshot(id)),
    at: t => { timestamp = t; },
    sample(t, speed, activity = null) {
      timestamp = t;
      vm.runInContext(`sample({timestamp: ${t}, activity: ${JSON.stringify(activity)}, coords:{speed:${JSON.stringify(speed)}, accuracy:5, latitude:0, longitude:0}})`, context);
    }
  };
}

for (const native of [false, true]) {
  const mode = native ? 'APK' : 'web';
  test(mode + ': legacy persisted counters do not contaminate the next journey', () => {
    const h = harness({ native, saved: { drive: 366*minute, cycleDrive: 366*minute, cycleStartedAt: start - 366*minute } });
    assert.equal(h.metrics().cycle, 0);
    assert.equal(h.metrics().drive, 0);
    h.sample(start, 20);
    h.sample(start + 6000, 20);
    h.sample(start + 35000, 20);
    assert.equal(h.metrics().cycle, 35000);
    assert.equal(h.metrics().moving, 35000);
    assert.equal(h.metrics().drive, 35000);
    const saved = JSON.parse(h.storage.get('jornada-cloud-v1:' + id));
    assert.equal(Object.hasOwn(saved, 'cycleDrive'), false);
  });

  test(mode + ': confirmed short pause resets only the visible cycle; a work stop does not', () => {
    const h = harness({ native });
    h.sample(start, 20);
    h.sample(start + 6000, 20);
    h.sample(start + 12000, 0);
    h.sample(start + 32000, 0);
    h.device.classifyStop(id, 'work');
    assert.equal(h.metrics().cycle, 12000);
    h.sample(start + 38000, 20);
    h.sample(start + 44000, 20);
    h.sample(start + 50000, 0);
    h.sample(start + 70000, 0);
    assert.equal(h.metrics().cycle, 24000);
    h.device.pause(id);
    assert.equal(h.metrics().cycle, 0);
    assert.equal(h.metrics().moving, 24000);
    assert.equal(h.metrics().drive, 24000);
    h.device.resume(id);
    h.sample(start + 76000, 20);
    h.sample(start + 82000, 20);
    assert.equal(h.metrics().cycle, 6000);
    assert.equal(h.metrics().moving, 30000);
    assert.equal(h.metrics().drive, 30000);
  });

  test(mode + ': a 30-minute recorded pause resets safety warning counter, not daily total', () => {
    const h = harness({ native });
    h.sample(start, 20);
    h.sample(start + 6000, 20);
    h.sample(start + 12000, 0);
    h.sample(start + 32000, 0);
    for (let t = start + 52000; t <= start + 12000 + 30*minute; t += 20000) h.sample(t, 0);
    assert.equal(h.metrics().cycle, 0);
    assert.equal(h.metrics().drive, 0);
    assert.equal(h.metrics().moving, 12000);
    assert.equal(h.snapshot().active.segments.at(-1).category, 'break');
  });

  test(mode + ': finish preserves history, clears live counters and blocks stale samples', () => {
    const h = harness({ native });
    h.sample(start, 20);
    h.sample(start + 6000, 20);
    h.sample(start + 10000, 20);
    h.device.finish(id);
    assert.equal(h.metrics().cycle, 0);
    assert.equal(h.metrics().moving, 0);
    assert.equal(h.metrics().drive, 0);
    assert.equal(h.snapshot().pending.length, 1);
    assert.equal(h.snapshot().pending[0].metrics.moving, 10000);
    assert.equal(h.snapshot().lastTrip.end, start+10000);
    h.sample(start + 9000, 20);
    assert.equal(h.snapshot().active, undefined);
    h.sample(start + 20000, 0);
    h.sample(start + 40000, 0);
    h.sample(start + 46000, 20);
    h.sample(start + 52000, 20);
    assert.equal(h.metrics().cycle, 6000);
    assert.equal(h.metrics().moving, 6000);
    assert.equal(h.snapshot().pending.length, 1);
  });

  test(mode + ': reopening an active journey reconstructs from its own segments', () => {
    const saved = { drive: 360*minute, cycleDrive: 360*minute, last: start,
      active: { id:'old', start:start-120000, segments: [
        { type:'moving', start:start-120000, end:start-60000 },
        { type:'stopped', start:start-60000, end:start-30000, category:'break' },
        { type:'moving', start:start-30000 }
      ], events: [] } };
    const h = harness({ native, saved });
    assert.equal(h.metrics().cycle, 30000);
    assert.equal(h.metrics().moving, 90000);
    assert.equal(h.metrics().drive, 90000);
  });

  test(mode + ': walking after a pause does not restart either driving counter, even with lagging vehicle classification', () => {
    const h = harness({ native });
    const vehicle = (at) => ({ kind: 'vehicle', at, confidence: 95 });
    const foot = (at) => ({ kind: 'walking', at, confidence: 90 });
    h.sample(start, 20, vehicle(start));
    h.sample(start + 6000, 20, vehicle(start + 6000));
    h.sample(start + 12000, 0, vehicle(start + 12000));
    h.sample(start + 32000, 0, vehicle(start + 32000));
    h.device.pause(id);
    // At 5.4 to 7.2 km/h, stale or even freshly misclassified vehicle evidence cannot resume driving.
    for (let t = start + 34000; t <= start + 64000; t += 2000) {
      h.sample(t, 1.5, vehicle(t));
    }
    for (let t = start + 66000; t <= start + 96000; t += 2000) {
      h.sample(t, 2, foot(t));
    }
    assert.equal(h.metrics().cycle, 0);
    assert.equal(h.metrics().moving, 12000);
    assert.equal(h.snapshot().active.events.filter(e => e.kind === 'auto-resume').length, 0);
    h.device.resume(id);
    h.sample(start + 98000, 2, foot(start + 98000));
    assert.equal(h.metrics().cycle, 0);
    assert.equal(h.metrics().moving, 12000);
    h.sample(start + 100000, 4, vehicle(start + 100000));
    h.sample(start + 102000, 4, vehicle(start + 102000));
    assert.equal(h.metrics().cycle, 0);
    h.sample(start + 106000, 4, vehicle(start + 106000));
    assert.equal(h.metrics().cycle, 6000);
    assert.equal(h.metrics().moving, 18000);
  });

  test(mode + ': foot, running and bicycle readings veto driving even at elevated GPS speeds', () => {
    for (const kind of ['walking', 'on_foot', 'running', 'bicycle']) {
      const h = harness({ native });
      for (let t = start; t <= start + 40000; t += 2000) h.sample(t, 7, { kind, at: t, confidence: 90 });
      assert.equal(h.metrics().cycle, 0);
      assert.equal(h.metrics().moving, 0);
      assert.equal(h.snapshot().active, undefined);
    }
  });

  test(mode + ': expired or future activity evidence cannot lower the vehicle speed threshold', () => {
    const h = harness({ native });
    for (let t = start; t <= start + 20000; t += 2000) h.sample(t, 4, { kind: 'vehicle', at: t - 16000, confidence: 95 });
    for (let t = start + 22000; t <= start + 42000; t += 2000) h.sample(t, 4, { kind: 'vehicle', at: t + 1000, confidence: 95 });
    assert.equal(h.snapshot().active, undefined);
    h.sample(start + 44000, 20);
    h.sample(start + 50000, 20);
    assert.equal(h.metrics().cycle, 6000);
  });

  test(mode + ': uncertain movement and missing GPS cannot keep either driving timer running', () => {
    const h = harness({ native });
    h.sample(start, 20);
    h.sample(start + 6000, 20);
    h.at(start + 20000);
    assert.equal(h.metrics().cycle, 6000);
    assert.equal(h.metrics().moving, 6000);
    vm.runInContext('gap()', h.context);
    h.at(start + 100000);
    assert.equal(h.metrics().cycle, 6000);
    assert.equal(h.metrics().moving, 6000);
    h.sample(start + 102000, 20);
    h.sample(start + 108000, 20);
    assert.equal(h.metrics().moving, 12000);
    h.sample(start + 110000, 4);
    h.sample(start + 130000, 4);
    assert.equal(h.metrics().moving, 14000);
    assert.equal(h.metrics().cycle, 14000);
  });
}



test('APK: confirmed stop and work immediately dismiss native reminder; manual resume does not rearm it', () => {
  const h = harness({ native: true });
  h.sample(start, 20);
  h.sample(start + 6000, 20);
  h.sample(start + 12000, 0);
  h.device.pause(id);
  assert.equal(h.acknowledgments(), 1);
  h.device.pause(id);
  h.device.resume(id);
  assert.equal(h.acknowledgments(), 1);
  h.sample(start + 18000, 20);
  h.sample(start + 24000, 20);
  h.sample(start + 30000, 0);
  h.device.classifyStop(id, 'work');
  assert.equal(h.acknowledgments(), 2);
  h.device.finish(id);
  assert.equal(h.acknowledgments(), 3);
});

for (const native of [false, true]) {
  test((native ? 'APK' : 'web') + ': GPS interruption keeps an already classified stop', () => {
    for (const category of ['work', 'break']) {
      const h = harness({native});
      h.sample(start, 20);
      h.sample(start + 6000, 20);
      h.sample(start + 12000, 0);
      h.device.classifyStop(id, category);
      vm.runInContext('gap()', h.context);
      for (let t = start + 45000; t <= start + 75000; t += 2000) {
        h.sample(t, 1.5, {kind:'walking', at:t, confidence:90});
      }
      const last = h.snapshot().active.segments.at(-1);
      assert.equal(last.category, category);
      assert.equal(last.type, 'stopped');
      assert.equal(h.metrics().moving, 12000);
    }
  });
}

for (const native of [false, true]) {
  const mode = native ? 'APK' : 'web';

  test(mode + ': manual punches without GPS record exact times and never invent direction', () => {
    const h = harness({ native });
    h.device.tracking(id, false);
    assert.equal(h.device.startManual(id), true);
    assert.equal(h.device.startManual(id), false);
    assert.equal(h.device.startManual('other'), false);
    h.at(start + 2 * minute);
    assert.equal(h.metrics().work, 2 * minute);
    assert.equal(h.metrics().moving, 0);
    assert.equal(h.device.pauseManual(id), true);
    assert.equal(h.device.pauseManual(id), false);
    h.at(start + 32 * minute);
    assert.equal(h.metrics().work, 2 * minute);
    assert.equal(h.metrics().rest, 30 * minute);
    assert.equal(h.metrics().moving, 0);
    assert.equal(h.device.resumeManual(id), true);
    assert.equal(h.device.resumeManual(id), false);
    h.at(start + 35 * minute);
    assert.equal(h.device.finish(id), true);
    assert.equal(h.device.finish(id), false);
    const shift = h.snapshot().pending[0];
    assert.equal(shift.start, start);
    assert.equal(shift.end, start + 35 * minute);
    assert.equal(shift.metrics.work, 5 * minute);
    assert.equal(shift.metrics.rest, 30 * minute);
    assert.equal(shift.metrics.moving, 0);
    assert.equal(shift.metrics.reset, false);
    assert.deepEqual(shift.events.filter(e => ['manual-start','manual-pause','manual-resume-point','finish'].includes(e.kind)),
      [{kind:'manual-start',at:start},{kind:'manual-pause',at:start+2*minute},
       {kind:'manual-resume-point',at:start+32*minute},{kind:'finish',at:start+35*minute}]);
    assert.equal(h.snapshot().wanted, false);
  });

  test(mode + ': GPS can join a manual journey without backdating or duplicating the entry', () => {
    const h = harness({ native });
    h.sample(start, 0);
    h.at(start + 2000);
    assert.equal(h.device.startManual(id), true);
    h.sample(start + 1000, 20); // Delayed pre-entry fix.
    h.sample(start + 4000, 20);
    h.sample(start + 10000, 20);
    assert.equal(h.snapshot().active.start, start + 2000);
    assert.equal(h.metrics().moving, 6000);
    assert.equal(h.snapshot().active.events.filter(e => e.kind === 'start' || e.kind === 'manual-start').length, 1);
    assert.equal(h.device.pauseManual(id), false);
    assert.equal(h.device.finish(id), false);
    h.sample(start + 12000, 0);
    h.sample(start + 14000, 0);
    h.at(start + 15000);
    assert.equal(h.device.pauseManual(id), true);
    const active = h.snapshot().active;
    assert.equal(active.segments.at(-1).start, start + 15000);
    assert.equal(active.segments.at(-1).category, 'break');
    assert.equal(h.metrics().work, 13000);
    // Old fix cannot rewrite a timestamp already marked manually.
    h.sample(start + 14000, 20);
    assert.equal(h.snapshot().active.segments.at(-1).start, start + 15000);
    h.at(start + 18000);
    assert.equal(h.device.resumeManual(id), true);
    h.at(start + 19000);
    assert.equal(h.device.finish(id), true);
    assert.equal(h.snapshot().wanted, false);
    h.sample(start + 25000, 20);
    h.sample(start + 32000, 20);
    assert.equal(h.snapshot().active, undefined);
  });

  test(mode + ': manual interval and work survive reopening without GPS', () => {
    const first = harness({ native });
    first.device.tracking(id, false);
    first.device.startManual(id);
    first.at(start + 10000);
    first.device.pauseManual(id);
    const saved = JSON.parse(first.storage.get('jornada-cloud-v1:' + id));
    const reopened = harness({ native, saved });
    reopened.device.tracking(id, false);
    reopened.at(start + 40000);
    assert.equal(reopened.metrics().work, 10000);
    assert.equal(reopened.metrics().rest, 30000);
    assert.equal(reopened.device.resumeManual(id), true);
    reopened.at(start + 50000);
    assert.equal(reopened.device.finish(id), true);
    const shift = reopened.snapshot().pending[0];
    assert.equal(shift.metrics.work, 20000);
    assert.equal(shift.metrics.rest, 30000);
  });

  test(mode + ': manual offline interval does not reset verified driving alert', () => {
    const h = harness({ native });
    h.device.startManual(id);
    h.sample(start + 1000, 20);
    h.sample(start + 7000, 20);
    h.sample(start + 9000, 0);
    h.device.tracking(id, false);
    h.at(start + 10000);
    assert.equal(h.device.pauseManual(id), true);
    h.at(start + 31 * minute);
    assert.equal(h.metrics().drive, 8000);
    assert.equal(h.metrics().reset, false);
    assert.equal(h.metrics().rest, 31 * minute - 10000);
  });
}

test('point controls and schedule calculator use unique identifiers', () => {
  const html = fs.readFileSync(path.join(__dirname, '../../dist/versao/index.html'), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['manualStart', 'break', 'resume', 'finish', 'gpsToggle', 'pointStatus', 'rest', 'restHours']) {
    assert.ok(ids.includes(id), 'missing ' + id);
  }
});

test('cached history is isolated by account, survives reopening and is removed on account deletion', () => {
  const h = harness();
  const rows = [{id:'saved',start:100,end:200,segments:[]}];
  assert.equal(h.device.cacheHistory(id,JSON.stringify(rows)),true);
  assert.equal(h.device.cacheHistory(id,'{}'),false);
  assert.equal(h.device.cacheHistory('other',JSON.stringify(rows)),false);
  h.device.close(id,false);
  h.device.openOwner('other');
  assert.equal(h.device.readHistory('other'),'[]');
  assert.equal(h.device.readHistory(id),'[]');
  h.device.close('other',false);
  h.device.openOwner(id);
  assert.deepEqual(JSON.parse(h.device.readHistory(id)),rows);
  h.device.close(id,true);
  h.device.openOwner(id);
  assert.equal(h.device.readHistory(id),'[]');
});

test('offline history cache reserves space by keeping recent records within a safe bound', () => {
  const h = harness();
  const rows = Array.from({length: 10}, (_, i) => ({id:'cached-'+i,start:100+i,end:200+i,extra:'x'.repeat(120000)}));
  assert.equal(h.device.cacheHistory(id,JSON.stringify(rows)),false);
  const cached=h.device.readHistory(id);
  assert.ok(cached.length<=500000);
  const parsed=JSON.parse(cached);
  assert.equal(parsed[0].id,'cached-9');
  assert.equal(parsed.length,4);
  assert.equal(h.device.startManual(id),true);
});
