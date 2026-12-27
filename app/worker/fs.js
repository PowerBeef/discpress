/* ---------------- Emscripten filesystem driver ---------------- */

function makeFS(FS) {
  function fail(code) { throw new FS.ErrnoError(code); }
  function wrap(fn) {
    try { return fn(); }
    catch (e) {
      if (e && typeof e.errno === 'number' && !(e instanceof FS.ErrnoError)) fail(e.errno);
      throw e;
    }
  }
  function findKey(parent, name) {
    if (parent.contents[name]) return name;
    var lower = name.toLowerCase();
    for (var k in parent.contents) if (k.toLowerCase() === lower) return k;
    return null;
  }
  var CHDFS = {
    mount: function (mount) {
      var root = CHDFS.createNode(null, '/', DIR_MODE, null);
      (mount.opts.files || []).forEach(function (f) {
        CHDFS.createNode(root, f.name, f.store && f.store.readonly ? RO_FILE_MODE : FILE_MODE, f.store);
      });
      return root;
    },
    createNode: function (parent, name, mode, store) {
      var node = FS.createNode(parent, name, mode, 0);
      node.node_ops = CHDFS.node_ops;
      node.stream_ops = CHDFS.stream_ops;
      node.atime = node.mtime = node.ctime = Date.now();
      if (FS.isDir(mode)) node.contents = Object.create(null);
      else { node.store = store; store.name = name; }
      if (parent) parent.contents[name] = node;
      return node;
    },
    node_ops: {
      getattr: function (node) {
        var size = FS.isDir(node.mode) ? 4096 : node.store.sizeV;
        return {
          dev: 1, ino: node.id, mode: node.mode, nlink: 1, uid: 0, gid: 0, rdev: 0, size: size,
          atime: new Date(node.atime), mtime: new Date(node.mtime), ctime: new Date(node.ctime),
          blksize: 4096, blocks: Math.ceil(size / 4096)
        };
      },
      setattr: function (node, attr) {
        ['mode', 'atime', 'mtime', 'ctime'].forEach(function (k) { if (attr[k] != null) node[k] = attr[k]; });
        if (attr.size != null && !FS.isDir(node.mode)) {
          if (node.store.readonly) fail(ERR.EPERM);
          wrap(function () { node.store.truncate(attr.size); });
        }
      },
      lookup: function (parent, name) {
        var k = findKey(parent, name);
        if (k !== null) return parent.contents[k];
        fail(ERR.ENOENT);
      },
      mknod: function (parent, name, mode, dev) {
        var backing = parent.mount && parent.mount.opts.backing;
        if (!backing) fail(ERR.EPERM);
        if (FS.isDir(mode)) return CHDFS.createNode(parent, name, DIR_MODE, null);
        return CHDFS.createNode(parent, name, FILE_MODE, backing.create(name));
      },
      rename: function (oldNode, newDir, newName) {
        var backing = newDir.mount && newDir.mount.opts.backing;
        if (!backing || (oldNode.store && oldNode.store.readonly)) fail(ERR.EPERM);
        var oldKey = findKey(oldNode.parent, oldNode.name);
        var exKey = findKey(newDir, newName);
        var existing = exKey !== null ? newDir.contents[exKey] : null;
        if (existing && existing !== oldNode) {
          if (FS.isDir(existing.mode) && Object.keys(existing.contents).length) fail(ERR.ENOTEMPTY);
          if (existing.store) {
            if (existing.store.readonly) fail(ERR.EPERM);
            existing.store.deleted = true;
            try { if (existing.store.discard) existing.store.discard(); else existing.store.truncate(0); } catch (e) { /* ignore */ }
          }
          FS.hashRemoveNode(existing);
          delete newDir.contents[exKey];
        }
        if (oldKey !== null) delete oldNode.parent.contents[oldKey];
        newDir.contents[newName] = oldNode;
        oldNode.name = newName;
        if (oldNode.store) oldNode.store.name = newName;
      },
      unlink: function (parent, name) {
        var k = findKey(parent, name);
        var node = k !== null ? parent.contents[k] : null;
        if (node && node.store) {
          if (node.store.readonly) fail(ERR.EPERM);
          node.store.deleted = true;
          try { if (node.store.discard) node.store.discard(); else node.store.truncate(0); } catch (e) { /* ignore */ }
        }
        if (k !== null) delete parent.contents[k];
      },
      rmdir: function (parent, name) {
        var backing = parent.mount && parent.mount.opts.backing;
        if (!backing) fail(ERR.EPERM);
        var k = findKey(parent, name);
        var node = k !== null ? parent.contents[k] : null;
        if (node && Object.keys(node.contents).length) fail(ERR.ENOTEMPTY);
        if (k !== null) delete parent.contents[k];
      },
      readdir: function (node) { return ['.', '..'].concat(Object.keys(node.contents)); },
      symlink: function () { fail(ERR.EPERM); }
    },
    stream_ops: {
      read: function (stream, buffer, offset, length, position) {
        if (length <= 0) return 0;
        return wrap(function () { return stream.node.store.read(u8(buffer, offset, length), position, length); });
      },
      write: function (stream, buffer, offset, length, position) {
        var store = stream.node.store;
        if (store.readonly) fail(ERR.EPERM);
        if (length <= 0) return 0;
        stream.node.mtime = Date.now();
        return wrap(function () { return store.write(u8(buffer, offset, length), position); });
      },
      llseek: function (stream, offset, whence) {
        var position = offset;
        if (whence === 1) position += stream.position;
        else if (whence === 2 && FS.isFile(stream.node.mode)) position += stream.node.store.sizeV;
        if (position < 0) fail(ERR.EINVAL);
        return position;
      }
    }
  };
  return CHDFS;
}

