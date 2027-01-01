let core = null;
self.onmessage = async (e) => {
  const { id, type, data } = e.data;
  try {
    let res = true;
    if (type === 'load') {
      // the ffmpeg core script is prepended to this worker's source, and the wasm bytes are passed in,
      // so nothing is fetched from inside the worker (this keeps it working when opened from file://)
      core = await self.createFFmpegCore({
        wasmBinary: data.wasm,
        mainScriptUrlOrBlob: 'ffmpeg-core.js#' + btoa(JSON.stringify({ wasmURL: 'ffmpeg-core.wasm', workerURL: '' }))
      });
      core.setLogger((d) => self.postMessage({ type: 'log', data: d }));
      core.setProgress((d) => self.postMessage({ type: 'progress', data: d }));
    } else if (type === 'exec') {
      core.setTimeout(-1);
      core.exec(...data.args);
      res = core.ret;
      core.reset();
    } else if (type === 'write') {
      core.FS.writeFile(data.path, data.data);
    } else if (type === 'read') {
      const u = core.FS.readFile(data.path);
      self.postMessage({ id, type: 'ok', data: u }, [u.buffer]);
      return;
    } else if (type === 'unlink') {
      try { core.FS.unlink(data.path); } catch (_) {}
    } else if (type === 'mount') {
      try { core.FS.mkdir(data.dir); } catch (_) {}
      core.FS.mount(core.FS.filesystems.WORKERFS, { files: data.files }, data.dir);
    } else if (type === 'unmount') {
      try { core.FS.unmount(data.dir); } catch (_) {}
    }
    self.postMessage({ id, type: 'ok', data: res });
  } catch (err) {
    self.postMessage({ id, type: 'err', data: String((err && err.message) || err) });
  }
};
