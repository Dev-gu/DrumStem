const progress = (p, label) => self.postMessage({ type: 'progress', p, label });

// Running median along a strided sequence, zero padded at the ends. O(n*k) with tiny constants.
function medfilt(src, off, stride, n, k, dst, win) {
  const h = k >> 1;
  let m = 0;
  for (let p = -h; p <= h; p++) {
    const v = (p >= 0 && p < n) ? src[off + p * stride] : 0;
    let j = m++; while (j > 0 && win[j - 1] > v) { win[j] = win[j - 1]; j--; } win[j] = v;
  }
  for (let i = 0; i < n; i++) {
    dst[off + i * stride] = win[h];
    const po = i - h, pi = i + h + 1;
    const vo = (po >= 0 && po < n) ? src[off + po * stride] : 0;
    const vi = (pi >= 0 && pi < n) ? src[off + pi * stride] : 0;
    if (vo === vi) continue;
    let lo = 0, hi = k - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (win[mid] < vo) lo = mid + 1; else hi = mid; }
    let idx = lo;
    if (vi > vo) { while (idx < k - 1 && win[idx + 1] < vi) { win[idx] = win[idx + 1]; idx++; } }
    else { while (idx > 0 && win[idx - 1] > vi) { win[idx] = win[idx - 1]; idx--; } }
    win[idx] = vi;
  }
}

// One harmonic/percussive masking pass over a stereo signal.
// Stereo trick: L goes in the real part, R in the imaginary part of one complex FFT.
// The mask is real and symmetric, so masking the packed spectrum masks both channels.
function hpssPass(L, R, N, K, maskFn, p0, p1, label) {
  const { kT, kF, kTlo, kFlo, fcut, sr } = K;
  const hop = N >> 2, len = L.length, nb = (N >> 1) + 1, PAD = 3;
  const F = Math.ceil(len / hop) + PAD;
  const w = new Float64Array(N);
  for (let n = 0; n < N; n++) w[n] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * n / N));
  const outL = new Float32Array(len), outR = new Float32Array(len);
  const fft = new FFT(N), re = fft.re, im = fft.im;
  const kcut = Math.min(nb, Math.round(fcut / sr * N));
  const h = Math.max(kT, kTlo) >> 1, B = 256, maxNF = B + 2 * h;
  const mags = new Float32Array(maxNF * nb), H = new Float32Array(maxNF * nb), P = new Float32Array(maxNF * nb);
  const zr = new Float32Array(B * N), zi = new Float32Array(B * N);
  const winT = new Float64Array(Math.max(kT, kTlo)), winF = new Float64Array(Math.max(kF, kFlo)), Plo = new Float32Array(nb);
  const nlo = Math.min(nb, kcut + kFlo);
  const scale = 0.5, Nm = N - 1, half = N >> 1;
  let lastPost = 0;
  for (let b0 = 0; b0 < F; b0 += B) {
    const b1 = Math.min(F, b0 + B), f0 = Math.max(0, b0 - h), f1 = Math.min(F, b1 + h), nf = f1 - f0;
    for (let f = f0; f < f1; f++) {
      const s0 = (f - PAD) * hop;
      if (s0 >= 0 && s0 + N <= len) { for (let n = 0; n < N; n++) { re[n] = L[s0 + n] * w[n]; im[n] = R[s0 + n] * w[n]; } }
      else { for (let n = 0; n < N; n++) { const s = s0 + n; if (s >= 0 && s < len) { re[n] = L[s] * w[n]; im[n] = R[s] * w[n]; } else { re[n] = 0; im[n] = 0; } } }
      fft.run(false);
      const row = (f - f0) * nb;
      for (let k = 0; k < nb; k++) {
        const j = (N - k) & Nm, a = re[k], bb = im[k], c = re[j], d = im[j];
        const s1 = a + c, s2 = bb - d, s3 = a - c, s4 = bb + d;
        mags[row + k] = 0.5 * (Math.sqrt(s1 * s1 + s2 * s2) + Math.sqrt(s3 * s3 + s4 * s4));
      }
      if (f >= b0 && f < b1) { const o = (f - b0) * N; for (let n = 0; n < N; n++) { zr[o + n] = re[n]; zi[o + n] = im[n]; } }
    }
    for (let k = 0; k < nb; k++) medfilt(mags, k, nb, nf, k < kcut ? kTlo : kT, H, winT);
    for (let f = b0; f < b1; f++) {
      const row = (f - f0) * nb;
      medfilt(mags, row, 1, nb, kF, P, winF);
      if (kcut > 0) { medfilt(mags.subarray(row, row + nlo), 0, 1, nlo, kFlo, Plo, winF); for (let k = 0; k < kcut; k++) P[row + k] = Plo[k]; }
    }
    for (let f = b0; f < b1; f++) {
      const row = (f - f0) * nb, o = (f - b0) * N;
      for (let n = 0; n < N; n++) { re[n] = zr[o + n]; im[n] = zi[o + n]; }
      for (let k = 0; k < nb; k++) {
        const m = maskFn(H[row + k], P[row + k]);
        re[k] *= m; im[k] *= m;
        if (k > 0 && k < half) { const j = N - k; re[j] *= m; im[j] *= m; }
      }
      fft.run(true);
      const s0 = (f - PAD) * hop;
      for (let n = 0; n < N; n++) { const s = s0 + n; if (s >= 0 && s < len) { const g = w[n] * scale; outL[s] += re[n] * g; outR[s] += im[n] * g; } }
    }
    const now = Date.now();
    if (now - lastPost > 120) { lastPost = now; progress(p0 + (p1 - p0) * (b1 / F), label); }
  }
  return [outL, outR];
}

