import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { identityForBytes, openRegularFilePath, readBoundedFileDescriptor } from "../controlled-files.mjs";
import { auditNetworkTrace, PINNED_RUNTIME_ROOT, runNetworkConfinement } from "../distribution/network-confinement.mjs";
import { isOutsidePath } from "../distribution/storage-control.mjs";
import { decodeUtf8, QUALIFICATION_PROCESS_ENVIRONMENT } from "./subprocess.mjs";

const RUNTIME_ROOT = path.join(PINNED_RUNTIME_ROOT, "qualification");
const NODE = path.join(RUNTIME_ROOT, "bin/node");
const NATIVE = path.join(RUNTIME_ROOT, "bin/native");
const LDD_EXECUTABLE = "/usr/bin/ldd";
const MAX_SHARED_LIBRARY_BYTES = 256 * 1024 * 1024;
const SHARED_LIBRARY_NAME = /^lib.*\.so(?:\.|$)/u;

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isWithinDirectory(root, candidate) {
  const relation = path.relative(root, candidate);
  return relation !== "" && !isOutsidePath(relation);
}

function discoverRuntimeLibraries(executables, libDir, label) {
  const libStat = fs.lstatSync(libDir, { throwIfNoEntry: false });
  if (libStat === undefined) return [];
  assert.ok(libStat.isDirectory() || libStat.isSymbolicLink(), `${label} runtime library root is not a directory`);
  const libReal = fs.realpathSync.native(libDir);
  const discovered = new Map();
  for (const executable of executables) {
    const result = spawnSync(LDD_EXECUTABLE, [executable], {
      encoding: null,
      env: QUALIFICATION_PROCESS_ENVIRONMENT,
      maxBuffer: 4 * 1024 * 1024,
      timeout: 30_000,
    });
    assert.ok(!result.error, `${label} failed to inspect shared libraries with ldd: ${result.error?.message}`);
    assert.ok(!result.signal, `${label} ldd terminated by signal ${result.signal}`);
    const stdout = decodeUtf8(Buffer.from(result.stdout ?? []), `${label} ldd stdout`);
    const stderr = decodeUtf8(Buffer.from(result.stderr ?? []), `${label} ldd stderr`);
    if (result.status !== 0) {
      if (/not a dynamic executable|statically linked/u.test(`${stdout}\n${stderr}`)) continue;
      throw new Error(`${label} ldd exited ${result.status}`);
    }
    for (const line of stdout.split("\n")) {
      assert.ok(!/=>\s+not found/u.test(line), `${label} has unresolved shared library: ${line.trim()}`);
      const arrow = line.match(/^\s*(\S+)\s+=>\s+(\/\S+)\s+\(/u);
      if (!arrow) continue;
      const [, soname, resolvedPath] = arrow;
      const lexicalPath = path.resolve(resolvedPath);
      const canonicalPath = fs.realpathSync.native(lexicalPath);
      const underLib = isWithinDirectory(libDir, lexicalPath) || isWithinDirectory(libReal, canonicalPath);
      if (!underLib) continue;
      assert.ok(
        isWithinDirectory(libReal, canonicalPath),
        `${label} shared library escapes pinned runtime lib root: ${soname}`,
      );
      assert.ok(
        soname === path.basename(soname) && SHARED_LIBRARY_NAME.test(soname),
        `${label} shared library name is unsafe: ${soname}`,
      );
      const previous = discovered.get(soname);
      if (previous !== undefined) {
        assert.equal(previous, canonicalPath, `${label} conflicting shared library target for ${soname}`);
      } else {
        discovered.set(soname, canonicalPath);
      }
    }
  }
  return [...discovered.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([name, target]) => ({ name, target }));
}

export function measureRuntimeLibraries(executables, libDir, label) {
  const required = discoverRuntimeLibraries(executables, libDir, label);
  const measured = [];
  for (const { name, target } of required) {
    const fd = openRegularFilePath(target);
    try {
      const bytes = readBoundedFileDescriptor(fd, MAX_SHARED_LIBRARY_BYTES, `${label} shared library ${name}`);
      measured.push({ name, path: target, ...identityForBytes(bytes) });
    } finally {
      fs.closeSync(fd);
    }
  }
  return measured;
}

function indexExpectedRuntimeLibraries(expectedRuntimeLibraries, label) {
  if (expectedRuntimeLibraries === undefined) return undefined;
  assert.ok(Array.isArray(expectedRuntimeLibraries), `${label} expected runtime libraries must be an array`);
  const expectedByName = new Map();
  for (const entry of expectedRuntimeLibraries) {
    assert.ok(
      entry && typeof entry === "object" && !Array.isArray(entry),
      `${label} expected shared library entry is malformed`,
    );
    assert.ok(
      typeof entry.name === "string" && entry.name === path.basename(entry.name) && SHARED_LIBRARY_NAME.test(entry.name),
      `${label} expected shared library name is malformed: ${entry.name}`,
    );
    assert.ok(!expectedByName.has(entry.name), `${label} duplicate expected shared library: ${entry.name}`);
    assert.ok(
      Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 && typeof entry.sha256 === "string" && /^[0-9a-f]{64}$/u.test(entry.sha256),
      `${label} expected shared library identity is malformed: ${entry.name}`,
    );
    if (entry.path !== undefined) {
      assert.ok(
        typeof entry.path === "string" && path.isAbsolute(entry.path) && path.normalize(entry.path) === entry.path,
        `${label} expected shared library path is malformed: ${entry.name}`,
      );
    }
    expectedByName.set(entry.name, entry);
  }
  return expectedByName;
}

export function runConfinedQualification({
  node,
  native,
  nodeExecutions = 1,
  args,
  inputs,
  runtimeLibraries: expectedRuntimeLibraries,
  tracePrefix,
  label,
  timeout,
  maxBuffer,
}) {
  const descriptors = [];
  // Bubblewrap adds PWD; the top-level runner execs itself once to restore the exact environment.
  const expectedExecutableCounts = { [NODE]: nodeExecutions + 1 };
  const inheritedFileBinds = [];
  const pin = (expected, destination) => {
    const fd = openRegularFilePath(expected.path);
    inheritedFileBinds.push({ fd: 3 + descriptors.length, path: destination });
    descriptors.push(fd);
    const bytes = readBoundedFileDescriptor(fd, expected.bytes, `${label} executable`);
    assert.deepEqual(identityForBytes(bytes), { bytes: expected.bytes, sha256: expected.sha256 }, `${label} executable identity drift`);
  };
  try {
    pin(node, NODE);
    if (native !== undefined) {
      pin(native, NATIVE);
      expectedExecutableCounts[NATIVE] = native.executions;
    }
    const readablePaths = inputs.map((input) => input.path);
    for (const input of inputs) pin(input, input.path);
    const lib = path.join(path.dirname(path.dirname(node.path)), "lib");
    const requiredLibraries = discoverRuntimeLibraries(
      native !== undefined ? [node.path, native.path] : [node.path],
      lib,
      label,
    );
    const expectedByName = indexExpectedRuntimeLibraries(expectedRuntimeLibraries, label);
    const runtimeLibraries = [];
    for (const { name, target } of requiredLibraries) {
      const fd = openRegularFilePath(target);
      inheritedFileBinds.push({ fd: 3 + descriptors.length, path: path.join(RUNTIME_ROOT, "lib", name) });
      descriptors.push(fd);
      const bytes = readBoundedFileDescriptor(fd, MAX_SHARED_LIBRARY_BYTES, `${label} shared library ${name}`);
      const measured = identityForBytes(bytes);
      if (expectedByName !== undefined) {
        const expected = expectedByName.get(name);
        assert.ok(expected !== undefined, `${label} unexpected shared library ${name}`);
        if (expected.path !== undefined) {
          assert.equal(target, expected.path, `${label} shared library path drift: ${name}`);
        }
        assert.deepEqual(
          measured,
          { bytes: expected.bytes, sha256: expected.sha256 },
          `${label} shared library identity drift: ${name}`,
        );
      }
      runtimeLibraries.push({ name, path: target, ...measured });
    }
    if (expectedByName !== undefined) {
      assert.equal(
        runtimeLibraries.length,
        expectedByName.size,
        `${label} shared library set drift`,
      );
    }
    const runtimeArgs = args.map((value) => value === native?.path ? NATIVE : value);
    const invocation = { argv: [NODE, ...runtimeArgs], cwd: '/', environment: QUALIFICATION_PROCESS_ENVIRONMENT };
    const { confined, result } = runNetworkConfinement(
      NODE,
      runtimeArgs,
      {
        cwd: "/",
        env: QUALIFICATION_PROCESS_ENVIRONMENT,
        inheritedFileBinds,
        inheritedFileDescriptors: descriptors,
        maxBuffer,
        pinnedRuntimeMounts: [],
        readablePaths,
        redactExecArguments: true,
        timeout,
        tracePrefix,
      },
    );
    if (result.error || result.signal || result.status !== 0 || result.stderr?.length !== 0) {
      throw new Error(`${label} failed in qualification confinement`);
    }
    const audit = auditNetworkTrace(tracePrefix, {
      bubblewrapExec: confined.bubblewrapExec,
      bootstrapReexec: NODE,
      expectedExecutableCounts,
      privateRuntimePaths: [RUNTIME_ROOT],
      readablePaths,
    });
    return { stdout: result.stdout, audit, invocation, runtimeLibraries };
  } finally {
    for (const fd of descriptors) fs.closeSync(fd);
  }
}
