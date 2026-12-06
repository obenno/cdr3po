import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { decodeUtf8 } from '../candidate/subprocess.mjs';
import {
  descriptorPath,
  identityForBytes,
  openDirectoryPath,
  openRegularFilePath,
  readBoundedFileDescriptor,
} from '../controlled-files.mjs';
import { matchProhibitedCommandArgv } from './audits.mjs';
import { assertNoSymlinkComponents, isOutsidePath } from './storage-control.mjs';

const NETWORK_SYSCALL = /^(?:socket|socketpair|bind|listen|accept|accept4|connect|sendto|sendmsg|sendmmsg|recvfrom|recvmsg|recvmmsg|getsockname|getpeername|shutdown)\(/u;
const SUCCESSFUL_FILE_OPEN = /^(?:open|openat|openat2)\(.*\)\s+= (?:0|[1-9]\d*)(?:<.*>)?$/u;
const PROCESS_SYSCALL = /^(?:execve|execveat|clone|clone3|fork|vfork)\(/u;
const PROCESS_CREATION_SYSCALL = /^(?:clone|clone3|fork|vfork)\(/u;
const SUCCESSFUL_EXEC = /^(?:execve|execveat)\(.*\)\s+= 0$/u;
const UNFINISHED_SYSCALL = /^([a-zA-Z0-9_]+)\((.*?) ?<unfinished \.\.\.>$/u;
const RESUMED_SYSCALL = /^<\.\.\. ([a-zA-Z0-9_]+) resumed>(.*)$/u;
const ALLOWED_SOCKET_FAMILIES = new Set(['AF_INET', 'AF_INET6', 'AF_UNIX', 'AF_NETLINK']);
const CRITICAL_UNFINISHED_SYSCALLS = new Set([
  'socket',
  'socketpair',
  'open',
  'openat',
  'openat2',
  'accept',
  'accept4',
  'recvfrom',
  'recvmsg',
  'recvmmsg',
  'connect',
  'bind',
  'sendto',
  'sendmsg',
  'sendmmsg',
  'execve',
  'execveat',
  'clone',
  'clone3',
  'fork',
  'vfork',
]);
const LOOPBACK_IPV4 = /^127(?:\.\d{1,3}){3}$/u;
const LOOPBACK_IPV4_MAPPED_IPV6 = /^::ffff:127(?:\.\d{1,3}){3}$/u;
const MAX_TRACE_FILE_BYTES = 64 * 1024 * 1024;
export const NETWORK_CONFINEMENT_EXECUTABLES = Object.freeze({
  bubblewrap: '/usr/bin/bwrap',
  strace: '/usr/bin/strace',
});
export const NETWORK_TRACE_DIRECTORY_NAME = '.network-traces';
export const PINNED_RUNTIME_ROOT = '/run/cdr3po-pinned';
export const NETWORK_CONFINEMENT_EXECUTABLE_IDENTITIES = Object.freeze({
  bubblewrap: Object.freeze({
    bytes: 80424,
    sha256: '523da3e7399044be5163aee6f57a77a6bef7454376e28f0a0627920bae1b76b6',
  }),
  strace: Object.freeze({
    bytes: 2370264,
    sha256: 'f47342683309e807bca57d6d89b82f94a9b39aa614e9c28c2b67cefbc35eee58',
  }),
});
export const NETWORK_CONFINEMENT_EXECUTABLE_VERSIONS = Object.freeze({
  bubblewrap: 'bubblewrap 0.11.1',
  strace: 'strace -- version 6.19',
});

export function networkConfinementCommand(
  command,
  args,
  {
    tracePrefix,
    writablePaths = [],
    readablePaths = [],
    inheritedFileBinds = [],
    pinnedRuntimeMounts = [],
    environment = {},
    redactExecArguments = false,
  } = {},
) {
  confinementExecutableIdentities();
  assert.ok(typeof tracePrefix === 'string' && tracePrefix.length > 0, 'network trace prefix is required');
  const trace = path.resolve(tracePrefix);
  const traceDirectory = path.dirname(trace);
  assertNoSymlinkComponents(traceDirectory, 'network trace directory');
  assert.equal(
    fs.realpathSync.native(traceDirectory),
    traceDirectory,
    `network trace directory must be canonical: ${traceDirectory}`,
  );
  assert.equal(
    fs.lstatSync(traceDirectory).isSymbolicLink(),
    false,
    `network trace directory must not be a symbolic link: ${traceDirectory}`,
  );
  const resolvedReadablePaths = readablePaths.map((candidate) => path.resolve(candidate));
  const resolvedWritablePaths = writablePaths.map((candidate) => path.resolve(candidate));
  const inheritedWritableDestinations = new Set(
    inheritedFileBinds
      .filter((bind) => bind?.writable === true && typeof bind?.path === 'string' && bind.path.length > 0)
      .map((bind) => path.resolve(bind.path)),
  );
  const writableBinds = resolvedWritablePaths.flatMap((writable) => {
    assertNoSymlinkComponents(writable, `writable confinement path ${writable}`);
    const metadata = fs.lstatSync(writable);
    assert.ok(metadata.isDirectory() || metadata.isFile(), `writable confinement path is unsupported: ${writable}`);
    const canonicalWritable = fs.realpathSync.native(writable);
    const traceRelation = path.relative(canonicalWritable, trace);
    const writableRelation = path.relative(traceDirectory, canonicalWritable);
    assert.ok(
      isOutsidePath(traceRelation) && isOutsidePath(writableRelation),
      `network trace must be outside writable confinement paths: ${trace}`,
    );
    if (inheritedWritableDestinations.has(writable)) return [];
    return [Object.freeze(['--bind', writable, writable])];
  });
  const baseReadablePaths = [
    '/usr',
    '/etc/ld.so.cache',
    '/etc/ld.so.conf',
    '/etc/ld.so.conf.d',
    '/etc/group',
    '/etc/nsswitch.conf',
    '/etc/passwd',
    '/etc/ssl',
    '/etc/ca-certificates',
    '/var/cache/fontconfig',
    ...resolvedReadablePaths,
  ];
  const outerAccessiblePaths = new Set();
  const nestedReadOnlyCandidates = new Set();
  for (const candidate of baseReadablePaths) {
    if (resolvedWritablePaths.some((writable) => candidate === writable)) continue;
    if (resolvedWritablePaths.some((writable) => isContainedPath(writable, candidate))) {
      nestedReadOnlyCandidates.add(candidate);
    } else {
      outerAccessiblePaths.add(candidate);
    }
  }
  for (const bind of inheritedFileBinds) {
    const destination = path.resolve(bind?.path ?? '');
    for (const candidate of [...outerAccessiblePaths]) {
      if (isWithinOrEqualPath(destination, candidate)) outerAccessiblePaths.delete(candidate);
    }
    for (const candidate of [...nestedReadOnlyCandidates]) {
      if (isWithinOrEqualPath(destination, candidate)) nestedReadOnlyCandidates.delete(candidate);
    }
  }
  const deduplicateReadOnlyBinds = (candidatesSet) =>
    [...candidatesSet]
      .filter((candidate) => fs.existsSync(candidate))
      .sort(compareCodeUnits)
      .filter((candidate, index, candidates) =>
        !candidates.some((parent, parentIndex) =>
          parentIndex !== index && isContainedPath(parent, candidate)),
      )
      .map((candidate) => Object.freeze(['--ro-bind', candidate, candidate]));
  const readOnlyBinds = deduplicateReadOnlyBinds(outerAccessiblePaths);
  const nestedReadOnlyBinds = deduplicateReadOnlyBinds(nestedReadOnlyCandidates);
  const descriptorDestinations = new Set();
  const descriptorBinds = inheritedFileBinds.map((bind, index) => {
    const keys = Object.keys(bind ?? {}).sort();
    const isReadOnlyShape = keys.length === 2 && keys[0] === 'fd' && keys[1] === 'path';
    const isWritableShape = keys.length === 3 && keys[0] === 'fd' && keys[1] === 'path' && keys[2] === 'writable';
    assert.ok(isReadOnlyShape || isWritableShape, `inherited file bind ${index} keys drift`);
    if (isWritableShape) {
      assert.equal(typeof bind.writable, 'boolean', `inherited file bind ${index} writable flag drift`);
    }
    const writable = bind.writable === true;
    assert.ok(Number.isSafeInteger(bind.fd) && bind.fd >= 3, `inherited file bind ${index} fd drift`);
    const destination = path.resolve(bind.path);
    if (writable) {
      assert.ok(
        resolvedWritablePaths.includes(destination),
        `inherited writable file bind ${index} destination is outside declared writablePaths`,
      );
    } else {
      assert.ok(
        isWithinOrEqualPath(PINNED_RUNTIME_ROOT, destination) || resolvedReadablePaths.includes(destination) ||
          resolvedWritablePaths.some((candidate) => isWithinOrEqualPath(candidate, destination)),
        `inherited file bind ${index} destination is outside the declared confinement paths`,
      );
    }
    assert.equal(
      descriptorDestinations.has(destination),
      false,
      `inherited file bind ${index} destination is duplicated`,
    );
    descriptorDestinations.add(destination);
    return Object.freeze([writable ? '--bind-fd' : '--ro-bind-fd', String(bind.fd), destination]);
  });
  const runtimeMountDestinations = new Set();
  const normalizedRuntimeMounts = [];
  const runtimeMounts = pinnedRuntimeMounts.map((mount, index) => {
    assert.deepEqual(
      Object.keys(mount ?? {}).sort(),
      ['destination', 'source'],
      `pinned runtime mount ${index} keys drift`,
    );
    const source = path.resolve(mount.source);
    const destination = path.resolve(mount.destination);
    assert.ok(fs.existsSync(source), `pinned runtime mount ${index} source is missing`);
    assert.ok(
      isWithinOrEqualPath(PINNED_RUNTIME_ROOT, destination),
      `pinned runtime mount ${index} destination is outside the pinned runtime root`,
    );
    assert.equal(
      runtimeMountDestinations.has(destination),
      false,
      `pinned runtime mount ${index} destination is duplicated`,
    );
    runtimeMountDestinations.add(destination);
    normalizedRuntimeMounts.push(Object.freeze({ destination, source }));
    return Object.freeze(['--ro-bind', source, destination]);
  });
  const runtimeDirectories = pinnedRuntimeDirectories([
    ...descriptorDestinations,
    ...runtimeMountDestinations,
  ]);
  const environmentArguments = Object.entries(environment).map(([name, value], index) => {
    assert.match(name, /^[A-Z_][A-Z0-9_]*$/u, `confinement environment name ${index} drift`);
    assert.equal(typeof value, 'string', `confinement environment value ${name} drift`);
    return Object.freeze(['--setenv', name, value]);
  });
  return Object.freeze({
    command: NETWORK_CONFINEMENT_EXECUTABLES.strace,
    args: Object.freeze([
      '-ff',
      // Retain strace's exit status even for threads that made no selected syscalls.
      '-q',
      '-f',
      '-y',
      '-s',
      redactExecArguments ? '0' : '65535',
      '-e',
      redactExecArguments ? 'trace=network,process' : 'trace=network,process,open,openat,openat2',
      '-o',
      trace,
      NETWORK_CONFINEMENT_EXECUTABLES.bubblewrap,
      '--unshare-net',
      '--tmpfs',
      '/',
      '--dir',
      '/usr',
      '--symlink',
      'usr/bin',
      '/bin',
      '--symlink',
      'usr/lib',
      '/lib',
      '--symlink',
      'usr/lib64',
      '/lib64',
      '--dir',
      '/etc',
      '--dir',
      '/var',
      '--dir',
      '/var/cache',
      '--dir',
      '/home',
      '--dir',
      '/data',
      '--dir',
      '/data/tmp',
      '--dir',
      '/data/tmp/opencode',
      ...readOnlyBinds.flat(),
      '--tmpfs',
      '/run',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      ...runtimeDirectories.flatMap((directory) => ['--dir', directory]),
      ...runtimeMounts.flat(),
      ...writableBinds.flat(),
      ...nestedReadOnlyBinds.flat(),
      ...descriptorBinds.flat(),
      ...environmentArguments.flat(),
      '--',
      command,
      ...args,
    ]),
    tracePrefix: trace,
    readablePaths: Object.freeze(resolvedReadablePaths),
    writablePaths: Object.freeze(resolvedWritablePaths),
    pinnedRuntimeMounts: Object.freeze(normalizedRuntimeMounts),
  });
}

export function runNetworkConfinement(
  command,
  args,
  {
    cwd,
    env,
    maxBuffer,
    timeout,
    inheritedFileDescriptors = [],
    beforeSpawn,
    ...confinementOptions
  },
) {
  const launch = openNetworkConfinement(command, args, { ...confinementOptions, inheritedFileDescriptors });
  try {
    if (beforeSpawn !== undefined) {
      assert.equal(process.env.NODE_TEST_CONTEXT, 'child-v8', 'network confinement before-spawn hook is test-only');
      beforeSpawn();
    }
    const { confined } = launch;
    const result = spawnSync(confined.command, confined.args, {
      cwd, env, encoding: null, maxBuffer, timeout,
      stdio: ['ignore', 'pipe', 'pipe', ...launch.descriptors],
    });
    return Object.freeze({ confined, result });
  } finally {
    launch.close();
  }
}

export function openNetworkConfinement(command, args, { inheritedFileDescriptors = [], ...options }) {
  const expectedFds = inheritedFileDescriptors.map((_, index) => 3 + index);
  const boundFds = (options.inheritedFileBinds ?? []).map((bind) => bind?.fd).sort((a, b) => a - b);
  assert.deepEqual(
    boundFds,
    expectedFds,
    'inherited file descriptors must match inherited file binds',
  );
  const plan = networkConfinementCommand(command, args, options);
  const tools = openConfinementTools();
  const straceFd = 3 + inheritedFileDescriptors.length;
  const bubblewrapFd = 4 + inheritedFileDescriptors.length;
  const straceExec = `/proc/self/fd/${straceFd}`;
  const bubblewrapExec = `/proc/self/fd/${bubblewrapFd}`;
  const confinementArgs = [...plan.args];
  confinementArgs[confinementArgs.indexOf(NETWORK_CONFINEMENT_EXECUTABLES.bubblewrap)] = bubblewrapExec;
  // Consume the host strace/bwrap descriptors inside bubblewrap before mounting
  // the clean /run tmpfs over them so neither FD leaks into the confined child.
  const runTmpfsIndex = confinementArgs.findIndex(
    (token, index) => token === '--tmpfs' && confinementArgs[index + 1] === '/run',
  );
  assert.ok(runTmpfsIndex >= 0, 'bubblewrap /run tmpfs mount is missing');
  confinementArgs.splice(
    runTmpfsIndex,
    0,
    '--ro-bind-fd',
    String(straceFd),
    '/run/.confinement-strace',
    '--ro-bind-fd',
    String(bubblewrapFd),
    '/run/.confinement-bwrap',
  );
  return Object.freeze({
    confined: Object.freeze({ ...plan, command: straceExec, args: Object.freeze(confinementArgs), bubblewrapExec }),
    descriptors: Object.freeze([...inheritedFileDescriptors, tools.descriptors.strace, tools.descriptors.bubblewrap]),
    close: tools.close,
  });
}

function pinnedRuntimeDirectories(destinations) {
  const directories = new Set([PINNED_RUNTIME_ROOT]);
  for (const destination of destinations) {
    let current = path.dirname(destination);
    while (isWithinOrEqualPath(PINNED_RUNTIME_ROOT, current)) {
      directories.add(current);
      if (current === PINNED_RUNTIME_ROOT) break;
      current = path.dirname(current);
    }
  }
  return Object.freeze([...directories].sort((left, right) => {
    const depth = left.split(path.sep).length - right.split(path.sep).length;
    return depth === 0 ? compareCodeUnits(left, right) : depth;
  }));
}

export function createNetworkTracePrefix(controlledRootInput) {
  assert.ok(
    typeof controlledRootInput === 'string' && controlledRootInput.length > 0,
    'controlled network trace root is required',
  );
  const controlledRoot = path.resolve(controlledRootInput);
  const controlledRelation = path.relative('/data/tmp/opencode', controlledRoot);
  assert.ok(
    controlledRelation !== '' && !isOutsidePath(controlledRelation),
    'network trace root is outside controlled storage',
  );
  assertNoSymlinkComponents(controlledRoot, 'network trace root');
  const networkTraceRoot = path.join(controlledRoot, NETWORK_TRACE_DIRECTORY_NAME);
  assertNoSymlinkComponents(networkTraceRoot, 'network trace root');
  const traceRootFd = openDirectoryPath(networkTraceRoot, { create: true });
  try {
    assert.equal(
      fs.realpathSync.native(networkTraceRoot),
      networkTraceRoot,
      'network trace root must be canonical',
    );
    assert.equal(
      fs.lstatSync(networkTraceRoot).isSymbolicLink(),
      false,
      'network trace root must not be a symbolic link',
    );
    const anchoredDirectory = fs.mkdtempSync(path.join(descriptorPath(traceRootFd), 'run-'));
    fs.chmodSync(anchoredDirectory, 0o700);
    return path.join(networkTraceRoot, path.basename(anchoredDirectory), 'trace');
  } finally {
    fs.closeSync(traceRootFd);
  }
}

export function confinementExecutableIdentities() {
  const tools = openConfinementTools();
  try {
    return tools.identities;
  } finally {
    tools.close();
  }
}

function openConfinementTools() {
  const identities = {};
  const descriptors = {};
  const close = () => {
    for (const fd of Object.values(descriptors)) fs.closeSync(fd);
  };
  try {
    for (const [name, executable] of Object.entries(NETWORK_CONFINEMENT_EXECUTABLES)) {
      const fd = openRegularFilePath(executable);
      descriptors[name] = fd;
      const expected = NETWORK_CONFINEMENT_EXECUTABLE_IDENTITIES[name];
      const actual = identityForBytes(readBoundedFileDescriptor(fd, expected.bytes, `${name} confinement executable`));
      assert.deepEqual(actual, expected, `${name} confinement executable identity drift`);
      identities[name] = Object.freeze({ ...actual, path: executable, version: NETWORK_CONFINEMENT_EXECUTABLE_VERSIONS[name] });
    }
    return { identities: Object.freeze(identities), descriptors, close };
  } catch (error) {
    close();
    throw error;
  }
}

export function auditNetworkTrace(
  tracePrefix,
  {
    retainRoot,
    recordedRetainRoot = retainRoot,
    readablePaths = [],
    writablePaths = [],
    privateRuntimePaths = [],
    pinnedRuntimeMounts = [],
    monitoredFileReads = [],
    bubblewrapExec = NETWORK_CONFINEMENT_EXECUTABLES.bubblewrap,
    bootstrapReexec,
    expectedExecutableCounts,
    allowNpmPack = false,
  } = {},
) {
  assert.equal(typeof allowNpmPack, 'boolean', 'allowNpmPack must be a boolean');
  assert.ok(bubblewrapExec === NETWORK_CONFINEMENT_EXECUTABLES.bubblewrap ||
    /^\/proc\/self\/fd\/[1-9]\d*$/u.test(bubblewrapExec), 'invalid bubblewrap trace executable');
  const isBubblewrapExec = (line) => SUCCESSFUL_EXEC.test(line) && line.startsWith(`execve("${bubblewrapExec}",`);
  const isRuntimeExec = (line) => SUCCESSFUL_EXEC.test(line) && !isBubblewrapExec(line);
  const prefix = path.resolve(tracePrefix);
  const traceFiles = networkTraceFiles(prefix);
  assert.ok(traceFiles.length > 0, `network trace is missing: ${prefix}`);
  const rawTraces = traceFiles.map((file) => {
    const bytes = readRegularTraceFile(file);
    const contents = decodeUtf8(bytes, `network trace ${path.basename(file)}`);
    return {
      file,
      bytes,
      contents,
      rawLines: contents.split('\n'),
      processId: traceProcessId(prefix, file),
    };
  });
  const reassembled = reassembleAllTraceFiles(rawTraces);
  const traces = rawTraces.map((entry, index) => {
    const lines = reassembled[index];
    return Object.freeze({
      file: entry.file,
      bytes: entry.bytes,
      contents: entry.contents,
      lines,
      processId: entry.processId,
      bubblewrapTrace: lines.some(isBubblewrapExec),
    });
  });
  const inheritedRuntimeProcessIds = runtimeDescendantProcessIds(traces, isRuntimeExec);
  const violations = [];
  let syscallCount = 0;
  let processSyscallCount = 0;
  let nonemptyTraceFileCount = 0;
  let nonemptyDescendantTraceCount = 0;
  let runtimeTraceCount = 0;
  let runtimeExecCount = 0;
  let runtimeProcessSyscallCount = 0;
  let internetSocketCount = 0;
  let bubblewrapTraceCount = 0;
  const families = new Set();
  const processIds = new Set();
  const executedArgv = [];
  const executedCalls = [];
  const monitoredReads = normalizeMonitoredFileReads(monitoredFileReads);
  const monitoredReadCounts = new Map(monitoredReads.map((entry) => [entry.id, 0]));
  for (const trace of traces) {
    const { file, lines, processId, bubblewrapTrace } = trace;
    // A terminal status alone does not establish runtime or descendant activity.
    const hasActivity = lines.some((line) => line.length > 0 && !line.startsWith('+++ '));
    let runtimeStarted = inheritedRuntimeProcessIds.has(processId);
    let runtimeEvidence = runtimeStarted && hasActivity;
    if (bubblewrapTrace) bubblewrapTraceCount += 1;
    if (hasActivity) nonemptyTraceFileCount += 1;
    if (!bubblewrapTrace && hasActivity) nonemptyDescendantTraceCount += 1;
    if (processId !== undefined) processIds.add(processId);
    for (const line of lines) {
      const processSyscall = PROCESS_SYSCALL.test(line);
      if (processSyscall) processSyscallCount += 1;
      if (isRuntimeExec(line)) {
        // With strace -s 0, executable paths remain visible but argument strings do not.
        const execution = expectedExecutableCounts === undefined
          ? parseExecCall(line)
          : parseRedactedExecCall(line);
        assert.ok(execution !== undefined, `runtime exec argv is malformed: ${path.basename(file)}`);
        executedArgv.push(execution.argv);
        executedCalls.push(execution);
        runtimeStarted = true;
        runtimeEvidence = true;
        runtimeExecCount += 1;
        runtimeProcessSyscallCount += 1;
        continue;
      }
      if (runtimeStarted && processSyscall) runtimeProcessSyscallCount += 1;
      if (runtimeStarted && SUCCESSFUL_FILE_OPEN.test(line)) {
        for (const monitored of monitoredReads) {
          if (fileOpenMatches(line, monitored.path)) {
            monitoredReadCounts.set(monitored.id, monitoredReadCounts.get(monitored.id) + 1);
          }
        }
      }
      if (!NETWORK_SYSCALL.test(line)) continue;
      syscallCount += 1;
      if (!runtimeStarted) continue;
      const parsed = parseSyscallArgs(line);
      const succeeded = syscallInitiatedOrSucceeded(line);
      if (parsed === undefined) {
        if (succeeded) {
          violations.push({ file: path.basename(file), rule: 'unparseable-network-syscall' });
        }
        continue;
      }
      const { name, args } = parsed;
      if (name === 'socket' || name === 'socketpair') {
        const domain = args[0]?.trim() ?? '';
        const family = /^AF_[A-Z0-9_]+$/u.test(domain) ? domain : undefined;
        if (family !== undefined) families.add(family);
        if (!succeeded) continue;
        if (family === undefined || !ALLOWED_SOCKET_FAMILIES.has(family)) {
          violations.push({ file: path.basename(file), rule: 'forbidden-socket-family' });
          continue;
        }
        if (family === 'AF_INET' || family === 'AF_INET6') {
          internetSocketCount += 1;
        }
        continue;
      }
      if (name === 'listen' || name === 'shutdown' || name === 'getsockname' || name === 'getpeername') {
        continue;
      }
      const extracted = extractNetworkAddressOperands(parsed);
      if (extracted.error !== undefined) {
        if (succeeded) {
          violations.push({ file: path.basename(file), rule: extracted.error });
        }
        continue;
      }
      for (const operand of extracted.operands) {
        const sockaddr = parseStraceStruct(operand);
        if (sockaddr === undefined) {
          if (succeeded) {
            violations.push({ file: path.basename(file), rule: 'unparseable-network-address' });
          }
          continue;
        }
        const familyToken = sockaddr.fields.get('sa_family');
        const family = familyToken !== undefined && /^AF_[A-Z0-9_]+$/u.test(familyToken)
          ? familyToken
          : undefined;
        if (family !== undefined) families.add(family);
        if (!succeeded) continue;
        if (family === undefined || !ALLOWED_SOCKET_FAMILIES.has(family)) {
          violations.push({ file: path.basename(file), rule: 'forbidden-socket-family' });
          continue;
        }
        if (family === 'AF_NETLINK') continue;
        if (family === 'AF_UNIX') {
          if (!isPrivateUnixSocketOperation(name, sockaddr, privateRuntimePaths)) {
            violations.push({ file: path.basename(file), rule: 'af-unix-forbidden' });
          }
          continue;
        }
        const value = extractInetAddress(sockaddr, family);
        if (value === undefined || value === '') {
          if (extracted.addressBearing) {
            internetSocketCount += 1;
            violations.push({ file: path.basename(file), rule: 'unparseable-inet-address' });
          }
          continue;
        }
        if (name === 'bind' && isUnspecifiedAddress(value, family)) continue;
        internetSocketCount += 1;
        if (!isLoopbackAddress(value, family)) {
          violations.push({ file: path.basename(file), rule: 'non-loopback-inet-address' });
        }
      }
    }
    if (runtimeEvidence) runtimeTraceCount += 1;
  }
  assert.equal(bubblewrapTraceCount, 1, `network trace does not contain exactly one bubblewrap process: ${prefix}`);
  if (bootstrapReexec !== undefined) {
    auditBootstrapReexec(traces, bootstrapReexec, isRuntimeExec, inheritedRuntimeProcessIds);
  }
  assert.ok(nonemptyTraceFileCount > 0, `network trace contains no process evidence: ${prefix}`);
  assert.ok(processSyscallCount > 0, `network trace contains no process syscall evidence: ${prefix}`);
  assert.ok(processIds.size >= 2, `network trace contains no descendant process trace evidence: ${prefix}`);
  assert.ok(
    nonemptyDescendantTraceCount > 0,
    `network trace contains no nonempty descendant process evidence: ${prefix}`,
  );
  assert.ok(runtimeExecCount > 0, `network trace contains no runtime exec evidence: ${prefix}`);
  assert.ok(runtimeTraceCount > 0, `network trace contains no runtime descendant trace evidence: ${prefix}`);
  assert.ok(
    runtimeProcessSyscallCount > 0,
    `network trace contains no runtime process syscall evidence: ${prefix}`,
  );
  assert.deepEqual(violations, [], `runtime network audit found ${violations.length} violation(s)`);
  if (expectedExecutableCounts !== undefined) {
    const counts = new Map();
    for (const [executable] of executedArgv) counts.set(executable, (counts.get(executable) ?? 0) + 1);
    const expected = Object.entries(expectedExecutableCounts);
    assert.ok(counts.size === expected.length && expected.every(([file, count]) => counts.get(file) === count),
      'private runtime executable path or count drift');
  }
  const processViolations = [];
  for (const [index, execution] of executedCalls.entries()) {
    for (const rule of matchProhibitedCommandArgv(execution.argv, { execPath: execution.pathname })) {
      if (allowNpmPack && rule === 'npm-pack') continue;
      processViolations.push({ execution: index, rule });
    }
  }
  assert.deepEqual(
    processViolations,
    [],
    `runtime process audit found ${processViolations.length} violation(s)`,
  );
  const retainedTraces = retainRoot === undefined
    ? null
    : retainNetworkTraceFiles(prefix, retainRoot, traces, recordedRetainRoot);
  return Object.freeze({
    schema: 'cdr3po.runtime-network-confinement/1',
    status: 'passed',
    mode: 'bubblewrap-unshared-network-namespace-with-strace-descendant-audit',
    filesystem: Object.freeze({
      schema: 'cdr3po.filesystem-confinement/1',
      readablePaths: Object.freeze(readablePaths.map((candidate) => path.resolve(candidate))),
      writablePaths: Object.freeze(writablePaths.map((candidate) => path.resolve(candidate))),
      privateRuntimePaths: Object.freeze(privateRuntimePaths.map((candidate) => path.resolve(candidate))),
      pinnedRuntimeMounts: Object.freeze(
        pinnedRuntimeMounts.map((mount) => Object.freeze({
          destination: path.resolve(mount.destination),
          source: path.resolve(mount.source),
        })),
      ),
    }),
    namespace: Object.freeze({ externalInterfaces: false, loopbackOnly: true }),
    traceFiles: Object.freeze(traces.map(({ file, bytes }) => Object.freeze({
      name: path.basename(file),
      bytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    }))),
    retainedTraces,
    descendantProcessTraceCount: processIds.size - 1,
    nonemptyDescendantTraceCount,
    processSyscallCount,
    runtimeExecCount,
    runtimeTraceCount,
    runtimeProcessSyscallCount,
    syscallCount,
    internetSocketCount,
    families: Object.freeze([...families].sort()),
    executedArgv: Object.freeze(executedArgv.map((argv) => Object.freeze([...argv]))),
    monitoredFileReads: Object.freeze({
      schema: 'cdr3po.monitored-file-reads/1',
      total: [...monitoredReadCounts.values()].reduce((total, count) => total + count, 0),
      files: Object.freeze(monitoredReads.map((entry) => Object.freeze({
        id: entry.id,
        reads: monitoredReadCounts.get(entry.id),
      }))),
    }),
    violations: Object.freeze([]),
  });
}

export function retainNetworkTraceFiles(
  tracePrefix,
  destinationRootInput,
  filesInput,
  recordedRootInput = destinationRootInput,
) {
  const prefix = path.resolve(tracePrefix);
  const destinationRoot = path.resolve(destinationRootInput);
  const recordedRoot = path.resolve(recordedRootInput);
  const entries = filesInput ?? networkTraceFiles(prefix);
  const destinationRelation = path.relative('/data/tmp/opencode', destinationRoot);
  assert.ok(
    destinationRelation !== '' && !isOutsidePath(destinationRelation),
    'retained network traces are outside controlled storage',
  );
  const recordedRelation = path.relative('/data/tmp/opencode', recordedRoot);
  assert.ok(
    recordedRelation !== '' && !isOutsidePath(recordedRelation),
    'recorded retained network traces are outside controlled storage',
  );
  assertNoSymlinkComponents(destinationRoot, 'retained network trace directory');
  assertNoSymlinkComponents(recordedRoot, 'recorded retained network trace directory');
  const destinationFd = openDirectoryPath(destinationRoot, { create: true });
  try {
    const identities = [];
    for (const entry of entries) {
      const file = typeof entry === 'string' ? entry : entry?.file;
      assert.ok(typeof file === 'string' && file.length > 0, 'retained network trace file path is invalid');
      const name = path.basename(file);
      const bytes = typeof entry === 'string'
        ? readRegularTraceFile(file)
        : (assert.ok(Buffer.isBuffer(entry.bytes), `retained network trace bytes are invalid: ${name}`), entry.bytes);
      const anchoredDestination = path.join(descriptorPath(destinationFd), name);
      const outFd = fs.openSync(
        anchoredDestination,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW,
        0o600,
      );
      try {
        fs.writeFileSync(outFd, bytes);
      } finally {
        fs.closeSync(outFd);
      }
      const destination = path.join(destinationRoot, name);
      const identity = {
        path: path.join(recordedRoot, name),
        bytes: bytes.length,
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      };
      Object.defineProperty(identity, 'physicalPath', {
        enumerable: false,
        value: destination,
      });
      identities.push(Object.freeze(identity));
    }
    return Object.freeze({
      schema: 'cdr3po.retained-network-traces/1',
      root: recordedRoot,
      files: Object.freeze(identities),
    });
  } finally {
    fs.closeSync(destinationFd);
  }
}

function readRegularTraceFile(file) {
  const descriptorChild = /^\/proc\/self\/fd\/([1-9]\d*)\/([^/]+)$/u.exec(file);
  let fd;
  if (descriptorChild !== null) {
    const [, dirFdText, name] = descriptorChild;
    assert.ok(name !== '.' && name !== '..', `invalid descriptor-anchored trace path: ${file}`);
    assert.ok(fs.fstatSync(Number(dirFdText)).isDirectory(), `trace directory descriptor is not a directory: ${file}`);
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } else {
    fd = openRegularFilePath(file);
  }
  try {
    return readBoundedFileDescriptor(fd, MAX_TRACE_FILE_BYTES, `network trace ${path.basename(file)}`);
  } finally {
    fs.closeSync(fd);
  }
}

function auditBootstrapReexec(traces, executable, isRuntimeExec, inheritedRuntimeProcessIds) {
  const launcher = traces.find((trace) => trace.bubblewrapTrace);
  const children = launcher.lines.filter((line) => PROCESS_CREATION_SYSCALL.test(line))
    .map(successfulChildProcessId).filter((pid) => pid !== undefined);
  assert.equal(children.length, 1, 'expected one bubblewrap child for runtime bootstrap');
  const main = traces.find((trace) => trace.processId === children[0]);
  const execs = main?.lines.filter(isRuntimeExec);
  assert.deepEqual(execs?.map(redactedExecPath), [[executable], [executable]], 'pinned bootstrap re-exec drift');
  // Node can start threads before execve, but independent children belong to the qualified run.
  const bootstrapEnd = main.lines.lastIndexOf(execs[1]);
  assert.ok(!main.lines.slice(0, bootstrapEnd).some((line) => PROCESS_CREATION_SYSCALL.test(line) &&
    successfulChildProcessId(line) !== undefined && !/\bCLONE_THREAD\b/u.test(line)), 'child launched before bootstrap re-exec');
  for (const trace of traces) {
    if (trace === main) continue;
    const count = trace.lines.filter(isRuntimeExec).length;
    if (count > 0) assert.ok(count === 1 && inheritedRuntimeProcessIds.has(trace.processId),
      'expected one runtime exec per distinct child PID');
  }
}

function runtimeDescendantProcessIds(traces, isRuntimeExec) {
  const inheritedRuntimeProcessIds = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    for (const trace of traces) {
      let runtimeStarted = inheritedRuntimeProcessIds.has(trace.processId);
      for (const line of trace.lines) {
        if (isRuntimeExec(line)) runtimeStarted = true;
        if (!runtimeStarted || !PROCESS_CREATION_SYSCALL.test(line)) continue;
        const childProcessId = successfulChildProcessId(line);
        if (childProcessId !== undefined && !inheritedRuntimeProcessIds.has(childProcessId)) {
          inheritedRuntimeProcessIds.add(childProcessId);
          changed = true;
        }
      }
    }
  }
  return inheritedRuntimeProcessIds;
}

function reassembleAllTraceFiles(rawTraces) {
  const states = rawTraces.map(({ rawLines, file }) => {
    const output = [];
    const pendingByName = new Map();
    const orphanResumed = [];
    for (const line of rawLines) {
      const unfinished = UNFINISHED_SYSCALL.exec(line);
      if (unfinished !== null) {
        const name = unfinished[1];
        const prefix = `${name}(${unfinished[2]}`;
        const slot = output.length;
        output.push(undefined);
        if (!pendingByName.has(name)) pendingByName.set(name, []);
        pendingByName.get(name).push({ name, prefix, slot });
        continue;
      }
      const resumed = RESUMED_SYSCALL.exec(line);
      if (resumed !== null) {
        const name = resumed[1];
        const rawSuffix = resumed[2];
        const suffix = rawSuffix.startsWith(' )') ? rawSuffix.slice(1) : rawSuffix;
        const stack = pendingByName.get(name);
        if (stack !== undefined && stack.length > 0) {
          const entry = stack.pop();
          output[entry.slot] = `${entry.prefix}${suffix}`;
        } else if (name === 'execve' || name === 'execveat') {
          const slot = output.length;
          output.push(undefined);
          orphanResumed.push({ name, suffix, slot });
        } else {
          assert.ok(
            !CRITICAL_UNFINISHED_SYSCALLS.has(name),
            `orphan resumed syscall in trace ${path.basename(file)}: ${name}`,
          );
          output.push(line);
        }
        continue;
      }
      output.push(line);
    }
    return { file, output, pendingByName, orphanResumed };
  });

  // Linux transitions a non-leader thread calling execve() to the TGID, so strace -ff
  // writes `<unfinished ...>` in the caller TID file and `<... execve resumed>` in the TGID file.
  for (const state of states) {
    for (const orphan of state.orphanResumed) {
      const donor = states.find(
        (candidate) => candidate !== state && (candidate.pendingByName.get(orphan.name)?.length ?? 0) > 0,
      );
      assert.ok(
        donor !== undefined,
        `orphan resumed syscall in trace ${path.basename(state.file)}: ${orphan.name}`,
      );
      const pending = donor.pendingByName.get(orphan.name).pop();
      state.output[orphan.slot] = `${pending.prefix}${orphan.suffix}`;
    }
  }

  return states.map(({ file, output, pendingByName }) => {
    const unresumed = [];
    for (const stack of pendingByName.values()) {
      for (const entry of stack) {
        if (CRITICAL_UNFINISHED_SYSCALLS.has(entry.name)) {
          unresumed.push(entry.name);
        }
      }
    }
    assert.deepEqual(
      unresumed,
      [],
      `unresumed network or process syscall in trace ${path.basename(file)}: ${unresumed.join(', ')}`,
    );
    return Object.freeze(output.filter((line) => line !== undefined));
  });
}

function syscallSucceeded(line) {
  return /\)\s+= (?:0|[1-9]\d*)(?:<.*>)?$/u.test(line);
}

function syscallInitiatedOrSucceeded(line) {
  return syscallSucceeded(line) || (line.startsWith('connect(') && /\)\s+= -1 EINPROGRESS\b/u.test(line));
}

function isPrivateUnixSocketOperation(syscallName, sockaddr, writablePaths) {
  if (syscallName !== 'bind') return false;
  const socketPath = parseStraceString(sockaddr.fields.get('sun_path'));
  if (
    socketPath === undefined ||
    socketPath.length === 0 ||
    socketPath.includes('\0') ||
    !path.isAbsolute(socketPath)
  ) {
    return false;
  }
  return writablePaths.some((candidate) => isWithinOrEqualPath(path.resolve(candidate), socketPath));
}

function isZeroOutputMsgNamelen(value) {
  return typeof value === 'string' && /^(?:\d+\s*=>\s*)?0$/u.test(value.trim());
}

function isZeroOutputAddrlen(value) {
  return typeof value === 'string' && /^\[(?:\d+\s*=>\s*)?0\]$/u.test(value.trim());
}

function extractNetworkAddressOperands({ name, args }) {
  if (name === 'connect' || name === 'bind') {
    if (args.length < 2) return { error: 'unparseable-network-address' };
    return { operands: [args[1]], addressBearing: true };
  }
  if (name === 'accept' || name === 'accept4') {
    if (args.length < 2) return { error: 'unparseable-network-address' };
    if (args[1] === 'NULL' || isZeroOutputAddrlen(args[2])) {
      return { operands: [], addressBearing: false };
    }
    return { operands: [args[1]], addressBearing: false };
  }
  if (name === 'sendto' || name === 'recvfrom') {
    if (args.length < 5) return { error: 'unparseable-network-address' };
    if (args[4] === 'NULL' || (name === 'recvfrom' && isZeroOutputAddrlen(args[5]))) {
      return { operands: [], addressBearing: name === 'sendto' };
    }
    return {
      operands: [args[4]],
      addressBearing: name === 'sendto',
    };
  }
  if (name === 'sendmsg' || name === 'recvmsg') {
    if (args.length < 2) return { error: 'unparseable-network-address' };
    const msghdr = parseStraceStruct(args[1]);
    if (msghdr === undefined) return { error: 'unparseable-network-address' };
    const msgName = msghdr.fields.get('msg_name');
    const msgNamelen = msghdr.fields.get('msg_namelen');
    if (name === 'recvmsg' && isZeroOutputMsgNamelen(msgNamelen)) {
      return { operands: [], addressBearing: false };
    }
    if (msgName === undefined) {
      if (msgNamelen === '0') {
        return { operands: [], addressBearing: name === 'sendmsg' };
      }
      return { error: 'unparseable-network-address' };
    }
    return {
      operands: msgName === 'NULL' ? [] : [msgName],
      addressBearing: name === 'sendmsg',
    };
  }
  if (name === 'sendmmsg' || name === 'recvmmsg') {
    if (args.length < 2) return { error: 'unparseable-network-address' };
    const entries = parseStraceArray(args[1]);
    if (entries === undefined) return { error: 'unparseable-network-address' };
    const operands = [];
    for (const entry of entries) {
      const mmsg = parseStraceStruct(entry);
      if (mmsg === undefined) return { error: 'unparseable-network-address' };
      const hdrToken = mmsg.fields.get('msg_hdr') ?? entry;
      const msghdr = parseStraceStruct(hdrToken);
      if (msghdr === undefined) return { error: 'unparseable-network-address' };
      const msgName = msghdr.fields.get('msg_name');
      const msgNamelen = msghdr.fields.get('msg_namelen');
      if (name === 'recvmmsg' && isZeroOutputMsgNamelen(msgNamelen)) continue;
      if (msgName === undefined) {
        if (msgNamelen === '0') continue;
        return { error: 'unparseable-network-address' };
      }
      if (msgName === 'NULL') continue;
      operands.push(msgName);
    }
    return { operands, addressBearing: name === 'sendmmsg' };
  }
  return { error: 'unparseable-network-syscall' };
}

function extractInetAddress(sockaddr, family) {
  if (family === 'AF_INET') {
    const sinAddr = sockaddr.fields.get('sin_addr');
    if (sinAddr === undefined) return undefined;
    const match = /^inet_addr\(("(?:[^"\\]|\\.)*")\)$/u.exec(sinAddr);
    return match === null ? undefined : parseStraceString(match[1]);
  }
  const candidates = [];
  const sin6Addr = sockaddr.fields.get('sin6_addr');
  if (sin6Addr !== undefined) candidates.push(sin6Addr);
  candidates.push(...sockaddr.entries);
  for (const candidate of candidates) {
    const match = /^inet_pton\(\s*AF_INET6\s*,\s*("(?:[^"\\]|\\.)*")\s*(?:,\s*[^)]+)?\)$/u.exec(candidate);
    if (match !== null) return parseStraceString(match[1]);
  }
  return undefined;
}

function stripLeadingStraceComments(text) {
  let current = text.trim();
  while (current.startsWith('/*')) {
    const end = current.indexOf('*/');
    if (end < 0) return current;
    current = current.slice(end + 2).trim();
  }
  return current;
}

function parseStraceStruct(token) {
  if (typeof token !== 'string') return undefined;
  const trimmed = stripLeadingStraceComments(token);
  if (trimmed.length < 2 || trimmed[0] !== '{' || trimmed[trimmed.length - 1] !== '}') return undefined;
  const inner = trimmed.slice(1, -1).trim();
  if (inner === '') return { entries: [], fields: new Map() };
  const parts = splitTopLevelComma(inner);
  if (parts === undefined) return undefined;
  const fields = new Map();
  const entries = [];
  for (const rawPart of parts) {
    const part = stripLeadingStraceComments(rawPart);
    if (part === '') continue;
    entries.push(part);
    const fieldMatch = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/su.exec(part);
    if (fieldMatch !== null) {
      fields.set(fieldMatch[1], stripLeadingStraceComments(fieldMatch[2]));
    }
  }
  return { entries, fields };
}

function parseStraceArray(token) {
  if (typeof token !== 'string') return undefined;
  const trimmed = stripLeadingStraceComments(token);
  if (trimmed.length < 2 || trimmed[0] !== '[' || trimmed[trimmed.length - 1] !== ']') return undefined;
  const inner = trimmed.slice(1, -1).trim();
  if (inner === '') return [];
  return splitTopLevelComma(inner);
}

function successfulChildProcessId(line) {
  const match = /\)\s+= (\d+)$/u.exec(line);
  return match?.[1];
}

