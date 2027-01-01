'use strict';
const SR = 44100;
const CORE_VERSION = '0.12.6';
const CDN_BASES = window.DRUMSTEM_CDN_BASES || [
  `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/umd/`,
  `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd/`
];
const ORT_VERSION = '1.31.1';
const ORT_BASES = [
  `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`,
  `https://unpkg.com/onnxruntime-web@${ORT_VERSION}/dist/`
];
const $ = (s) => document.querySelector(s);
const logEl = $('#log');
function log(msg) { const t = new Date().toLocaleTimeString(); logEl.textContent += `[${t}] ${msg}\n`; logEl.scrollTop = logEl.scrollHeight; }
const fmtTime = (s) => { if (!isFinite(s)) return '–'; const sign = s < 0 ? '−' : ''; s = Math.abs(s); const m = Math.floor(s / 60); const r = s - m * 60; return `${sign}${m}:${r.toFixed(3).padStart(6, '0')}`; };
const fmtBytes = (n) => n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e3).toFixed(0) + ' KB';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function setProg(prefix, p, label) {
  const wrap = $('#' + prefix + 'Prog'); if (wrap) wrap.classList.remove('hidden');
  if (label != null) $('#' + prefix + 'ProgLbl').textContent = label;
  $('#' + prefix + 'ProgBar').style.width = (Math.max(0, Math.min(1, p)) * 100).toFixed(1) + '%';
  $('#' + prefix + 'ProgPct').textContent = p > 0 ? Math.round(p * 100) + '%' : '';
}
function setBar(lblId, barId, pctId, p, label) {
  if (label != null) $(lblId).textContent = label;
  $(barId).style.width = (Math.max(0, Math.min(1, p)) * 100).toFixed(1) + '%';
  $(pctId).textContent = p > 0 && p < 1 ? Math.round(p * 100) + '%' : '';
}
function showNotice(id, html, isErr) { const el = $(id); el.innerHTML = html; el.classList.toggle('err', !!isErr); el.classList.remove('hidden'); }
function hideNotice(id) { $(id).classList.add('hidden'); }
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
const baseName = (n) => n.replace(/\.[^.]+$/, '');
const extOf = (n) => (n.match(/\.([^.]+)$/) || [, ''])[1].toLowerCase();

/* ---------------- ffmpeg.wasm engine ---------------- */
async function fetchBytes(url, onBytes) {
  const r = await fetch(url, { mode: 'cors' });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  const total = +r.headers.get('content-length') || 0;
  if (!r.body || !r.body.getReader) { const b = await r.arrayBuffer(); onBytes(b.byteLength, b.byteLength); return b; }
  const reader = r.body.getReader(); const chunks = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; onBytes(got, total); }
  return await new Blob(chunks).arrayBuffer();
}
class Engine {
  constructor() { this.w = null; this.pending = new Map(); this.seq = 0; this.lines = []; this.onProgress = null; this.ready = null; }
  load() { if (!this.ready) this.ready = this._load(); return this.ready; }
  async _load() {
    setEngine('busy', 'Loading media engine…');
    let lastErr;
    for (const base of CDN_BASES) {
      try {
        log('Loading ffmpeg.wasm from ' + base);
        const coreText = new TextDecoder().decode(await fetchBytes(base + 'ffmpeg-core.js', () => {}));
        const wasm = await fetchBytes(base + 'ffmpeg-core.wasm', (g, t) => {
          setEngine('busy', t ? `Downloading media engine ${Math.round(g / t * 100)}% of ${fmtBytes(t)}` : `Downloading media engine ${fmtBytes(g)}`);
        });
        setEngine('busy', 'Starting media engine…');
        this._spawn(coreText);
        await this.call('load', { wasm }, [wasm]);
        setEngine('ok', 'Media engine ready');
        log('ffmpeg.wasm ready');
        return;
      } catch (e) { lastErr = e; log('Engine load failed from ' + base + ': ' + e.message); this._kill(); }
    }
    this.ready = null;
    setEngine('err', 'Media engine failed to load');
    throw new Error('Could not load ffmpeg.wasm from any CDN (' + (lastErr && lastErr.message) + '). Check your internet connection or content blockers.');
  }
  _spawn(coreText) {
    const src = coreText + '\n;\n' + document.getElementById('ffWorkerSrc').textContent;
    this.w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    this.w.onmessage = (e) => {
      const { id, type, data } = e.data;
      if (type === 'log') { this.lines.push(data.message); return; }
      if (type === 'progress') { this.onProgress && this.onProgress(data); return; }
      const p = this.pending.get(id); if (!p) return; this.pending.delete(id);
      type === 'ok' ? p.res(data) : p.rej(new Error(data));
    };
    this.w.onerror = (e) => { for (const p of this.pending.values()) p.rej(new Error(e.message || 'ffmpeg worker crashed')); this.pending.clear(); };
  }
  _kill() { if (this.w) this.w.terminate(); this.w = null; }
  call(type, data, transfer = []) {
    return new Promise((res, rej) => { const id = ++this.seq; this.pending.set(id, { res, rej }); this.w.postMessage({ id, type, data }, transfer); });
  }
  async exec(args, onProgress) {
    this.lines = []; this.onProgress = onProgress || null;
    log('ffmpeg ' + args.join(' '));
    const ret = await this.call('exec', { args });
    this.onProgress = null;
    return { ret, out: this.lines.join('\n') };
  }
}
const ff = new Engine();
function setEngine(kind, text) { $('#engineDot').className = 'dot ' + kind; $('#engineText').textContent = text; }

