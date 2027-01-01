// AI drum separation worker worker. The ONNX Runtime bundle is placed in front of this file at load time and
// exposes `ort`. One worker handles one model; the page hands it fixed-size slices of the song and gets the drums back.
// Model input: STFT of both channels, shape [1, 4 (L re, L im, R re, R im), 2048 bins, frames].
const N = 4096, HOP = 1024, BINS = 2048;
let session = null, FR = 0, WLEN = 0, win = null, env = null, fft = null;

self.onmessage = async (e) => {
  const d = e.data;
  try {
    if (d.type === 'init') {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmBinary = d.wasm;
      ort.env.logLevel = 'error';
      session = await ort.InferenceSession.create(new Uint8Array(d.model), { executionProviders: [d.provider], graphOptimizationLevel: 'all' });
      FR = d.frames; WLEN = HOP * (FR - 1) + N; fft = new FFT(N);
      win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
      env = new Float64Array(WLEN); for (let f = 0; f < FR; f++) for (let i = 0; i < N; i++) env[f * HOP + i] += win[i] * win[i];
      self.postMessage({ type: 'ready' });
    } else if (d.type === 'run') {
      const [L, R] = await run(d.L, d.R);
      self.postMessage({ type: 'chunk', id: d.id, L, R }, [L.buffer, R.buffer]);
    }
  } catch (err) { self.postMessage({ type: 'error', message: String((err && err.message) || err) }); }
};

// L, R hold WLEN samples. The first and last N samples only give the model context; the middle part is returned.
async function run(L, R) {
  const re = fft.re, im = fft.im, x = new Float32Array(4 * BINS * FR), C = BINS * FR;
  for (let f = 0; f < FR; f++) {
    const s = f * HOP; for (let i = 0; i < N; i++) { re[i] = L[s + i] * win[i]; im[i] = R[s + i] * win[i]; }
    fft.run(false); // L in the real part, R in the imaginary part of one FFT
    for (let k = 0; k < BINS; k++) {
      const j = (N - k) & (N - 1), a = re[k], b = im[k], c = re[j], g = im[j], o = k * FR + f;
      x[o] = 0.5 * (a + c); x[C + o] = 0.5 * (b - g); x[2 * C + o] = 0.5 * (b + g); x[3 * C + o] = 0.5 * (c - a);
    }
  }
  const input = new ort.Tensor('float32', x, [1, 4, BINS, FR]);
  const res = await session.run({ [session.inputNames[0]]: input });
  const y = res[session.outputNames[0]].data;
  const oL = new Float64Array(WLEN), oR = new Float64Array(WLEN);
  for (let f = 0; f < FR; f++) {
    re.fill(0); im.fill(0);
    for (let k = 0; k < BINS; k++) {
      const o = k * FR + f, lr = y[o], li = k ? y[C + o] : 0, rr = y[2 * C + o], ri = k ? y[3 * C + o] : 0;
      re[k] = lr - ri; im[k] = li + rr;
      if (k) { re[N - k] = lr + ri; im[N - k] = rr - li; }
    }
    fft.run(true);
    const s = f * HOP; for (let i = 0; i < N; i++) { oL[s + i] += re[i] * win[i]; oR[s + i] += im[i] * win[i]; }
  }
  const n = WLEN - 2 * N, A = new Float32Array(n), B = new Float32Array(n);
  for (let i = 0; i < n; i++) { A[i] = oL[N + i] / env[N + i]; B[i] = oR[N + i] / env[N + i]; }
  return [A, B];
}