function separate(L, R, sr, aggr) {
  // aggr 0..1. Stage 1 strips clearly tonal content with a long window;
  // stage 2 picks percussive energy out of what is left with a short window.
  const b1 = 0.7 + 0.8 * aggr;          // >1 sends more to stage 2
  const b2 = 2.0 - 1.3 * aggr;          // <1 calls more energy "drums"
  const scaleN = sr > 60000 ? 2 : 1;
  const N1 = 4096 * scaleN, N2 = 1024 * scaleN;
  const eps = 1e-12;
  const [rL, rR] = hpssPass(L, R, N1, { kT: 17, kF: 17, kTlo: 31, kFlo: 7, fcut: 250, sr }, (H, P) => { const p = b1 * P; const pp = p * p; return pp / (H * H + pp + eps); }, 0, 0.45, 'Separating: removing tonal parts');
  const [dL, dR] = hpssPass(rL, rR, N2, { kT: 17, kF: 17, kTlo: 41, kFlo: 3, fcut: 300, sr }, (H, P) => { const h = b2 * H; const pp = P * P; return pp / (pp + h * h + eps); }, 0.45, 1, 'Separating: isolating drum hits');
  return [dL, dR];
}

// "Drum removal" slider for stems that came from the AI model. p says how drum-like each time/frequency cell is.
// Above the middle, drum bleed left in the music moves to the drum stem; below it, music caught in the drum stem moves back.
// The two stems always add up to the original song.
function rebalance(DL, DR, XL, XR, sr, aggr) {
  const up = Math.max(0, aggr - 0.5) * 2, down = Math.max(0, 0.5 - aggr) * 2, len = DL.length, N = 2048, hop = 512, F = Math.ceil(len / hop) + 3;
  if (!up && !down) return [DL, DR];
  const a = new FFT(N), b = new FFT(N), oL = new Float32Array(len), oR = new Float32Array(len), w = new Float64Array(N);
  for (let n = 0; n < N; n++) w[n] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * n / N));
  for (let f = 0; f < F; f++) {
    const s0 = (f - 3) * hop;
    for (let n = 0; n < N; n++) { const s = s0 + n, ok = s >= 0 && s < len; a.re[n] = ok ? DL[s] * w[n] : 0; a.im[n] = ok ? DR[s] * w[n] : 0; b.re[n] = ok ? (XL[s] - DL[s]) * w[n] : 0; b.im[n] = ok ? (XR[s] - DR[s]) * w[n] : 0; }
    a.run(false); b.run(false);
    for (let k = 0; k <= N / 2; k++) {
      const j = (N - k) & (N - 1), pd = a.re[k] * a.re[k] + a.im[k] * a.im[k] + a.re[j] * a.re[j] + a.im[j] * a.im[j], po = b.re[k] * b.re[k] + b.im[k] * b.im[k] + b.re[j] * b.re[j] + b.im[j] * b.im[j];
      const p = pd / (pd + po + 1e-12), u = up * p, v = 1 - down * (1 - p);
      a.re[k] = v * a.re[k] + u * b.re[k]; a.im[k] = v * a.im[k] + u * b.im[k];
      if (j !== k) { a.re[j] = v * a.re[j] + u * b.re[j]; a.im[j] = v * a.im[j] + u * b.im[j]; }
    }
    a.run(true);
    for (let n = 0; n < N; n++) { const s = s0 + n; if (s >= 0 && s < len) { oL[s] += a.re[n] * w[n] * 0.5; oR[s] += a.im[n] * w[n] * 0.5; } }
    if ((f & 511) === 0) progress(f / F, 'Applying drum removal strength');
  }
  return [oL, oR];
}

