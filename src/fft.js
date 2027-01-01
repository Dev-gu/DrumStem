// Radix-2 FFT shared by the workers. Fill re/im, call run(inverse).
function FFT(N) {
  this.N = N;
  const lv = Math.round(Math.log2(N));
  this.rev = new Uint32Array(N);
  for (let i = 0; i < N; i++) { let r = 0, x = i; for (let b = 0; b < lv; b++) { r = (r << 1) | (x & 1); x >>= 1; } this.rev[i] = r; }
  this.cs = new Float64Array(N >> 1); this.sn = new Float64Array(N >> 1);
  for (let i = 0; i < (N >> 1); i++) { this.cs[i] = Math.cos(2 * Math.PI * i / N); this.sn[i] = Math.sin(2 * Math.PI * i / N); }
  this.re = new Float64Array(N); this.im = new Float64Array(N);
}
FFT.prototype.run = function (inverse) {
  const N = this.N, re = this.re, im = this.im, rev = this.rev, cs = this.cs, sn = this.sn;
  for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  const sg = inverse ? 1 : -1;
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let i = 0; i < N; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half, c = cs[k], s = sg * sn[k];
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) { const inv = 1 / N; for (let i = 0; i < N; i++) { re[i] *= inv; im[i] *= inv; } }
};
