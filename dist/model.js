export const GPS_GAP = 25_000;
const MAX_ACCURACY = 35;
const MOVING_SPEED = 8 / 3.6;
const STOPPED_SPEED = 3 / 3.6;
const CONFIRM = { moving: 6_000, stopped: 20_000 };

export function tracker() {
  return { previous: null, anchor: null, candidate: null, state: null };
}

function distance(a, b) {
  const rad = Math.PI / 180;
  const latitude = (b.latitude - a.latitude) * rad;
  const longitude = (b.longitude - a.longitude) * rad;
  const square = Math.sin(latitude / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(longitude / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, square)));
}

export function observe(sensor, point) {
  if (!Number.isFinite(point.accuracy) || point.accuracy > MAX_ACCURACY) return null;
  const previous = sensor.previous;
  if (previous && point.time <= previous.time) return null;
  if (previous && point.time - previous.time > GPS_GAP) Object.assign(sensor, tracker());
  sensor.previous = point;
  let speed = point.speed;
  if (!(Number.isFinite(speed) && speed >= 0)) {
    if (!sensor.anchor) sensor.anchor = point;
    const elapsed = point.time - sensor.anchor.time;
    if (elapsed < 5_000) return null;
    const precision = Math.max(point.accuracy, sensor.anchor.accuracy);
    const delta = distance(sensor.anchor, point);
    speed = delta <= precision ? 0 : (delta - precision) / (elapsed / 1000);
    sensor.anchor = point;
  }
  const state = speed >= MOVING_SPEED ? "moving" : speed <= STOPPED_SPEED ? "stopped" : null;
  if (!state || state === sensor.state) {
    sensor.candidate = null;
    return null;
  }
  if (sensor.candidate?.state !== state) sensor.candidate = { state, time: point.time };
  if (point.time - sensor.candidate.time < CONFIRM[state]) return null;
  const transition = sensor.candidate;
  sensor.state = state;
  sensor.candidate = null;
  return transition;
}

export function switchSegment(shift, type, at) {
  const last = shift.segments.at(-1);
  if (last?.type === type) return;
  if (last) {
    at = Math.max(last.start, at);
    last.end = at;
    if (last.start === last.end) shift.segments.pop();
  }
  shift.segments.push({ type, start: at, end: null });
}

export function totals(shift, now) {
  const counts = { moving: 0, stopped: 0, work: 0, gap: 0, pending: 0 };
  for (const item of shift?.segments ?? []) {
    const length = Math.max(0, (item.end ?? now) - item.start);
    counts[item.type] += length;
    if (item.type === "moving" || item.category === "work") counts.work += length;
    if (item.type === "stopped" && !item.category) counts.pending += length;
  }
  return counts;
}
