// Offline mixing helpers used by the export.
// Adds the song at position rate * i + off (in samples) using a 32-point windowed sinc. Straight-line interpolation dulls the highs.
function addResampled(out, n, L, R, rate, off) {
  const ns = L.length, T = 32, H = T / 2, P = 512, tab = new Float32Array((P + 1) * T);
  if (rate === 1) off = Math.round(off); // no drift: whole samples (within 0.01 ms) keep the song bit-exact
  for (let p = 0; p <= P; p++) { let sum = 0; for (let k = 0; k < T; k++) { const x = k - (H - 1) - p / P, w = Math.cos(Math.PI * x / (T + 1)); const v = (Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w * w; tab[p * T + k] = v; sum += v; } for (let k = 0; k < T; k++) tab[p * T + k] /= sum; }
  for (let i = 0; i < n; i++) {
    const pos = rate * i + off, k0 = Math.floor(pos); if (k0 < 0) continue; if (k0 >= ns) break;
    if (rate === 1) { out[2 * i] += L[k0]; out[2 * i + 1] += R[k0]; continue; }
    const q = Math.round((pos - k0) * P) * T; let l = 0, r = 0;
    for (let k = 0, s = k0 - H + 1; k < T; k++, s++) if (s >= 0 && s < ns) { const g = tab[q + k]; l += L[s] * g; r += R[s] * g; }
    out[2 * i] += l; out[2 * i + 1] += r;
  }
}
// Look-ahead limiter: turns down only the moments that would clip, instead of making the whole video quieter.
// Mixes more than 6 dB over are first brought down evenly so the limiter never has to work harder than that.
function limit(out, peak, sr) {
  const ceil = 0.97; if (peak <= ceil) return 1;
  const n = out.length >> 1, pre = Math.min(1, 2 * ceil / peak), LA = Math.round(0.005 * sr), rel = 1 - Math.exp(-1 / (0.1 * sr));
  const need = new Float32Array(n); for (let i = 0; i < n; i++) { const a = Math.max(Math.abs(out[2 * i]), Math.abs(out[2 * i + 1])) * pre; need[i] = a > ceil ? ceil / a : 1; }
  // sliding minimum over the next LA samples, release, then a moving average of the same length as a smooth attack
  const q = new Int32Array(n); let h = 0, t = 0, g = 1, sum = LA; const hist = new Float32Array(LA).fill(1);
  for (let i = -LA + 1; i < n; i++) {
    const j = i + LA - 1; if (j < n) { while (t > h && need[q[t - 1]] >= need[j]) t--; q[t++] = j; }
    while (h < t && q[h] < i) h++;
    const m = h < t ? need[q[h]] : 1; g = m < g ? m : g + (m - g) * rel;
    const hi = (i + LA) % LA; sum += g - hist[hi]; hist[hi] = g;
    if (i >= 0) { const v = pre * Math.min(sum / LA, need[i]); out[2 * i] *= v; out[2 * i + 1] *= v; }
  }
  return pre;
}