// Multi-band onset (transient) envelopes: log-compressed spectral flux per band
// (low = kick, mid = snare/toms, high = hats/cymbals), local mean removed, half-wave rectified.
const BANDS = [[30, 160], [160, 3000], [3000, 16000]];
function onsetBands(x, sr, hop, N) {
  if (x.length < N + hop) { const y = new Float32Array(N + hop); y.set(x); x = y; }
  const F = Math.floor((x.length - N) / hop) + 1, nB = BANDS.length;
  const raw = BANDS.map(() => new Float32Array(F));
  const fft = new FFT(N), re = fft.re, im = fft.im, nb = (N >> 1) + 1, Nm = N - 1;
  const w = new Float64Array(N); for (let n = 0; n < N; n++) w[n] = 0.5 - 0.5 * Math.cos(2 * Math.PI * n / N);
  const edges = BANDS.map(([lo, hi]) => [Math.max(1, Math.round(lo / sr * N)), Math.min(nb, Math.round(hi / sr * N))]);
  const kmax = edges[nB - 1][1];
  const g = 400 / N;
  let prev = new Float32Array(nb), cur = new Float32Array(nb), cur2 = new Float32Array(nb);
  const flux = (A, B, f) => { for (let q = 0; q < nB; q++) { const [k0, k1] = edges[q]; let fl = 0; for (let k = k0; k < k1; k++) { const dd = A[k] - B[k]; if (dd > 0) fl += dd; } raw[q][f] = fl / (k1 - k0); } };
  for (let f = 0; f < F; f += 2) {
    const s0 = f * hop, s1 = (f + 1) * hop, two = f + 1 < F;
    for (let n = 0; n < N; n++) { re[n] = x[s0 + n] * w[n]; im[n] = two ? x[s1 + n] * w[n] : 0; }
    fft.run(false);
    for (let k = 0; k < kmax; k++) {
      const j = (N - k) & Nm, a = re[k], b = im[k], c = re[j], d = im[j];
      const s1r = a + c, s1i = b - d, s2r = b + d, s2i = c - a;
      cur[k] = Math.log1p(g * 0.5 * Math.sqrt(s1r * s1r + s1i * s1i));
      cur2[k] = Math.log1p(g * 0.5 * Math.sqrt(s2r * s2r + s2i * s2i));
    }
    flux(cur, prev, f);
    if (two) { flux(cur2, cur, f + 1); const t = prev; prev = cur2; cur2 = t; }
    else { const t = prev; prev = cur; cur = t; }
  }
  const W = Math.max(1, Math.round(0.15 * sr / hop));
  return raw.map((env) => {
    env[0] = 0;
    const cs = new Float64Array(F + 1); for (let i = 0; i < F; i++) cs[i + 1] = cs[i] + env[i];
    const out = new Float32Array(F);
    for (let i = 0; i < F; i++) { const a = Math.max(0, i - W), b = Math.min(F, i + W + 1); const v = env[i] - (cs[b] - cs[a]) / (b - a); out[i] = v > 0 ? v : 0; }
    return out;
  });
}
function sumBands(bands) { const o = new Float32Array(bands[0].length); bands.forEach((b) => { const s = 1 / (pct(b, 0.99) || 1); for (let i = 0; i < o.length; i++) o[i] += b[i] * s; }); return o; }
function pct(a, q) { const step = Math.max(1, Math.floor(a.length / 20000)); const t = []; for (let i = 0; i < a.length; i += step) t.push(a[i]); t.sort((x, y) => x - y); return t[Math.floor((t.length - 1) * q)]; }