function parseInfo(out) {
  const info = { duration: NaN, vcodec: null, acodec: null, size: null, fps: null };
  const d = out.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/); if (d) info.duration = +d[1] * 3600 + +d[2] * 60 + +d[3];
  const v = out.match(/Stream #0:\d+[^:]*: Video: ([\w-]+)([^\n]*)/); if (v) { info.vcodec = v[1]; const sz = v[2].match(/(\d{2,5})x(\d{2,5})/); if (sz) info.size = sz[1] + '×' + sz[2]; const fps = v[2].match(/([\d.]+) fps/); if (fps) info.fps = fps[1]; }
  const a = out.match(/Stream #0:\d+[^:]*: Audio: ([\w-]+)/); if (a) info.acodec = a[1];
  return info;
}
// keepClock: place the samples on the file's own clock. Many clips have sound that starts later than the picture, or has
// holes in it (trimmed phone clips, screen recordings). A plain decode drops that silence and everything after it slides early.
async function decodeToFloat(path, outName, onProgress, keepClock) {
  const clock = keepClock ? ['-af', `aresample=${SR}:async=1:min_hard_comp=0.04:first_pts=0`] : [];
  const { ret } = await ff.exec(['-hide_banner', '-i', path, '-map', '0:a:0', '-vn', ...clock, '-ac', '2', '-ar', String(SR), '-f', 'f32le', outName], onProgress);
  if (ret !== 0) throw new Error('ffmpeg could not decode the audio (code ' + ret + '). See the log.');
  const u8 = await ff.call('read', { path: outName });
  await ff.call('unlink', { path: outName });
  const f = new Float32Array(u8.buffer, u8.byteOffset, u8.byteLength >> 2);
  const n = f.length >> 1, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 2) { L[i] = f[j]; R[i] = f[j + 1]; }
  return [L, R];
}

/* ---------------- state ---------------- */
const S = {
  video: null, videoPath: null, videoExt: 'mp4', info: null, vL: null, vR: null, duration: NaN,
  song: null, sL: null, sR: null, dL: null, dR: null, oL: null, oR: null,
  aiL: null, aiR: null, aiMode: null, engine: null, // untouched AI stem, kept so the strength slider does not rerun the model
  align: null, sepRun: 0, alnRun: 0, separating: false, aligning: false, exporting: false
};

/* ---------------- file inputs ---------------- */
function wireDrop(dropId, inputId, handler) {
  const drop = $(dropId), input = $(inputId);
  input.addEventListener('change', () => { if (input.files[0]) handler(input.files[0]); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handler(f); });
}
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

async function onVideo(file) {
  const ext = extOf(file.name);
  if (!['mp4', 'mov', 'm4v', 'qt'].includes(ext) && !/^video\//.test(file.type)) { showNotice('#videoNotice', 'That does not look like an MP4 or MOV file.', true); return; }
  stopPreview();
  S.video = file; S.videoExt = ext === 'mov' || ext === 'qt' ? 'mov' : 'mp4'; S.vL = S.vR = null; S.align = null; S.info = null;
  resetAlignUI(); resetExport(); hideNotice('#videoNotice');
  $('#videoDl').classList.add('hidden');
  $('#videoMeta').classList.remove('hidden');
  $('#videoMeta').innerHTML = `<b>${esc(file.name)}</b> · ${fmtBytes(file.size)}`;
  const vid = $('#video'); vid.src = URL.createObjectURL(file);
  try {
    setProg('video', 0.02, 'Loading media engine…');
    await ff.load();
    await ff.call('unmount', { dir: '/vin' });
    const named = new File([file], 'input.' + S.videoExt, { type: file.type });
    await ff.call('mount', { dir: '/vin', files: [named] });
    S.videoPath = '/vin/input.' + S.videoExt;
    setProg('video', 0.1, 'Reading tracks…');
    const probe = await ff.exec(['-hide_banner', '-i', S.videoPath]);
    S.info = parseInfo(probe.out);
    if (!S.info.vcodec) throw new Error('No video track found in this file.');
    S.duration = S.info.duration;
    $('#videoMeta').innerHTML = `<b>${esc(file.name)}</b> · ${fmtBytes(file.size)}<br>Video: <b>${esc(S.info.vcodec)}</b>${S.info.size ? ' ' + S.info.size : ''}${S.info.fps ? ' @ ' + S.info.fps + ' fps' : ''} · Audio: <b>${esc(S.info.acodec || 'none')}</b> · Length <b>${fmtTime(S.duration)}</b>`;
    if (S.info.acodec) {
      setProg('video', 0.15, 'Extracting audio track…');
      const [L, R] = await decodeToFloat(S.videoPath, '/vaudio.f32', (p) => { const t = p.time / 1e6; if (S.duration) setProg('video', 0.15 + 0.85 * Math.min(1, t / S.duration), 'Extracting audio track…'); }, true);
      S.vL = L; S.vR = R; buildBuffers();
      if (!isFinite(S.duration)) S.duration = L.length / SR;
    } else {
      showNotice('#videoNotice', 'This video has no audio track, so automatic alignment is not possible. The song will start at 0:00; use the timing nudge to line it up.');
    }
    setProg('video', 1, S.info.acodec ? 'Video and audio tracks extracted' : 'Video track ready (no audio)');
    $('#videoDl').classList.remove('hidden');
    $('#dlVideoAudio').disabled = !S.vL;
    log(`Video loaded: ${S.info.vcodec}, audio ${S.info.acodec || 'none'}, ${S.duration.toFixed(3)} s`);
    pipeline();
  } catch (e) {
    log('Video error: ' + e.message);
    setProg('video', 0, 'Failed');
    showNotice('#videoNotice', esc(e.message), true);
  }
  updateButtons();
}

async function onSong(file) {
  const ext = extOf(file.name);
  stopPreview();
  S.song = file; S.sL = S.sR = S.dL = S.dR = S.oL = S.oR = S.aiL = S.aiR = null; S.align = null; S.sepRun++; stopNeural();
  buildBuffers(); resetAlignUI(); resetExport();
  $('#stemDl').classList.add('hidden');
  $('#songMeta').classList.remove('hidden');
  $('#songMeta').innerHTML = `<b>${esc(file.name)}</b> · ${fmtBytes(file.size)}`;
  try {
    setProg('song', 0.02, 'Loading media engine…');
    await ff.load();
    await ff.call('unmount', { dir: '/sin' });
    const named = new File([file], 'song.' + (ext || 'bin'), { type: file.type });
    await ff.call('mount', { dir: '/sin', files: [named] });
    const path = '/sin/' + named.name;
    setProg('song', 0.1, 'Decoding…');
    const probe = await ff.exec(['-hide_banner', '-i', path]);
    const info = parseInfo(probe.out);
    if (!info.acodec) throw new Error('No audio stream found in this file.');
    const [L, R] = await decodeToFloat(path, '/song.f32', (p) => { const t = p.time / 1e6; if (info.duration) setProg('song', 0.1 + 0.9 * Math.min(1, t / info.duration), 'Decoding…'); });
    await ff.call('unmount', { dir: '/sin' });
    S.sL = L; S.sR = R;
    $('#songMeta').innerHTML = `<b>${esc(file.name)}</b> · ${fmtBytes(file.size)}<br>Codec: <b>${esc(info.acodec)}</b> · Length <b>${fmtTime(L.length / SR)}</b>`;
    setProg('song', 1, 'Decoded');
    log(`Song decoded: ${info.acodec}, ${(L.length / SR).toFixed(2)} s`);
    pipeline();
  } catch (e) {
    log('Song error: ' + e.message);
    setProg('song', 0, 'Failed: ' + e.message);
  }
  updateButtons();
}
wireDrop('#videoDrop', '#videoInput', onVideo);
wireDrop('#songDrop', '#songInput', onSong);

/* ---------------- DSP worker ---------------- */
function runDSP(msg, transfer, onProgress) {
  return new Promise((res, rej) => {
    const src = document.getElementById('dspWorkerSrc').textContent;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') { onProgress && onProgress(d.p, d.label); return; }
      w.terminate();
      d.type === 'done' ? res(d) : rej(new Error(d.message));
    };
    w.onerror = (e) => { w.terminate(); rej(new Error(e.message || 'DSP worker crashed (possibly out of memory)')); };
    w.postMessage(msg, transfer);
  });
}
/* ---------------- AI separation ---------------- */
const MODELS = { a: { el: 'modelA', url: 'models/kuielab_a_drums.fp16.onnx', frames: 512, mem: 2 }, b: { el: 'modelB', url: 'models/kuielab_b_drums.fp16.onnx', frames: 128, mem: 1 } };
const MODES = { best: ['b', 'a'], fast: ['b'], basic: [] };
const modelCache = {};
// The downloadable file carries the models inside it. The web version leaves them out and fetches them when first needed.
async function modelBytes(k, onStatus) {
  const text = document.getElementById(MODELS[k].el).textContent.trim();
  if (!text) return modelCache[k] || (modelCache[k] = await fetchBytes(MODELS[k].url, (g, t) => onStatus(`Downloading AI model ${fmtBytes(g)}${t > g ? ' of ' + fmtBytes(t) : ''}`)));
  const s = atob(text), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer;
}
const wasmCache = {};
async function ortWasm(provider, onStatus) {
  if (wasmCache[provider]) return wasmCache[provider];
  const file = provider === 'webgpu' ? 'ort-wasm-simd-threaded.asyncify.wasm' : 'ort-wasm-simd-threaded.wasm';
  let err;
  for (const base of ORT_BASES) {
    try { log('Loading AI runtime from ' + base + file); return wasmCache[provider] = await fetchBytes(base + file, (g, t) => onStatus(`Downloading AI runtime ${t && g <= t ? Math.round(g / t * 100) + '%' : fmtBytes(g)}`)); }
    catch (e) { err = e; log('AI runtime failed to load: ' + e.message); }
  }
  throw new Error('could not download the AI runtime (' + err.message + ')');
}
let gpuOk = null; // null = not tried yet
async function hasGPU() {
  if (gpuOk === null) { try { const ad = navigator.gpu && await navigator.gpu.requestAdapter(); gpuOk = !!ad && !(ad.info && ad.info.isFallbackAdapter); } catch (_) { gpuOk = false; } }
  return gpuOk;
}
let neuralWorkers = [], neuralAbort = null;
function stopNeural() { neuralWorkers.forEach((w) => w.terminate()); neuralWorkers = []; if (neuralAbort) { neuralAbort(new Error('cancelled')); neuralAbort = null; } }