function normalizeMonitoredFileReads(entries) {
  assert.ok(Array.isArray(entries), 'monitored file-read contracts are malformed');
  const seenIds = new Set();
  const seenPaths = new Set();
  return Object.freeze(entries.map((entry, index) => {
    assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), `monitored file read ${index} is malformed`);
    assert.deepEqual(Object.keys(entry).sort(), ['id', 'path'], `monitored file read ${index} keys drift`);
    assert.ok(typeof entry.id === 'string' && entry.id.length > 0, `monitored file read ${index} ID drift`);
    assert.ok(typeof entry.path === 'string' && path.isAbsolute(entry.path), `monitored file read ${index} path drift`);
    const absolute = path.resolve(entry.path);
    assert.equal(seenIds.has(entry.id), false, `monitored file read ID is duplicated: ${entry.id}`);
    assert.equal(seenPaths.has(absolute), false, `monitored file read path is duplicated: ${absolute}`);
    seenIds.add(entry.id);
    seenPaths.add(absolute);
    return Object.freeze({ id: entry.id, path: absolute });
  }));
}

function fileOpenMatches(line, monitoredPath) {
  const parsed = parseSyscallArgs(line);
  if (parsed === undefined) return false;
  let dirfdArg;
  let pathArg;
  let flagsArg;
  if (parsed.name === 'open') {
    [pathArg, flagsArg] = parsed.args;
  } else if (parsed.name === 'openat' || parsed.name === 'openat2') {
    [dirfdArg, pathArg, flagsArg] = parsed.args;
  } else {
    return false;
  }
  const flags = normalizeOpenFlags(parsed.name, flagsArg);
  if (flags === undefined || /(?:^|\|)O_WRONLY(?:\||$)/u.test(flags)) return false;
  const returnedPath = extractReturnedFdPath(line);
  if (returnedPath !== undefined) {
    return path.resolve(returnedPath) === monitoredPath;
  }
  const openedPath = parseStraceString(pathArg);
  if (openedPath === undefined) return false;
  return openedPathMatchesMonitored(openedPath, dirfdArg, monitoredPath);
}

