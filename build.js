// Builds two pages from src/, vendor/ and models/: DrumStem.html (one file, models inside, works from disk)
// and index.html (small, for GitHub Pages, loads models/ when needed). Usage: node build.js
const fs = require('fs'), path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8');
const model = (f) => fs.readFileSync(path.join(__dirname, 'models', f)).toString('base64');
// ONNX Runtime ships as an ES module, but Chrome refuses module workers on pages opened from disk (file://).
// So make it a plain script: exports become one `ort` object, and import.meta.url becomes the worker's own address.
const ort = (f) => read('vendor', f).replace(/\/\/# sourceMappingURL.*\s*$/, '')
  .replace(/import\.meta\.url/g, 'self.location.href')
  .replace(/export\{([^}]*)\};?\s*$/, (_, l) => 'globalThis.ort={' + l.split(',').map((x) => { const [a, b] = x.split(' as '); return `${(b || a).trim()}:${a.trim()}`; }).join(',') + '};\n');
const parts = {
  'style.css': read('src', 'style.css'),
  'ffmpeg-worker.js': read('src', 'ffmpeg-worker.js'),
  'dsp-worker.js': read('src', 'fft.js') + read('src', 'dsp-worker.js'),
  'neural-worker.js': `(() => {\n${read('src', 'fft.js')}${read('src', 'neural-worker.js')}})();\n`, // wrapped: the minified runtime in front uses short global names
  'ort-wasm.js': ort('ort.wasm.bundle.min.mjs'),
  'ort-webgpu.js': ort('ort.webgpu.bundle.min.mjs'),
  'model-a': model('kuielab_a_drums.fp16.onnx'),
  'model-b': model('kuielab_b_drums.fp16.onnx'),
  'app.js': read('src', 'mix.js') + read('src', 'app.js')
};
for (const [k, v] of Object.entries(parts)) if (/<\/script|<!--/i.test(v)) throw new Error(k + ' contains text that would end its <script> block');
const page = (parts) => read('src', 'index.html').replace(/\{\{([\w.-]+)\}\}/g, (_, k) => { if (!(k in parts)) throw new Error('Unknown part ' + k); return parts[k]; });
for (const [name, p] of [['DrumStem.html', parts], ['index.html', { ...parts, 'model-a': '', 'model-b': '' }]]) {
  const html = page(p); fs.writeFileSync(path.join(__dirname, name), html);
  console.log(`${name}: ${(html.length / 1e6).toFixed(1)} MB`);
}