// Runs one model over the whole song, in overlapping slices that are cross-faded, and adds weight * drums into out.
function runModel(k, provider, wasm, bytes, L, R, out, weight, onProgress) {
  const N = 4096, { frames, mem } = MODELS[k], wlen = 1024 * (frames - 1) + N, gen = wlen - 2 * N, ov = Math.round(gen * 0.08), step = gen - ov, len = L.length;
  const jobs = []; for (let p = 0; ; p += step) { jobs.push(p); if (p + gen >= len) break; }
  const cores = navigator.hardwareConcurrency || 4, small = (navigator.deviceMemory || 8) < 8;
  const count = provider === 'webgpu' ? 1 : Math.max(1, Math.min(jobs.length, cores - 1, Math.floor((small ? 2 : 4) / mem)));
  const url = URL.createObjectURL(new Blob([$(provider === 'webgpu' ? '#ortWebgpuSrc' : '#ortWasmSrc').textContent, '\n', $('#neuralWorkerSrc').textContent], { type: 'text/javascript' }));
  return new Promise((res, rej) => {
    let next = 0, done = 0, over = false, watchdog = null;
    // a few graphics drivers stall or crawl; give up on them early, because the processor will be quicker
    const watch = (sec) => { if (provider !== 'webgpu') return; clearTimeout(watchdog); watchdog = setTimeout(() => finish(new Error('too slow')), sec * 1000); };
    const finish = (err) => { if (over) return; over = true; clearTimeout(watchdog); neuralAbort = null; neuralWorkers.forEach((w) => w.terminate()); neuralWorkers = []; URL.revokeObjectURL(url); err ? rej(err) : res(); };
    neuralAbort = finish;
    const give = (w) => {
      if (next >= jobs.length) return;
      const id = next++, s0 = jobs[id] - N, a = new Float32Array(wlen), b = new Float32Array(wlen), lo = Math.max(0, s0), hi = Math.min(len, s0 + wlen);
      a.set(L.subarray(lo, hi), lo - s0); b.set(R.subarray(lo, hi), lo - s0);
      w.postMessage({ type: 'run', id, L: a, R: b }, [a.buffer, b.buffer]);
    };
    watch(90); // the first slice includes compiling shaders
    for (let i = 0; i < count; i++) {
      const w = new Worker(url); neuralWorkers.push(w);
      w.onerror = (e) => finish(new Error(e.message || 'AI worker failed to start'));
      w.onmessage = (e) => {
        const d = e.data;
        if (d.type === 'error') return finish(new Error(d.message));
        if (d.type === 'ready') return give(w);
        const p = jobs[d.id], first = d.id === 0, last = d.id === jobs.length - 1;
        let bad = false;
        for (let n = 0; n < gen && p + n < len; n++) {
          let g = weight; // neighbouring slices fade into each other and always sum to one
          if (!first && n < ov) g *= (n + 0.5) / ov; else if (!last && n >= step) g *= 1 - (n - step + 0.5) / ov;
          const l = d.L[n], r = d.R[n]; if (!(Math.abs(l) < 8 && Math.abs(r) < 8)) bad = true;
          out[0][p + n] += l * g; out[1][p + n] += r * g;
        }
        if (bad) return finish(new Error('the model returned invalid audio'));
        onProgress(++done / jobs.length); watch(gen / SR * 4);
        if (done === jobs.length) finish(); else give(w);
      };
      w.postMessage({ type: 'init', wasm, model: bytes, frames, provider });
    }
  });
}
async function neuralDrums(L, R, mode, onProgress) {
  const attempt = async (provider) => {
    const wasm = await ortWasm(provider, (t) => onProgress(0.01, t)), list = MODES[mode], out = [new Float32Array(L.length), new Float32Array(L.length)];
    const cost = { a: 1, b: 1 }, bytes = {}, total = list.reduce((n, k) => n + cost[k], 0); let before = 0;
    for (const k of list) bytes[k] = await modelBytes(k, (t) => onProgress(0.01, t));
    const where = provider === 'webgpu' ? 'graphics card' : 'processor', t0 = performance.now();
    onProgress(0.02, `AI drum removal: starting on your ${where}`);
    for (const k of list) {
      await runModel(k, provider, wasm, bytes[k], L, R, out, 1 / list.length, (p) => {
        const f = (before + p * cost[k]) / total, left = (performance.now() - t0) / 1000 * (1 - f) / f;
        onProgress(0.02 + 0.98 * f, `AI drum removal on your ${where}` + (f < 1 ? `, about ${left > 90 ? Math.round(left / 60) + ' min' : Math.max(1, Math.round(left)) + ' s'} left` : ''));
      });
      before += cost[k];
    }
    return out;
  };
  if (await hasGPU()) {
    try { const out = await attempt('webgpu'); S.engine = 'AI on graphics card'; return out; }
    catch (e) { if (e.message === 'cancelled') throw e; gpuOk = false; log('Graphics card run failed, using the processor instead: ' + e.message); }
  }
  const out = await attempt('wasm'); S.engine = 'AI on processor'; return out;
}

