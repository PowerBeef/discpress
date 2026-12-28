/* chdman web worker: runs one chdman command (role "job"), or compresses and decompresses
   hunks for another worker (role "helper"). Appended after the Emscripten glue (createChdman). */
'use strict';

var ERR = { ENOENT: 44, EPERM: 63, EIO: 29, EINVAL: 28, EEXIST: 20, ENOTEMPTY: 55, ENOSPC: 51, EISDIR: 31 };
var S_IFDIR = 0o040000, S_IFREG = 0o100000;
var DIR_MODE = S_IFDIR | 0o777, FILE_MODE = S_IFREG | 0o777, RO_FILE_MODE = S_IFREG | 0o555;
var BLOCK = 1 << 20;
// an error for people: the stores throw {errno} objects, which print as "[object Object]"
function errText(err) {
  if (err && typeof err.errno === 'number') {
    return err.errno === ERR.ENOSPC ? 'the browser\u2019s storage is full. Free some space, or delete earlier results (Settings \u2192 Free temporary storage), and try again'
      : err.errno === ERR.EIO ? 'a file could not be read or written' : 'file system error ' + err.errno;
  }
  return String(err && err.message || err);
}
var wasmModule = null;
var syncReader = null;

function getReader() {
  if (!syncReader) syncReader = new FileReaderSync();
  return syncReader;
}

// The bytes of a Blob from `from` to `to`: all of them, or an error. A file can shrink or go away after it was
// picked. Most browsers then fail the read, but Firefox's Blob.arrayBuffer() gives fewer bytes, or none, and
// what's missing would become zeros in the CHD.
function allOf(buf, from, to) {
  if (buf.byteLength !== to - from) throw new Error('the file is shorter than it was when it was added');
  return new Uint8Array(buf);
}
function readNow(blob, from, to) { return allOf(getReader().readAsArrayBuffer(blob.slice(from, to)), from, to); }
async function readSoon(blob, from, to) { return allOf(await blob.slice(from, to).arrayBuffer(), from, to); }

function u8(view, offset, length) {
  return new Uint8Array(view.buffer, view.byteOffset + offset, length);
}

async function loadModule(msg) {
  if (wasmModule) return wasmModule;
  if (msg.wasmModule instanceof WebAssembly.Module) wasmModule = msg.wasmModule;
  else wasmModule = await WebAssembly.compile(msg.wasmBytes);
  return wasmModule;
}

// Firefox before 159 crashes the tab when a worker is terminated while it starts its WebAssembly. So the page
// waits for 'wasm-ready' before it terminates a worker that it gave the engine (Engine.stop in app/ui.js), and
// asks for it with 'stop'. A worker told to stop doesn't start anything any more: it waits for its end.
var starting = false, stopping = false;
function stopWorker() {
  stopping = true;
  if (!starting) postMessage({ type: 'wasm-ready' });
}
function instantiate(extra) {
  return new Promise(function (resolve, reject) {
    if (stopping) return;
    starting = true;
    function over() { starting = false; postMessage({ type: 'wasm-ready' }); }
    var opts = {
      noInitialRun: true,
      instantiateWasm: function (imports, receive) {
        WebAssembly.instantiate(wasmModule, imports).then(function (inst) { over(); if (!stopping) receive(inst, wasmModule); },
          function (err) { over(); reject(new Error('Could not start WebAssembly: ' + err)); });
        return {};
      },
      locateFile: function (p) { return p; },
      print: function () {},
      printErr: function () {}
    };
    for (var k in extra) opts[k] = extra[k];
    createChdman(opts).then(resolve, reject);
  });
}

