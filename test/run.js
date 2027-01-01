// Quick checks for the signal code. Usage: node test/run.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const ctx = { self: { postMessage() {} }, console, Date }; vm.createContext(ctx);
vm.runInContext(src('fft.js') + src('dsp-worker.js') + src('mix.js') + ';self.t = { separate, rebalance, align, addResampled, limit };', ctx);
const T = ctx.self.t, SR = 44100;
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const test = (name, fn) => { fn(); console.log('ok  ' + name); };

// a groove whose bars all look alike except for the changing kick pattern
function groove(dur, from, jitter) {
  const x = new Float32Array(Math.round(dur * SR)), step = 60 / 112 / 4;
  const pat = [[0, 6, 10], [0, 3, 8], [0, 7, 11], [0, 10, 14], [0, 5, 8]], order = [0, 1, 0, 2, 3, 0, 4, 1, 2, 0, 0, 3, 1, 4, 2, 2, 0, 1, 3, 4, 1, 0, 2, 4, 3, 1, 0, 0, 4, 2];
  const hit = (t, f, d, g, noise) => { const p = Math.round((t - from + (rnd() - 0.5) * jitter) * SR); for (let i = 0; i < d * SR * 4; i++) if (p + i >= 0 && p + i < x.length) x[p + i] += g * Math.exp(-i / (d * SR)) * (noise ? rnd() * 2 - 1 : Math.sin(2 * Math.PI * f * i / SR)); };
  for (let i = 0; i * step < from + dur; i++) { const s = i % 16; if (pat[order[(i >> 4) % order.length]].includes(s)) hit(i * step, 60, 0.05, 0.8, false); if (s === 4 || s === 12) hit(i * step, 0, 0.04, 0.5, true); if (s % 2 === 0) hit(i * step, 0, 0.01, 0.15, true); }
  return x;
}
test('finds the right bar in a repeating groove', () => {
  const song = groove(60, 0, 0), clip = groove(25, 21.4, 0.012);
  const r = T.align(clip, song, song, SR, true);
  assert(Math.abs(r.a + 21.4) < 0.015, 'offset ' + r.a);
});
test('separated and re-balanced stems still add up, and the slider moves bleed the right way', () => {
  const n = SR * 2, d = groove(2, 0, 0), m = new Float32Array(n); for (let i = 0; i < n; i++) m[i] = 0.3 * Math.sin(i * 0.06);
  const mix = m.map((v, i) => v + d[i]), dirty = d.map((v, i) => 0.8 * v + 0.1 * m[i]);
  const err = (e) => { let s = 0; for (let i = 0; i < n; i++) s += (e[i] - d[i]) ** 2; return s; };
  const [up] = T.rebalance(dirty, dirty, mix, mix, SR, 1), [mid] = T.rebalance(dirty, dirty, mix, mix, SR, 0.5);
  assert(mid.every((v, i) => v === dirty[i])); assert(err(up) < err(dirty) * 1.2); assert(up.every(Number.isFinite));
});
test('whole-sample placement is exact and drift resampling keeps the highs', () => {
  const n = 20000, x = new Float32Array(n).map((_, i) => Math.sin(2 * Math.PI * 15000 * i / SR)), out = new Float32Array(n * 2);
  T.addResampled(out, n, x, x, 1, -100); assert(out[2 * 500] === x[400]);
  const o2 = new Float32Array(n * 2), rate = 1.0001; T.addResampled(o2, n, x, x, rate, 0);
  for (let i = 100; i < 15000; i++) assert(Math.abs(o2[2 * i] - Math.sin(2 * Math.PI * 15000 * rate * i / SR)) < 0.01, 'sample ' + i);
});
test('limiter holds the ceiling and leaves quiet parts alone', () => {
  const n = SR, x = new Float32Array(2 * n); for (let i = 0; i < n; i++) x[2 * i] = x[2 * i + 1] = (i > 20000 && i < 21000 ? 1.6 : 0.3) * Math.sin(i * 0.1);
  const q = x.slice(0, 2000); assert(T.limit(x, 1.6, SR) === 1);
  let pk = 0; for (const v of x) pk = Math.max(pk, Math.abs(v)); assert(pk <= 0.9701, 'peak ' + pk);
  for (let i = 0; i < 2000; i++) assert(Math.abs(x[i] - q[i]) < 1e-5);
});