const mono = (L, R) => { const m = new Float32Array(L.length); for (let i = 0; i < L.length; i++) m[i] = 0.5 * (L[i] + R[i]); return m; };
const aggrVal = () => +$('#aggr').value / 100;
$('#aggr').addEventListener('input', () => { const v = +$('#aggr').value; $('#aggrOut').textContent = v < 30 ? 'Gentle' : v > 70 ? 'Aggressive' : 'Balanced'; });
// Moving the strength slider only re-balances the finished stems, so it is quick. (The basic method has to start over.)
$('#aggr').addEventListener('change', () => { if (S.sL && S.dL) { S.dL = S.dR = null; S.sepRun++; resetExport(); pipeline(); } });
$('#quality').addEventListener('change', () => { if (S.sL) { stopPreview(); S.dL = S.dR = S.oL = S.oR = S.aiL = S.aiR = null; S.align = null; S.sepRun++; stopNeural(); resetAlignUI(); resetExport(); pipeline(); } });

async function pipeline() {
  if (S.sL && !S.dL && !S.separating) await doSeparate();
  if (S.dL && S.video && S.info && !S.align && !S.aligning) await doAlign();
  updateButtons();
}

async function doSeparate() {
  S.separating = true; updateButtons();
  const run = ++S.sepRun, t0 = performance.now(), sL = S.sL, sR = S.sR;
  const bar = (p, l) => { if (run === S.sepRun) setBar('#sepLbl', '#sepBar', '#sepPct', p, l); };
  hideNotice('#sepNotice');
  try {
    let mode = $('#quality').value, r = null, aggr = aggrVal();
    bar(0.01, 'Separating…');
    if (mode !== 'basic') {
      try {
        if (!S.aiL) { const [a, b] = await neuralDrums(sL, sR, mode, bar); if (run !== S.sepRun) { if (S.sL === sL && $('#quality').value === mode) { S.aiL = a; S.aiR = b; } return; } S.aiL = a; S.aiR = b; }
        aggr = aggrVal(); // the slider may have moved while the model ran
        if (Math.abs(aggr - 0.5) < 0.005) r = { dL: S.aiL.slice(), dR: S.aiR.slice() };
        else { const L = S.aiL.slice(), R = S.aiR.slice(), XL = sL.slice(), XR = sR.slice(); r = await runDSP({ type: 'rebalance', L, R, XL, XR, sr: SR, aggr }, [L.buffer, R.buffer, XL.buffer, XR.buffer], bar); }
      } catch (e) {
        if (e.message === 'cancelled' || run !== S.sepRun) return;
        log('AI separation failed: ' + e.message); mode = 'basic';
        showNotice('#sepNotice', 'The AI model could not run here (' + esc(e.message) + '), so the basic method was used. Expect more drum bleed. Re-run to try again.');
      }
    }
    if (mode === 'basic') { const L = sL.slice(), R = sR.slice(); r = await runDSP({ type: 'separate', L, R, sr: SR, aggr }, [L.buffer, R.buffer], bar); S.engine = 'Basic method'; }
    if (run !== S.sepRun) return;
    S.dL = r.dL; S.dR = r.dR;
    const n = sL.length; S.oL = new Float32Array(n); S.oR = new Float32Array(n);
    for (let i = 0; i < n; i++) { S.oL[i] = sL[i] - S.dL[i]; S.oR[i] = sR[i] - S.dR[i]; }
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    setBar('#sepLbl', '#sepBar', '#sepPct', 1, `Separation done in ${secs} s (${S.engine})`);
    log(`Separation finished in ${secs} s (${S.engine}, quality ${mode}, drum removal ${Math.round(aggr * 100)}%)`);
    $('#stemDl').classList.remove('hidden');
    buildBuffers(); if (!vid.paused) startAudio();
  } catch (e) {
    if (run !== S.sepRun) return;
    log('Separation error: ' + e.message);
    setBar('#sepLbl', '#sepBar', '#sepPct', 0, 'Separation failed: ' + e.message);
  } finally { S.separating = false; updateButtons(); if (run !== S.sepRun) setTimeout(pipeline, 0); }
}

