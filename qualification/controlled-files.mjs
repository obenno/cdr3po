import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DIR = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;
const FILE = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
const RENAME_TOOL = '/usr/bin/gnumv';
const RENAME_TOOL_IDENTITY = {
  bytes: 133744,
  sha256: '540c8712b7ad853aa2e7c3613a391917040b5baed35cffc5e4980bfcb59282d3',
};

export const descriptorPath = (fd) => `/proc/self/fd/${fd}`;

export function openDirectoryPath(directory, { create = false } = {}) {
  const absolute = path.resolve(directory);
  let fd = fs.openSync('/', DIR);
  try {
    for (const component of absolute.split(path.sep).filter(Boolean)) {
      const child = path.join(descriptorPath(fd), component);
      let next;
      try {
        next = fs.openSync(child, DIR);
      } catch (error) {
        if (!create || error.code !== 'ENOENT') throw error;
        try { fs.mkdirSync(child, { mode: 0o700 }); } catch (mkdirError) {
          if (mkdirError.code !== 'EEXIST') throw mkdirError;
        }
        next = fs.openSync(child, DIR);
      }
      fs.closeSync(fd);
      fd = next;
    }
    assert.equal(fs.readlinkSync(descriptorPath(fd)), absolute, 'directory path changed during open');
    return fd;
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

export function openRegularFilePath(file) {
  const absolute = path.resolve(file);
  const parent = openDirectoryPath(path.dirname(absolute));
  try {
    const fd = fs.openSync(path.join(descriptorPath(parent), path.basename(absolute)), FILE);
    try {
      assert.ok(fs.fstatSync(fd).isFile(), 'controlled input must be a regular file');
      assert.equal(fs.readlinkSync(descriptorPath(fd)), absolute, 'controlled input path changed during open');
      return fd;
    } catch (error) {
      fs.closeSync(fd);
      throw error;
    }
  } finally {
    fs.closeSync(parent);
  }
}

export function identityForBytes(bytes) {
  return { bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

export function readBoundedFileDescriptor(fd, limit, label) {
  const before = fs.fstatSync(fd, { bigint: true });
  assert.ok(before.isFile(), `${label} must be a regular file`);
  assert.ok(before.size <= BigInt(limit), `${label} exceeds the configured byte limit`);
  const bytes = Buffer.alloc(Number(before.size));
  let offset = 0;
  while (offset < bytes.length) {
    const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
    assert.ok(read > 0, `${label} was truncated during read`);
    offset += read;
  }
  const after = fs.fstatSync(fd, { bigint: true });
  assert.ok(after.size === before.size && after.mtimeNs === before.mtimeNs && after.ctimeNs === before.ctimeNs,
    `${label} changed during read`);
  return bytes;
}

export function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

// GNU mv 9.7 uses renameat2(RENAME_NOREPLACE) with these options on the pinned platform.
// Disallow the copy fallback and execute the same inode we measured.
export function renameExclusive(parentFd, oldName, newName) {
  for (const name of [oldName, newName]) {
    assert.ok(name !== '' && name !== '.' && name !== '..' && name === path.basename(name),
      'evidence promotion requires a single path component');
  }
  const tool = openRegularFilePath(RENAME_TOOL);
  try {
    assert.deepEqual(identityForBytes(readBoundedFileDescriptor(tool, RENAME_TOOL_IDENTITY.bytes, 'promotion executable')),
      RENAME_TOOL_IDENTITY, 'promotion executable identity drift');
    const result = spawnSync('/proc/self/fd/4', [
      '--no-copy', '--no-target-directory', '--update=none-fail', '--',
      `/proc/self/fd/3/${oldName}`, `/proc/self/fd/3/${newName}`,
    ], {
      env: { LC_ALL: 'C', TZ: 'UTC' },
      stdio: ['ignore', 'ignore', 'ignore', parentFd, tool],
      timeout: 30_000,
    });
    assert.ok(!result.error && result.status === 0, 'exclusive evidence promotion failed');
  } finally {
    fs.closeSync(tool);
  }
}

function inspectTree(fd, modes, freeze) {
  for (const entry of fs.readdirSync(descriptorPath(fd), { withFileTypes: true })) {
    const child = path.join(descriptorPath(fd), entry.name);
    assert.ok(entry.isDirectory() || entry.isFile(), 'immutable evidence contains an unsupported entry or symbolic link');
    const childFd = fs.openSync(child, entry.isDirectory() ? DIR : FILE);
    try {
      if (entry.isDirectory()) inspectTree(childFd, modes, freeze);
      else {
        const stat = fs.fstatSync(childFd);
        assert.ok(stat.isFile() && stat.nlink === 1, 'immutable evidence file must have exactly one link');
        const mode = modes.executables && (stat.mode & 0o111) !== 0 ? 0o555 : 0o444;
        if (freeze) fs.fchmodSync(childFd, mode);
        assert.equal(fs.fstatSync(childFd).mode & 0o7777, mode, 'immutable evidence file mode drift');
      }
    } finally {
      fs.closeSync(childFd);
    }
  }
  if (freeze) fs.fchmodSync(fd, 0o555);
  assert.equal(fs.fstatSync(fd).mode & 0o7777, 0o555, 'immutable evidence directory mode drift');
}

export function freezeDirectory(fd, { executables = false } = {}) {
  inspectTree(fd, { executables }, true);
}

export function verifyFrozenDirectory(fd, { executables = false } = {}) {
  inspectTree(fd, { executables }, false);
}

export function removeDirectoryContents(fd) {
  // Changing a directory's mode requires a descriptor; unlinking a file does not
  // require changing its inode, and never dereferences a symbolic link.
  fs.fchmodSync(fd, 0o700);
  for (const entry of fs.readdirSync(descriptorPath(fd), { withFileTypes: true })) {
    const child = path.join(descriptorPath(fd), entry.name);
    if (!entry.isDirectory()) {
      fs.unlinkSync(child);
      continue;
    }
    const childFd = fs.openSync(child, DIR);
    try {
      removeDirectoryContents(childFd);
      assert.ok(sameFile(fs.fstatSync(childFd, { bigint: true }), fs.lstatSync(child, { bigint: true })), 'rollback directory identity changed');
      fs.rmdirSync(child);
    } finally {
      fs.closeSync(childFd);
    }
  }
}

export function createEvidenceStaging(outputPath, { stagingPath, allowEmptyDestination = false, expectedParentFd } = {}) {
  const output = path.resolve(outputPath);
  const parentPath = path.dirname(output);
  const parentFd = expectedParentFd === undefined
    ? openDirectoryPath(parentPath, { create: true })
    : fs.openSync(`${descriptorPath(expectedParentFd)}/.`, DIR);
  const anchoredParent = descriptorPath(parentFd);
  const outputName = path.basename(output);
  const anchoredOutput = path.join(anchoredParent, outputName);
  let emptyDestination;
  let stagingName;
  let createdStaging = false;
  let fd;
  let identity;
  try {
    assert.equal(fs.readlinkSync(anchoredParent), parentPath, 'evidence parent identity changed');
    const destination = lstatIfPresent(anchoredOutput);
    if (destination !== undefined) {
      assert.ok(allowEmptyDestination, 'evidence destination must not already exist');
      const target = fs.openSync(anchoredOutput, DIR);
      try {
        assert.equal(fs.readdirSync(descriptorPath(target)).length, 0, 'evidence destination must be empty');
        emptyDestination = fs.fstatSync(target, { bigint: true });
      } finally {
        fs.closeSync(target);
      }
    }
    if (stagingPath === undefined) {
      stagingName = path.basename(fs.mkdtempSync(path.join(anchoredParent, `.${outputName}.staging-`)));
      createdStaging = true;
    } else {
      const resolvedStaging = path.resolve(stagingPath);
      assert.equal(path.dirname(resolvedStaging), parentPath, 'evidence staging must be a sibling');
      stagingName = path.basename(resolvedStaging);
      assert.notEqual(stagingName, outputName, 'evidence staging must not match evidence destination');
      fs.mkdirSync(path.join(anchoredParent, stagingName), { mode: 0o700 });
      createdStaging = true;
    }
    fd = fs.openSync(path.join(anchoredParent, stagingName), DIR);
    identity = fs.fstatSync(fd, { bigint: true });
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    if (createdStaging && stagingName !== undefined) {
      try { fs.rmdirSync(path.join(anchoredParent, stagingName)); } catch {}
    }
    fs.closeSync(parentFd);
    throw error;
  }
  const anchoredStaging = path.join(anchoredParent, stagingName);
  const staging = path.join(parentPath, stagingName);
  function assertLocation(file, anchored) {
    assert.equal(fs.readlinkSync(anchoredParent), parentPath, 'evidence parent identity changed');
    assert.ok(sameFile(identity, fs.lstatSync(anchored, { bigint: true })), 'evidence directory identity changed');
    assert.equal(fs.readlinkSync(descriptorPath(fd)), file, 'evidence directory path changed');
  }
  return {
    fd,
    path: staging,
    assertStaged() { assertLocation(staging, anchoredStaging); },
    assertPublished() { assertLocation(output, anchoredOutput); },
    promote(freezeOptions) {
      this.assertStaged();
      verifyFrozenDirectory(fd, freezeOptions);
      let removedEmptyMode;
      if (emptyDestination !== undefined) {
        const current = lstatIfPresent(anchoredOutput);
        assert.ok(current && sameFile(emptyDestination, current), 'empty evidence destination identity changed');
        removedEmptyMode = Number(emptyDestination.mode & 0o777n);
        fs.rmdirSync(anchoredOutput);
      }
      try {
        renameExclusive(parentFd, stagingName, outputName);
        this.assertPublished();
      } catch (error) {
        if (removedEmptyMode !== undefined && lstatIfPresent(anchoredOutput) === undefined) {
          try { fs.mkdirSync(anchoredOutput, { mode: removedEmptyMode }); } catch {}
        }
        throw error;
      }
    },
    rollback() {
      // Find our inode even when the parent or staging entry was renamed. Do not
      // chmod, descend into, or remove a replacement in the original pathname.
      removeDirectoryContents(fd);
      for (const name of fs.readdirSync(anchoredParent)) {
        const entry = path.join(anchoredParent, name);
        const metadata = lstatIfPresent(entry);
        if (metadata && sameFile(identity, metadata)) {
          fs.rmdirSync(entry);
          return;
        }
      }
    },
    close() {
      fs.closeSync(fd);
      fs.closeSync(parentFd);
    },
  };
}

function lstatIfPresent(file) {
  try { return fs.lstatSync(file, { bigint: true }); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}