function znorm(a) {
  let m = 0; for (let i = 0; i < a.length; i++) m += a[i]; m /= a.length || 1;
  let v = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - m; v += d * d; }
  const s = Math.sqrt(v / (a.length || 1)) || 1;
  const o = new Float32Array(a.length); for (let i = 0; i < a.length; i++) o[i] = (a[i] - m) / s;
  return o;
}

// Summed cross-correlation over bands: c[lag] = sum_b sum_n A_b[n] B_b[n-lag]
function xcorrBands(As, Bs) {
  const na = As[0].length, nb = Bs[0].length; let M = 1; while (M < na + nb) M <<= 1;
  const fa = new FFT(M), accR = new Float64Array(M), accI = new Float64Array(M);
  for (let q = 0; q < As.length; q++) {
    // pack A in real, B in imaginary part; split spectra afterwards
    fa.re.fill(0); fa.im.fill(0); fa.re.set(As[q]); fa.im.set(Bs[q]); fa.run(false);
    const re = fa.re, im = fa.im;
    for (let k = 0; k < M; k++) {
      const j = (M - k) & (M - 1), a = re[k], b = im[k], c = re[j], d = im[j];
      const xr = 0.5 * (a + c), xi = 0.5 * (b - d);      // A spectrum
      const yr = 0.5 * (b + d), yi = 0.5 * (c - a);      // B spectrum
      accR[k] += xr * yr + xi * yi; accI[k] += xi * yr - xr * yi; // A * conj(B)
    }
  }
  fa.re.set(accR); fa.im.set(accI); fa.run(true);
  const c = fa.re.slice();
  return (lag) => c[((lag % M) + M) % M];
}