async function doAlign() {
  S.aligning = true; updateButtons();
  const run = ++S.alnRun;
  try {
    if (!S.vL) {
      S.align = { a: 0, b: 0, z: 0, method: 'none', windows: [], used: 0, rms: 0, envV: null, envD: null, hop: 128 };
      setBar('#alnLbl', '#alnBar', '#alnPct', 1, 'Alignment skipped: video has no audio');
    } else {
      setBar('#alnLbl', '#alnBar', '#alnPct', 0.01, 'Aligning…');
      const v = mono(S.vL, S.vR), d = mono(S.dL, S.dR), m = mono(S.sL, S.sR);
      const r = await runDSP({ type: 'align', v, d, m, sr: SR, drift: $('#driftChk').checked }, [v.buffer, d.buffer, m.buffer], (p, l) => setBar('#alnLbl', '#alnBar', '#alnPct', p, l));
      if (run !== S.alnRun) return;
      S.align = r.result;
      setBar('#alnLbl', '#alnBar', '#alnPct', 1, 'Alignment done');
      log(`Alignment: offset ${S.align.a.toFixed(4)} s, drift ${(S.align.b * 1e6).toFixed(1)} ppm, z=${S.align.z.toFixed(1)}, ratio ${S.align.ratio.toFixed(2)}, locked on ${S.align.method}, ${S.align.used}/${S.align.windows.length} windows agree, rms ${(S.align.rms * 1000).toFixed(2)} ms; candidates ${S.align.candidates.map((c) => c.a.toFixed(3) + '@' + c.rel.toFixed(2)).join(', ')}`);
    }
    showAlign();
  } catch (e) {
    log('Alignment error: ' + e.message);
    setBar('#alnLbl', '#alnBar', '#alnPct', 0, 'Alignment failed: ' + e.message);
  } finally { S.aligning = false; updateButtons(); drawViz(); if (run !== S.alnRun && S.dL && S.video && !S.align) setTimeout(pipeline, 0); }
}

function renderCands() {
  const A = S.align, box = $('#cands');
  if (!A || !A.candidates || A.candidates.length < 2) { box.classList.add('hidden'); return; }
  box.innerHTML = '<span class="note" style="margin:0">Sounds a beat or bar off? Other matches:</span>';
  A.candidates.forEach((c, i) => {
    const btn = document.createElement('button');
    const sel = Math.abs(c.a - A.a) < 1e-6 && Math.abs(c.b - A.b) < 1e-9;
    btn.textContent = `${c.a >= 0 ? '+' : '−'}${Math.abs(c.a).toFixed(3)} s · ${Math.round(c.rel * 100)}%${i === 0 ? ' (best)' : ''}`;
    if (sel) btn.className = 'primary';
    btn.onclick = () => { Object.assign(S.align, { a: c.a, b: c.b, used: c.used, windows: c.windows, rms: c.rms, z: c.z }); log(`Switched to candidate offset ${c.a.toFixed(4)} s`); showAlign(); drawViz(); if (!vid.paused) startAudio(); };
    box.appendChild(btn);
  });
  box.classList.remove('hidden');
}
function showAlign() {
  const A = S.align; if (!A) return;
  renderCands();
  $('#stOffset').innerHTML = A.method === 'none' ? '0:00.000' : (A.a >= 0 ? `${fmtTime(A.a)} <small>into the video</small>` : `${fmtTime(-A.a)} <small>before the video</small>`);
  let conf = 'n/a', cls = '';
  if (A.method !== 'none') {
    const good = A.ratio > 1.2, ok = A.ratio > 1.06;
    conf = good ? 'High' : ok ? 'Medium' : 'Low'; cls = good ? 'good' : ok ? 'warn' : 'bad';
    conf += ` <small>z ${A.z.toFixed(0)}${A.used ? ` · ${A.used}/${A.windows.length} sections agree` : ''}</small>`;
  }
  $('#stConf').innerHTML = `<span class="${cls}">${conf}</span>`;
  const ppm = A.b * 1e6;
  $('#stDrift').innerHTML = A.method === 'none' ? 'n/a' : Math.abs(ppm) < 1 ? 'None <small>(not applied)</small>' : `${ppm > 0 ? '+' : ''}${ppm.toFixed(0)} ppm <small>${(Math.abs(A.b) * 60 * 1000).toFixed(1)} ms/min, corrected</small>`;
  $('#stMethod').innerHTML = A.method === 'drums' ? 'Drum transients' : A.method === 'both' ? 'Drums + music' : A.method === 'mix' ? 'Full song (no drums found)' : 'Manual';
  if (A.method !== 'none' && A.ratio <= 1.06) {
    showNotice('#alignNotice', 'The match is not clear-cut. Either the song repeats the same pattern so several offsets fit (try the other matches above), or the video audio is a different performance, speech or noise. Check the preview and use the timing buttons if needed.');
  } else hideNotice('#alignNotice');
}
function resetAlignUI() {
  S.alnRun++; $('#cands').classList.add('hidden'); ['#stOffset', '#stConf', '#stDrift', '#stMethod'].forEach((id) => $(id).textContent = '–'); hideNotice('#alignNotice');
  setBar('#alnLbl', '#alnBar', '#alnPct', 0, 'Alignment: waiting for both files');
  if (!S.sL) setBar('#sepLbl', '#sepBar', '#sepPct', 0, 'Separation: waiting for a song');
}
$('#rerunBtn').addEventListener('click', () => {
  stopPreview(); S.dL = S.dR = S.oL = S.oR = S.aiL = S.aiR = null; S.align = null; S.sepRun++; stopNeural(); resetAlignUI(); resetExport(); pipeline();
});
$('#driftChk').addEventListener('change', () => { if (S.dL && S.video) { stopPreview(); S.align = null; resetAlignUI(); pipeline(); } });