function extractReturnedFdPath(line) {
  const match = /\)\s+= (?:0|[1-9]\d*)<(.+)>$/u.exec(line);
  if (!match) return undefined;
  const target = match[1];
  return path.isAbsolute(target) ? target : undefined;
}

function normalizeOpenFlags(syscallName, flagsArg) {
  if (typeof flagsArg !== 'string' || flagsArg.length === 0) return undefined;
  const trimmed = flagsArg.trim();
  if (syscallName === 'openat2' || trimmed.startsWith('{')) {
    return /\bflags=([^,}]+)/u.exec(trimmed)?.[1]?.trim();
  }
  return trimmed;
}

function openedPathMatchesMonitored(openedPath, dirfdArg, monitoredPath) {
  if (openedPath.length === 0) return false;
  if (path.isAbsolute(openedPath)) {
    return path.resolve(openedPath) === monitoredPath;
  }
  const dirfdPath = extractDirfdPath(dirfdArg);
  if (dirfdPath !== undefined) {
    return path.resolve(dirfdPath, openedPath) === monitoredPath;
  }
  const normalized = path.posix.normalize(openedPath);
  const suffix = normalized.replace(/^(?:\.\.\/|\.?\/)+/u, '');
  if (suffix.length === 0 || suffix === '.' || suffix === '..') return false;
  return (
    monitoredPath.endsWith(`/${suffix}`) ||
    path.posix.basename(suffix) === path.posix.basename(monitoredPath)
  );
}