// ---- Coarse search: which bar are we in? ----
// A repeating groove matches itself one bar away almost as well as at the right place. What tells the bars
// apart is which hits are there at all (fills, pattern changes), so these features use many bands, normalise
// each band by its own level, and saturate loud hits so a few big ones cannot outvote the pattern.
const C_HOP = 512, C_N = 2048, C_BANDS = 24;
function bandFlux(x, sr) {
  const N = C_N, hop = C_HOP, nB = C_BANDS;
  if (x.length < N + hop) { const y = new Float32Array(N + hop); y.set(x); x = y; }
  const F = Math.floor((x.length - N) / hop) + 1, fft = new FFT(N), re = fft.re, im = fft.im;
  const w = new Float64Array(N); for (let n = 0; n < N; n++) w[n] = 0.5 - 0.5 * Math.cos(2 * Math.PI * n / N);
  const edge = []; for (let b = 0; b <= nB; b++) edge.push(40 * Math.pow(14000 / 40, b / nB) * N / sr);
  const bands = edge.slice(0, nB).map(() => new Float32Array(F));
  for (let f = 0; f < F; f++) {
    const s = f * hop; for (let n = 0; n < N; n++) { re[n] = x[s + n] * w[n]; im[n] = 0; }
    fft.run(false);
    for (let b = 0; b < nB; b++) { const k0 = Math.floor(edge[b]), k1 = Math.max(k0 + 1, Math.floor(edge[b + 1])); let m = 0; for (let k = k0; k < k1; k++) m += Math.sqrt(re[k] * re[k] + im[k] * im[k]); bands[b][f] = m / (k1 - k0); }
  }
  const W = Math.round(0.3 * sr / hop), cs = new Float64Array(F + 1);
  return bands.map((e) => {
    const floor = 1e-3 * pct(e, 0.9) + 1e-9, o = new Float32Array(F);
    let prev = Math.log(e[0] + floor);
    for (let i = 1; i < F; i++) { const v = Math.log(e[i] + floor); o[i] = Math.max(0, v - prev); prev = v; }
    for (let i = 0; i < F; i++) cs[i + 1] = cs[i] + o[i];
    for (let i = 0; i < F; i++) { const a = Math.max(0, i - W), b = Math.min(F, i + W + 1); o[i] = Math.max(0, o[i] - (cs[b] - cs[a]) / (b - a)); }
    return o;
  });
}
// Two views of the same features: "sharp" (precise timing) and "soft" (tolerates a drummer's loose timing).
function shape(bands, soft) {
  const g = [0.0111, 0.1353, 0.6065, 1, 0.6065, 0.1353, 0.0111];
  return bands.map((e, b) => { // kick bands count a little more: the kick pattern changes most from bar to bar
    const top = pct(e, 0.98) + 1e-9, bw = b < 7 ? 1.4 : 1, F = e.length, o = new Float32Array(F);
    for (let i = 0; i < F; i++) { const v = Math.min(1, e[i] / top); o[i] = soft ? v : Math.sqrt(v); }
    if (!soft) return znorm(o).map((v) => v * bw);
    const s = new Float32Array(F);
    for (let i = 0; i < F; i++) { let v = 0; for (let q = -3; q <= 3; q++) { const j = i + q; if (j >= 0 && j < F) v += g[q + 3] * o[j]; } s[i] = v; }
    return znorm(s).map((v) => v * bw);
  });
}
// Correlation over all lags, divided by sqrt(overlap) so long overlaps are not favoured for their length alone, as z-scores.
function lagScores(As, Bs, lo, hi) {
  const get = xcorrBands(As, Bs), na = As[0].length, nb = Bs[0].length, n = hi - lo + 1, z = new Float64Array(n);
  let m = 0, v = 0;
  for (let i = 0; i < n; i++) { const l = lo + i; z[i] = get(l) / Math.sqrt(Math.min(na, nb + l) - Math.max(0, l)); m += z[i]; }
  m /= n; for (let i = 0; i < n; i++) v += (z[i] - m) * (z[i] - m);
  const sd = Math.sqrt(v / n) || 1; for (let i = 0; i < n; i++) z[i] = (z[i] - m) / sd;
  return z;
}
function topPeaks(z, lo, ex, count) {
  const idx = []; for (let i = 0; i < z.length; i++) if (z[i] > 0 && (i === 0 || z[i] > z[i - 1]) && (i === z.length - 1 || z[i] >= z[i + 1])) idx.push(i);
  idx.sort((a, b) => z[b] - z[a]); const out = [];
  for (const i of idx) { if (out.every((p) => Math.abs(p.i - i) > ex)) out.push({ i, lag: lo + i, z: z[i] }); if (out.length >= count) break; }
  return out;
}
const energy = (x) => { let e = 0; for (let i = 0; i < x.length; i++) e += x[i] * x[i]; return e / (x.length || 1); };