/* ---------------- mapping video time -> song time ---------------- */
// Local lag model: song time = (1 - b) * videoTime - a - nudge
const nudgeSec = () => +$('#nudge').value / 1000;
function songTimeAt(t) { const A = S.align || { a: 0, b: 0 }; return (1 - A.b) * t - A.a - nudgeSec(); }
const songRate = () => 1 - ((S.align && S.align.b) || 0);

/* ---------------- preview ---------------- */
let ctx = null, gOrig, gDrum, gOther, bufOrig = null, bufDrum = null, bufOther = null, srcs = [], playStart = null;
function ensureCtx() {
  if (ctx) return;
  try { ctx = new AudioContext({ sampleRate: SR }); } catch (_) { ctx = new AudioContext(); }
  gOrig = ctx.createGain(); gDrum = ctx.createGain(); gOther = ctx.createGain();
  // soft limiter, so a loud mix previews the way it exports instead of crackling
  const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -1; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.08;
  [gOrig, gDrum, gOther].forEach((g) => g.connect(lim)); lim.connect(ctx.destination);
  applyGains(); buildBuffers();
}
function mkBuf(L, R) { if (!ctx || !L) return null; const b = ctx.createBuffer(2, L.length, SR); b.copyToChannel(L, 0); b.copyToChannel(R, 1); return b; }
function buildBuffers() { if (!ctx) return; bufOrig = mkBuf(S.vL, S.vR); bufDrum = mkBuf(S.dL, S.dR); bufOther = mkBuf(S.oL, S.oR); }
function gainVal(id) { return +$(id).value / 100; }
function applyGains() {
  $('#gOrigOut').textContent = $('#gOrig').value + '%'; $('#gDrumOut').textContent = $('#gDrum').value + '%'; $('#gOtherOut').textContent = $('#gOther').value + '%';
  const v = +$('#nudge').value; $('#nudgeOut').textContent = (v > 0 ? '+' : '') + v + ' ms';
  if (!ctx) return; const t = ctx.currentTime;
  gOrig.gain.setTargetAtTime(gainVal('#gOrig'), t, 0.02); gDrum.gain.setTargetAtTime(gainVal('#gDrum'), t, 0.02); gOther.gain.setTargetAtTime(gainVal('#gOther'), t, 0.02);
}
['#gOrig', '#gDrum', '#gOther'].forEach((id) => $(id).addEventListener('input', applyGains));
let nudgeTimer = null;
$('#nudge').addEventListener('input', () => { applyGains(); drawViz(); clearTimeout(nudgeTimer); nudgeTimer = setTimeout(() => { if (!vid.paused) startAudio(); }, 120); });
$('#nudgeReset').addEventListener('click', (e) => { e.preventDefault(); $('#nudge').value = 0; applyGains(); drawViz(); if (!vid.paused) startAudio(); });
document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => { const n = $('#nudge'); n.value = +n.value + +b.dataset.nudge; n.dispatchEvent(new Event('input')); }));

const vid = $('#video');
function stopAudio() { srcs.forEach((s) => { try { s.stop(); } catch (_) {} s.disconnect(); }); srcs = []; playStart = null; }
const outLatency = () => Math.min(1, ctx.outputLatency || ctx.baseLatency || 0);
function startAudio() {
  stopAudio(); if (!ctx || ctx.state !== 'running' || vid.paused) return;
  // Sound leaves the speakers later than it is scheduled (Bluetooth can take 0.2 s or more), so schedule that much ahead of the picture.
  const vr = vid.playbackRate || 1, lead = 0.04, when = ctx.currentTime + lead;
  const t0 = vid.currentTime + (lead + outLatency()) * vr;
  if (bufOrig && t0 < bufOrig.duration) { const s = ctx.createBufferSource(); s.buffer = bufOrig; s.playbackRate.value = vr; s.connect(gOrig); s.start(when, Math.max(0, t0)); srcs.push(s); }
  const tau = songTimeAt(t0), r = songRate() * vr;
  [[bufDrum, gDrum], [bufOther, gOther]].forEach(([b, g]) => {
    if (!b || tau >= b.duration) return;
    const s = ctx.createBufferSource(); s.buffer = b; s.playbackRate.value = r; s.connect(g);
    if (tau >= 0) s.start(when, tau); else s.start(when + (-tau) / r, 0);
    srcs.push(s);
  });
  playStart = { ctxT: when, vidT: t0, vr };
}
function stopPreview() { if (!vid.paused) vid.pause(); stopAudio(); }
// The audio clock stands still until resume() finishes; starting before that would leave the sound behind the picture.
async function wakeAudio() { ensureCtx(); if (ctx.state !== 'running') await ctx.resume(); if (!vid.paused && !srcs.length && vid.readyState >= 3) startAudio(); }
vid.addEventListener('play', wakeAudio);
vid.addEventListener('playing', () => { stopAudio(); wakeAudio(); });
vid.addEventListener('pause', stopAudio);
vid.addEventListener('waiting', stopAudio);
vid.addEventListener('seeking', stopAudio);
vid.addEventListener('seeked', () => { if (!vid.paused && ctx) startAudio(); drawViz(); });
vid.addEventListener('ratechange', () => { if (!vid.paused && ctx) startAudio(); });
vid.addEventListener('volumechange', () => { if (!vid.muted) vid.muted = true; });
vid.addEventListener('error', () => {
  showNotice('#videoNotice', 'Your browser cannot play this video codec for preview (common for HEVC or ProRes .mov files). Alignment and export still work. <button id="proxyBtn" style="margin-left:6px">Make a preview copy</button>');
  const b = document.getElementById('proxyBtn'); if (b) b.onclick = makeProxy;
});
vid.addEventListener('loadedmetadata', () => { if (!isFinite(S.duration) && isFinite(vid.duration)) S.duration = vid.duration; drawViz(); });
let offCount = 0;
setInterval(() => {
  if (!ctx || vid.paused || !playStart || vid.readyState < 3 || ctx.currentTime < playStart.ctxT + 0.3) { offCount = 0; return; }
  const heard = playStart.vidT + (ctx.currentTime - outLatency() - playStart.ctxT) * playStart.vr;
  // two readings in a row, so one late timer tick does not cause a restart
  offCount = Math.abs(heard - vid.currentTime) > 0.06 ? offCount + 1 : 0;
  if (offCount >= 2) { offCount = 0; startAudio(); }
}, 250);

