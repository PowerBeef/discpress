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

function u8(view, offset, length) {
  return new Uint8Array(view.buffer, view.byteOffset + offset, length);
}

async function loadModule(msg) {
  if (wasmModule) return wasmModule;
  if (msg.wasmModule instanceof WebAssembly.Module) wasmModule = msg.wasmModule;
  else wasmModule = await WebAssembly.compile(msg.wasmBytes);
  return wasmModule;
}

function instantiate(extra) {
  return new Promise(function (resolve, reject) {
    var opts = {
      noInitialRun: true,
      instantiateWasm: function (imports, receive) {
        WebAssembly.instantiate(wasmModule, imports).then(function (inst) { receive(inst, wasmModule); },
          function (err) { reject(new Error('Could not start WebAssembly: ' + err)); });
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