// v = the video's audio, dr = song drums, mx = full song. All mono.
function coarse(v, dr, mx, sr) {
  const rest = new Float32Array(mx.length); for (let i = 0; i < mx.length; i++) rest[i] = mx[i] - dr[i];
  const hasDrums = energy(dr) > 1e-3 * energy(mx);
  progress(0.05, 'Aligning: finding hits in the video audio'); const fV = bandFlux(v, sr), sV = shape(fV, false);
  progress(0.25, 'Aligning: finding hits in the song');
  const fD = hasDrums ? bandFlux(dr, sr) : null, fR = bandFlux(hasDrums ? rest : mx, sr);
  const na = fV[0].length, nb = fR[0].length, minOv = Math.max(1, Math.min(Math.round(8 * sr / C_HOP), Math.floor(0.5 * Math.min(na, nb))));
  const lo = -(nb - minOv), hi = na - minOv, ex = Math.round(0.25 * sr / C_HOP);
  progress(0.45, 'Aligning: comparing every possible position');
  const zR = lagScores(sV, shape(fR, false), lo, hi), pR = topPeaks(zR, lo, ex, 2);
  // the rest of the song (vocals, guitars…) only counts when it is clearly audible in the video, i.e. one position stands out
  const clear = pR.length > 1 ? pR[0].z / pR[1].z : pR.length ? 2 : 0;
  const wR = !hasDrums ? 1 : energy(rest) < 1e-3 * energy(mx) ? 0 : Math.max(0, Math.min(1, (clear - 1.15) / 0.25));
  let z = new Float64Array(zR.length);
  if (hasDrums) { const a = lagScores(sV, shape(fD, false), lo, hi), b = lagScores(shape(fV, true), shape(fD, true), lo, hi); for (let i = 0; i < z.length; i++) z[i] = 0.5 * (a[i] + b[i]); }
  for (let i = 0; i < z.length; i++) z[i] += wR * zR[i];
  return { cands: topPeaks(z, lo, ex, 4).map((p) => ({ lag: p.lag * C_HOP / sr, z: p.z, score: p.z })), method: !hasDrums ? 'mix' : wR > 0.5 ? 'both' : 'drums' };
}

function localPeak(As, Bs, lo, hi, lagC, D) {
  let best = -Infinity, bl = 0; const vals = new Float64Array(2 * D + 1), nb = Bs[0].length;
  for (let q = -D; q <= D; q++) {
    const lag = lagC + q; let s = 0, ea = 0, eb = 0;
    const n0 = Math.max(lo, lag), n1 = Math.min(hi, nb + lag);
    for (let k = 0; k < As.length; k++) { const A = As[k], B = Bs[k]; for (let n = n0; n < n1; n++) { const a = A[n], b = B[n - lag]; s += a * b; ea += a * a; eb += b * b; } }
    const r = (ea > 0 && eb > 0) ? s / Math.sqrt(ea * eb) : 0;
    vals[q + D] = r; if (r > best) { best = r; bl = q; }
  }
  if (bl === -D || bl === D) return null;
  const ym = vals[bl + D - 1], y0 = vals[bl + D], yp = vals[bl + D + 1], den = ym - 2 * y0 + yp;
  const d = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (ym - yp) / den)) : 0;
  return { lag: lagC + bl + d, r: best };
}

