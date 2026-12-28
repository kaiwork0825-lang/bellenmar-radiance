// Shared C++ and Rust kernel for the browser. No cross-origin isolation required.
(() => {
  'use strict';
  let core;
  const view = () => new DataView(core.memory.buffer);
  const badFD = () => 8;
  const wasi = {
    // Reactor imports only. No access to the filesystem or host environment.
    environ_sizes_get(count, size) {
      const v = view();
      v.setUint32(count, 0, true);
      v.setUint32(size, 0, true);
      return 0;
    },
    environ_get: () => 0,
    sched_yield: () => 0,
    clock_time_get(clock, _precision, at) {
      const ms = clock === 0 ? Date.now() : performance.now();
      view().setBigUint64(at, BigInt(Math.trunc(ms * 1e6)), true);
      return 0;
    },
    fd_write(fd, ptr, len, written) {
      if (fd !== 1 && fd !== 2) return badFD();
      const v = view();
      let message = '', total = 0;
      for (let i = 0; i < len; i++) {
        const start = v.getUint32(ptr + 8 * i, true);
        const n = v.getUint32(ptr + 8 * i + 4, true);
        message += new TextDecoder().decode(new Uint8Array(core.memory.buffer, start, n));
        total += n;
      }
      (fd === 2 ? console.error : console.log)(message);
      v.setUint32(written, total, true);
      return 0;
    },
    fd_seek: badFD,
    fd_close: badFD,
    fd_prestat_get: badFD,
    fd_prestat_dir_name: badFD,
    poll_oneoff: () => 52,
    proc_exit(code) { throw new Error('Eclipse kernel exited: ' + code); }
  };

  const url = new URL('kernel.wasm', document.currentScript.src || document.baseURI);
  const ready = (async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error('kernel.wasm HTTP ' + response.status);
    const {instance} = await WebAssembly.instantiate(await response.arrayBuffer(), {wasi_snapshot_preview1:wasi});
    core = instance.exports;
    core._initialize();
  })();

  const empty = new Uint8Array();
  function compute(op, src, length) {
    if (!core) throw new Error('EclipseWeb.ready must resolve before compute()');
    const encoded = typeof src === 'string';
    if (src == null && op === 0) src = empty;
    if (src instanceof ArrayBuffer) src = new Uint8Array(src);
    const byteLength = encoded
      ? (src.length / 4 * 3 - (src.endsWith('==') ? 2 : src.endsWith('=') ? 1 : 0))
      : src?.byteLength;
    if ((!encoded && !ArrayBuffer.isView(src)) || !Number.isInteger(byteLength) || byteLength < 0 || (byteLength & 3)) {
      throw new TypeError('EclipseWeb.compute expects packed float bytes for op ' + op);
    }
    if (!Number.isInteger(length) || length < 0 || length > 4194304 || byteLength > 16777216) {
      throw new RangeError('EclipseWeb.compute: invalid array size');
    }
    if (!length) return empty;
    const n = byteLength / 4;
    const start = core.reserve(n, length);
    if (!start) throw new RangeError('EclipseWeb.reserve failed');
    const target = new Uint8Array(core.memory.buffer, start, byteLength);
    if (encoded) {
      // Decode directly into the Wasm arena on modern browsers.
      if (target.setFromBase64) {
        const {read, written} = target.setFromBase64(src);
        if (read !== src.length || written !== byteLength) throw new Error('Truncated kernel input');
      } else if (Uint8Array.fromBase64) {
        target.set(Uint8Array.fromBase64(src));
      } else {
        const raw = atob(src);
        for (let i = 0; i < raw.length; ++i) target[i] = raw.charCodeAt(i);
      }
    } else {
      target.set(src instanceof Uint8Array ? src : new Uint8Array(src.buffer, src.byteOffset, byteLength));
    }
    if (!core.solve(op, n, length)) throw new Error('EclipseWeb.solve failed');
    // Solver may grow memory. Return a fresh view, consumed immediately by Godot.
    return new Uint8Array(core.memory.buffer, start + n * 4, length * 4);
  }
  window.EclipseWeb = Object.freeze({ready, compute, compute64:compute});
})();