function extractDirfdPath(dirfdArg) {
  if (typeof dirfdArg !== 'string') return undefined;
  const match = /^(?:AT_FDCWD|\d+)<(.+)>$/u.exec(dirfdArg.trim());
  if (!match) return undefined;
  const target = match[1];
  return path.isAbsolute(target) ? target : undefined;
}

function parseSyscallArgs(line) {
  const openParen = line.indexOf('(');
  if (openParen <= 0) return undefined;
  const name = line.slice(0, openParen);
  if (!/^[a-zA-Z0-9_]+$/u.test(name)) return undefined;
  let inString = false;
  let escaped = false;
  let inComment = false;
  let bracketDepth = 0;
  let closeParen = -1;
  for (let index = openParen + 1; index < line.length; index += 1) {
    const character = line[index];
    const next = line[index + 1];
    if (inComment) {
      if (character === '*' && next === '/') {
        inComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '/' && next === '*') {
      inComment = true;
      index += 1;
      continue;
    }
    if (character === '"') inString = true;
    else if ('([{'.includes(character)) bracketDepth += 1;
    else if (')]}'.includes(character)) {
      if (character === ')' && bracketDepth === 0) {
        closeParen = index;
        break;
      }
      bracketDepth -= 1;
      if (bracketDepth < 0) return undefined;
    }
  }
  if (closeParen < 0 || inString || inComment || bracketDepth !== 0) return undefined;
  if (!/^\s+= /u.test(line.slice(closeParen + 1))) return undefined;
  const argsText = line.slice(openParen + 1, closeParen);
  const args = argsText.trim() === '' ? [] : splitTopLevelComma(argsText);
  return args === undefined ? undefined : { name, args };
}

function splitTopLevelComma(text) {
  let inString = false;
  let escaped = false;
  let inComment = false;
  let bracketDepth = 0;
  const parts = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const next = text[index + 1];
    if (inComment) {
      if (character === '*' && next === '/') {
        inComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '/' && next === '*') {
      inComment = true;
      index += 1;
      continue;
    }
    if (character === '"') inString = true;
    else if ('([{'.includes(character)) bracketDepth += 1;
    else if (')]}'.includes(character)) {
      bracketDepth -= 1;
      if (bracketDepth < 0) return undefined;
    } else if (character === ',' && bracketDepth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (inString || inComment || bracketDepth !== 0) return undefined;
  parts.push(text.slice(start).trim());
  return parts;
}

function parseStraceString(token) {
  if (typeof token !== 'string') return undefined;
  const trimmed = token.trim();
  if (trimmed.length < 2 || trimmed[0] !== '"' || trimmed[trimmed.length - 1] !== '"') return undefined;
  const bytes = [];
  for (let index = 1; index < trimmed.length - 1; index += 1) {
    const character = trimmed[index];
    if (character === '"') return undefined;
    if (character !== '\\') {
      const codePoint = trimmed.codePointAt(index);
      if (codePoint < 0x80) {
        bytes.push(codePoint);
      } else {
        const width = codePoint > 0xffff ? 2 : 1;
        bytes.push(...Buffer.from(trimmed.slice(index, index + width), 'utf8'));
        if (width === 2) index += 1;
      }
      continue;
    }
    index += 1;
    if (index >= trimmed.length - 1) return undefined;
    const escape = trimmed[index];
    if (escape === 'n') bytes.push(0x0a);
    else if (escape === 'r') bytes.push(0x0d);
    else if (escape === 't') bytes.push(0x09);
    else if (escape === 'f') bytes.push(0x0c);
    else if (escape === 'v') bytes.push(0x0b);
    else if (escape === 'a') bytes.push(0x07);
    else if (escape === 'b') bytes.push(0x08);
    else if (escape === '"') bytes.push(0x22);
    else if (escape === "'") bytes.push(0x27);
    else if (escape === '\\') bytes.push(0x5c);
    else if (escape === 'x') {
      const hex = /^[0-9a-fA-F]{1,2}/u.exec(trimmed.slice(index + 1, trimmed.length - 1))?.[0];
      if (!hex) return undefined;
      bytes.push(Number.parseInt(hex, 16));
      index += hex.length;
    } else if (escape >= '0' && escape <= '7') {
      const octal = /^[0-7]{1,3}/u.exec(trimmed.slice(index, trimmed.length - 1))?.[0];
      bytes.push(Number.parseInt(octal, 8) & 0xff);
      index += octal.length - 1;
    } else {
      const codePoint = trimmed.codePointAt(index);
      const width = codePoint > 0xffff ? 2 : 1;
      bytes.push(...Buffer.from(trimmed.slice(index, index + width), 'utf8'));
      if (width === 2) index += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function parseStraceStringArray(token) {
  if (typeof token !== 'string') return undefined;
  const trimmed = token.trim();
  if (trimmed.length < 2 || trimmed[0] !== '[' || trimmed[trimmed.length - 1] !== ']') return undefined;
  const inner = trimmed.slice(1, -1).trim();
  if (inner === '') return [];
  const elements = splitTopLevelComma(inner);
  if (elements === undefined) return undefined;
  const values = [];
  for (const element of elements) {
    const parsed = parseStraceString(element);
    if (parsed === undefined) return undefined;
    values.push(parsed);
  }
  return values;
}

export function removeNetworkTraceFiles(tracePrefix) {
  const prefix = path.resolve(tracePrefix);
  for (const file of networkTraceFiles(prefix, false)) {
    fs.rmSync(file, { force: true });
  }
  const directory = path.dirname(prefix);
  if (
    path.basename(prefix) === 'trace' &&
    path.basename(path.dirname(directory)) === NETWORK_TRACE_DIRECTORY_NAME &&
    fs.existsSync(directory)
  ) {
    fs.rmSync(directory, { force: true, recursive: true });
  }
}

function parseExecCall(line) {
  if (!SUCCESSFUL_EXEC.test(line)) return undefined;
  const parsed = parseSyscallArgs(line);
  if (parsed === undefined) return undefined;
  let dirfdArg;
  let pathArg;
  let argvArg;
  if (parsed.name === 'execve') {
    [pathArg, argvArg] = parsed.args;
  } else if (parsed.name === 'execveat') {
    [dirfdArg, pathArg, argvArg] = parsed.args;
  } else {
    return undefined;
  }
  const rawPathname = parseStraceString(pathArg);
  if (rawPathname === undefined) return undefined;
  const pathname = rawPathname === '' ? (extractDirfdPath(dirfdArg) ?? '') : rawPathname;
  if (pathname.length === 0 || pathname.includes('\0')) return undefined;
  const argv = parseStraceStringArray(argvArg);
  if (argv === undefined) return undefined;
  return { pathname, argv };
}

function parseRedactedExecCall(line) {
  if (!SUCCESSFUL_EXEC.test(line)) return undefined;
  const parsed = parseSyscallArgs(line);
  if (parsed === undefined) return undefined;
  let dirfdArg;
  let pathArg;
  let argvArg;
  if (parsed.name === 'execve') {
    [pathArg, argvArg] = parsed.args;
  } else if (parsed.name === 'execveat') {
    [dirfdArg, pathArg, argvArg] = parsed.args;
  } else {
    return undefined;
  }
  if (argvArg !== '[...]') return undefined;
  const rawPathname = parseStraceString(pathArg);
  if (rawPathname === undefined) return undefined;
  const pathname = rawPathname === '' ? (extractDirfdPath(dirfdArg) ?? '') : rawPathname;
  if (pathname.length === 0 || pathname.includes('\0')) return undefined;
  return { pathname, argv: [pathname] };
}

function redactedExecPath(line) {
  return parseRedactedExecCall(line)?.argv;
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isContainedPath(root, candidate) {
  const relation = path.relative(root, candidate);
  return relation !== '' && !isOutsidePath(relation);
}

function isWithinOrEqualPath(root, candidate) {
  const relation = path.relative(root, candidate);
  return relation === '' || !isOutsidePath(relation);
}

function networkTraceFiles(prefix, required = true) {
  const directory = path.dirname(prefix);
  const basename = path.basename(prefix);
  const traceFiles = fs.existsSync(directory)
    ? fs.readdirSync(directory)
        .filter((name) => name === basename || name.startsWith(`${basename}.`))
        .sort()
        .map((name) => path.join(directory, name))
    : [];
  if (required) assert.ok(traceFiles.length > 0, `network trace is missing: ${prefix}`);
  return traceFiles;
}

function traceProcessId(prefix, file) {
  const name = path.basename(file);
  const basename = path.basename(prefix);
  if (name === basename) return 'root';
  const suffix = name.slice(`${basename}.`.length);
  return /^\d+$/u.test(suffix) ? suffix : undefined;
}

function isLoopbackAddress(value, family) {
  if (family === 'AF_INET') return LOOPBACK_IPV4.test(value);
  const normalized = value.toLowerCase().split('%', 1)[0];
  return normalized === '::1' || LOOPBACK_IPV4_MAPPED_IPV6.test(normalized);
}

function isUnspecifiedAddress(value, family) {
  return family === 'AF_INET' ? value === '0.0.0.0' : value === '::';
}