// Refine one candidate lag with short windows across the overlap and fit offset + drift.
function refine(As, Bs, cand, hopSec, wantDrift) {
  const na = As[0].length, nb = Bs[0].length;
  const W = Math.round(8 / hopSec), step = Math.round(4 / hopSec), D = Math.round(0.1 / hopSec);
  const lagC = Math.round(cand.lag);
  const startN = Math.max(0, lagC), endN = Math.min(na, nb + lagC);
  const windows = [];
  const Wuse = Math.min(W, Math.max(Math.round(3 / hopSec), endN - startN));
  for (let n = startN; n + Wuse <= endN; n += step) {
    const pk = localPeak(As, Bs, n, n + Wuse, lagC, D);
    if (pk && pk.r > 0.1) windows.push({ t: (n + Wuse / 2) * hopSec, lag: pk.lag * hopSec, r: pk.r });
  }
  let a = cand.lag * hopSec, b = 0, rms = 0, used = 0, meanR = 0;
  if (windows.length >= 2) {
    let keep = windows.map(() => true);
    const fit = (withSlope) => {
      let sw = 0, st = 0, sl = 0, stt = 0, stl = 0;
      windows.forEach((w, i) => { if (!keep[i]) return; const wt = w.r * w.r; sw += wt; st += wt * w.t; sl += wt * w.lag; stt += wt * w.t * w.t; stl += wt * w.t * w.lag; });
      if (!withSlope || sw === 0) return { a: sl / sw, b: 0 };
      const den = sw * stt - st * st; if (Math.abs(den) < 1e-9) return { a: sl / sw, b: 0 };
      const bb = (sw * stl - st * sl) / den; return { a: (sl - bb * st) / sw, b: bb };
    };
    let f = fit(wantDrift);
    for (let it = 0; it < 3; it++) {
      const k2 = windows.map((w) => Math.abs(w.lag - (f.a + f.b * w.t)) < 0.008);
      if (k2.filter(Boolean).length < 2) break;
      keep = k2; f = fit(wantDrift);
    }
    const kept = windows.filter((_, i) => keep[i]);
    const span = kept.length ? kept[kept.length - 1].t - kept[0].t : 0;
    if (wantDrift) {
      // keep the slope only when it stands clear of the scatter; a drummer's loose timing must not read as clock drift
      let sw = 0, st = 0, stt = 0, se = 0;
      kept.forEach((w) => { const d = w.lag - (f.a + f.b * w.t); sw++; st += w.t; stt += w.t * w.t; se += d * d; });
      const sxx = stt - st * st / Math.max(1, sw), sb = Math.sqrt(se / Math.max(1, sw - 2) / Math.max(1e-9, sxx)) * 1.5; // windows overlap by half
      if (kept.length < 5 || span < 20 || Math.abs(f.b) > 0.01 || Math.abs(f.b) < 3 * sb) f = fit(false);
    }
    a = f.a; b = f.b; used = kept.length;
    let se = 0; kept.forEach((w) => { const d = w.lag - (a + b * w.t); se += d * d; meanR += w.r; }); rms = Math.sqrt(se / Math.max(1, kept.length)); meanR /= Math.max(1, kept.length);
    windows.forEach((w, i) => w.used = keep[i]);
  }
  return { a, b, z: cand.z, score: cand.score, windows, used, nWin: windows.length, rms, meanR };
}

function align(v, dr, mx, sr, wantDrift) {
  const hop = 128, N = 1024, hopSec = hop / sr;
  const { cands, method } = coarse(v, dr, mx, sr), ref = method === 'mix' ? mx : dr;
  progress(0.6, 'Aligning: measuring hits precisely');
  const bV = onsetBands(v, sr, hop, N);
  progress(0.75, 'Aligning: measuring hits precisely');
  const bD = onsetBands(ref, sr, hop, N);
  const zV = bV.map(znorm), zD = bD.map(znorm);
  progress(0.9, 'Aligning: refining and checking drift');
  const models = cands.map((c) => refine(zV, zD, { lag: c.lag / hopSec, z: c.z, score: c.score }, hopSec, wantDrift));
  const top = models[0] || { a: 0, b: 0, z: 0, score: 1, windows: [], used: 0, nWin: 0, rms: 0 };
  models.forEach((m) => m.rel = m.score / (top.score || 1));
  const ratio = models[1] ? 1 / Math.max(1e-6, models[1].rel) : 9;
  return Object.assign({}, top, { ratio, method, hop, envV: sumBands(bV), envD: sumBands(bD),
    candidates: models.map((m) => ({ a: m.a, b: m.b, rel: m.rel, z: m.z, used: m.used, nWin: m.nWin, rms: m.rms, windows: m.windows })) });
}

self.onmessage = (e) => {
  const d = e.data;
  try {
    if (d.type === 'separate') {
      const [dL, dR] = separate(d.L, d.R, d.sr, d.aggr);
      self.postMessage({ type: 'done', dL, dR }, [dL.buffer, dR.buffer]);
    } else if (d.type === 'rebalance') {
      const [dL, dR] = rebalance(d.L, d.R, d.XL, d.XR, d.sr, d.aggr);
      self.postMessage({ type: 'done', dL, dR }, [dL.buffer, dR.buffer]);
    } else if (d.type === 'align') {
      const r = align(d.v, d.d, d.m, d.sr, d.drift);
      self.postMessage({ type: 'done', result: r }, [r.envV.buffer, r.envD.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.stack) || err) });
  }
};
