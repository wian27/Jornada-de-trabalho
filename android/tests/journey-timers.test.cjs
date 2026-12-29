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
  if (native) window.AndroidJornadaNative = { startTracking: () => true, stopTracking() {}, drainFixes: () => "[]" };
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
    device, storage, context,
    metrics: () => JSON.parse(device.snapshot(id)).metrics,
    snapshot: () => JSON.parse(device.snapshot(id)),
    at: t => { timestamp = t; },
    sample(t, speed) {
      timestamp = t;
      vm.runInContext(`sample({timestamp: ${t}, coords:{speed:${speed}, accuracy:5, latitude:0, longitude:0}})`, context);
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
}