async function makeProxy() {
  try {
    showNotice('#videoNotice', 'Making a small preview copy (this re-encodes the picture and can take a while)…');
    const { ret } = await ff.exec(['-hide_banner', '-i', S.videoPath, '-map', '0:v:0', '-vf', 'scale=-2:360', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', '-an', '/proxy.mp4'], (p) => { const t = p.time / 1e6; showNotice('#videoNotice', `Making a preview copy… ${S.duration ? Math.round(Math.min(1, t / S.duration) * 100) + '%' : ''}`); });
    if (ret !== 0) throw new Error('ffmpeg failed (' + ret + ')');
    const u8 = await ff.call('read', { path: '/proxy.mp4' }); await ff.call('unlink', { path: '/proxy.mp4' });
    vid.src = URL.createObjectURL(new Blob([u8], { type: 'video/mp4' }));
    hideNotice('#videoNotice');
  } catch (e) { showNotice('#videoNotice', 'Preview copy failed: ' + esc(e.message), true); }
}

/* ---------------- transient view ---------------- */
const cv = $('#viz'), cx = cv.getContext('2d');
function pct99(a) { if (!a || !a.length) return 1; const step = Math.max(1, Math.floor(a.length / 20000)); const s = []; for (let i = 0; i < a.length; i += step) s.push(a[i]); s.sort((x, y) => x - y); return s[Math.floor(s.length * 0.995)] || 1; }
let normV = 1, normD = 1, normFor = null;
function drawViz() {
  const W = cv.width, H = cv.height, css = getComputedStyle(document.documentElement);
  cx.clearRect(0, 0, W, H);
  cx.strokeStyle = css.getPropertyValue('--line'); cx.lineWidth = 2; cx.beginPath(); cx.moveTo(0, H / 2); cx.lineTo(W, H / 2); cx.moveTo(W / 2, 0); cx.lineTo(W / 2, H); cx.stroke();
  const A = S.align;
  if (!A || !A.envV) { cx.fillStyle = css.getPropertyValue('--muted'); cx.font = '24px system-ui'; cx.textAlign = 'center'; cx.fillText(A ? 'No video audio to compare' : 'Transients appear here once both files are aligned', W / 2, H / 2 - 14); return; }
  if (normFor !== A) { normV = pct99(A.envV); normD = pct99(A.envD); normFor = A; }
  const hopS = A.hop / SR, span = 3;
  let t = vid.currentTime || 0;
  if (t === 0 && vid.paused) t = Math.max(span / 2, (A.a || 0) + span / 2);
  const tL = t - span / 2;
  const plot = (env, norm, mapT, color, dir) => {
    cx.strokeStyle = color; cx.lineWidth = 2; cx.beginPath();
    for (let x = 0; x < W; x += 2) {
      const tv = tL + span * x / W, ts = mapT(tv), i = Math.round(ts / hopS);
      let v = 0; if (i >= 0 && i < env.length) { v = env[i]; if (i + 1 < env.length) v = Math.max(v, env[i + 1]); }
      const y = H / 2 - dir * Math.min(1, v / norm) * (H / 2 - 6);
      x ? cx.lineTo(x, y) : cx.moveTo(x, y);
    }
    cx.stroke();
  };
  plot(A.envV, normV, (tv) => tv, css.getPropertyValue('--v').trim(), 1);
  plot(A.envD, normD, (tv) => songTimeAt(tv), css.getPropertyValue('--s').trim(), -1);
}
(function loop() { if (!vid.paused) drawViz(); requestAnimationFrame(loop); })();
vid.addEventListener('timeupdate', () => { if (vid.paused) drawViz(); });

/* ---------------- WAV + downloads ---------------- */
function wavBlob(L, R) {
  const n = L.length, buf = new ArrayBuffer(44 + n * 4), dv = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 4, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, SR, true); dv.setUint32(28, SR * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 4, true);
  const o = new Int16Array(buf, 44, n * 2);
  for (let i = 0; i < n; i++) { let a = L[i], b = R[i]; a = a > 1 ? 1 : a < -1 ? -1 : a; b = b > 1 ? 1 : b < -1 ? -1 : b; o[2 * i] = Math.round(a * 32767); o[2 * i + 1] = Math.round(b * 32767); }
  return new Blob([buf], { type: 'audio/wav' });
}
$('#dlVideoAudio').addEventListener('click', () => { if (S.vL) download(wavBlob(S.vL, S.vR), baseName(S.video.name) + '_original-audio.wav'); });
$('#dlDrums').addEventListener('click', () => { if (S.dL) download(wavBlob(S.dL, S.dR), baseName(S.song.name) + '_drums.wav'); });
$('#dlOther').addEventListener('click', () => { if (S.oL) download(wavBlob(S.oL, S.oR), baseName(S.song.name) + '_no-drums.wav'); });
$('#dlVideoOnly').addEventListener('click', async () => {
  const btn = $('#dlVideoOnly'); btn.disabled = true; const old = btn.textContent; btn.textContent = 'Extracting…';
  try {
    const out = '/video-only.' + S.videoExt;
    const tag = S.info.vcodec === 'hevc' && S.videoExt === 'mp4' ? ['-tag:v', 'hvc1'] : [];
    const { ret } = await ff.exec(['-hide_banner', '-i', S.videoPath, '-map', '0:v:0', '-c', 'copy', ...tag, '-an', out]);
    if (ret !== 0) throw new Error('ffmpeg failed (' + ret + ')');
    const u8 = await ff.call('read', { path: out }); await ff.call('unlink', { path: out });
    download(new Blob([u8], { type: S.videoExt === 'mov' ? 'video/quicktime' : 'video/mp4' }), baseName(S.video.name) + '_video-only.' + S.videoExt);
  } catch (e) { log('Video-only extract failed: ' + e.message); showNotice('#videoNotice', 'Could not extract the video track: ' + esc(e.message), true); }
  btn.disabled = false; btn.textContent = old;
});

/* ---------------- export ---------------- */
function resetExport() { $('#exportLink').classList.add('hidden'); hideNotice('#exportNotice'); $('#expProg').classList.add('hidden'); }
function renderMix() {
  const dur = isFinite(S.duration) ? S.duration : (S.vL ? S.vL.length / SR : 0);
  const n = Math.max(1, Math.round(dur * SR));
  const out = new Float32Array(n * 2);
  const go = gainVal('#gOrig'), gd = gainVal('#gDrum'), gx = gainVal('#gOther');
  const vL = S.vL, vR = S.vR, nv = vL ? vL.length : 0;
  const dL = S.dL, dR = S.dR, oL = S.oL, oR = S.oR, ns = dL ? dL.length : 0;
  const A = S.align || { a: 0, b: 0 }, rate = 1 - A.b, off = -A.a - nudgeSec();
  if (nv) for (let i = 0, m = Math.min(n, nv); i < m; i++) { out[2 * i] = go * vL[i]; out[2 * i + 1] = go * vR[i]; }
  if (ns) {
    const mL = new Float32Array(ns), mR = new Float32Array(ns);
    for (let i = 0; i < ns; i++) { mL[i] = gd * dL[i] + gx * oL[i]; mR[i] = gd * dR[i] + gx * oR[i]; }
    addResampled(out, n, mL, mR, rate, off * SR);
  }
  let peak = 0; for (let i = 0; i < out.length; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
  const gain = $('#limitChk').checked ? limit(out, peak, SR) : 1;
  return { out, peak, gain, dur };
}
$('#exportBtn').addEventListener('click', async () => {
  if (S.exporting) return;
  S.exporting = true; updateButtons(); stopPreview(); resetExport();
  const prog = (p, l) => { $('#expProg').classList.remove('hidden'); setBar('#expLbl', '#expBar', '#expPct', p, l); };
  try {
    prog(0.02, 'Mixing audio…');
    await new Promise((r) => setTimeout(r, 30));
    const { out, peak, gain, dur } = renderMix();
    log(`Mix rendered: ${dur.toFixed(3)} s, peak ${peak.toFixed(3)}${gain < 1 ? `, turned down ${(-20 * Math.log10(gain)).toFixed(1)} dB and limited` : ''}`);
    prog(0.08, 'Handing audio to the encoder…');
    await ff.call('write', { path: '/mix.f32', data: new Uint8Array(out.buffer) }, [out.buffer]);
    const br = $('#bitrate').value;
    const tag = S.info.vcodec === 'hevc' ? ['-tag:v', 'hvc1'] : [];
    const common = ['-hide_banner', '-i', S.videoPath, '-f', 'f32le', '-ar', String(SR), '-ac', '2', '-i', '/mix.f32', '-map', '0:v:0', '-map', '1:a:0'];
    const audio = ['-c:a', 'aac', '-b:a', br, '-movflags', '+faststart', '-t', dur.toFixed(6), '/out.mp4'];
    const onP = (label, base, span) => (p) => { const t = p.time / 1e6; prog(base + span * Math.min(1, Math.max(0, t / dur)), label); };
    let res = await ff.exec([...common, '-c:v', 'copy', ...tag, ...audio], onP('Muxing video with the new soundtrack…', 0.1, 0.85));
    let reencoded = false;
    if (res.ret !== 0) {
      log('Stream copy into MP4 failed, re-encoding the picture as H.264');
      await ff.call('unlink', { path: '/out.mp4' });
      res = await ff.exec([...common, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', ...audio], onP('Re-encoding video to H.264 (slow in the browser)…', 0.1, 0.85));
      reencoded = true;
    }
    await ff.call('unlink', { path: '/mix.f32' });
    if (res.ret !== 0) throw new Error('ffmpeg could not write the MP4 (code ' + res.ret + '). See the log.');
    const u8 = await ff.call('read', { path: '/out.mp4' }); await ff.call('unlink', { path: '/out.mp4' });
    const blob = new Blob([u8], { type: 'video/mp4' });
    const name = baseName(S.video.name) + '_drumless.mp4';
    const a = $('#exportLink'); if (a.href) URL.revokeObjectURL(a.href);
    a.href = URL.createObjectURL(blob); a.download = name; a.textContent = `Download ${name} (${fmtBytes(blob.size)})`; a.classList.remove('hidden');
    prog(1, reencoded ? 'Done (picture re-encoded to H.264 because the original codec does not fit in MP4)' : 'Done (picture copied without re-encoding)');
    log('Export complete: ' + name + ', ' + fmtBytes(blob.size));
    a.click();
  } catch (e) {
    log('Export error: ' + e.message);
    showNotice('#exportNotice', 'Export failed: ' + esc(e.message), true);
    $('#expProg').classList.add('hidden');
  } finally { S.exporting = false; updateButtons(); }
});

function updateButtons() {
  const busy = S.separating || S.aligning;
  $('#rerunBtn').disabled = !S.sL || busy || S.exporting;
  $('#exportBtn').disabled = !(S.video && S.info && S.dL && S.align) || busy || S.exporting;
}
applyGains(); drawViz(); updateButtons();
hasGPU().then((g) => { if (!g && !S.sL) $('#quality').value = 'fast'; });
window.__drumstem = S; // handy for debugging in the console
