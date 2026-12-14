import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [runtime, tarballInput, workspaceInput, ...extraArguments] = process.argv.slice(2);
assert.ok(runtime === 'npm' || runtime === 'bun', 'runtime must be npm or bun');
assert.ok(tarballInput, 'tarball path is required');
assert.ok(workspaceInput, 'consumer workspace is required');

const tarball = resolve(tarballInput);
const workspace = resolve(workspaceInput);
const options = new Map();
for (let index = 0; index < extraArguments.length; index += 2) {
  const option = extraArguments[index];
  const value = extraArguments[index + 1];
  assert.ok(option === '--exact-query-root' || option === '--expected-version', `unknown option ${option}`);
  assert.ok(!options.has(option) && value && !value.startsWith('--'), `expected ${option} VALUE once`);
  options.set(option, value);
}
const exactQueryRoot = options.get('--exact-query-root');
const expectedVersion = options.get('--expected-version') ??
  JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')).version;
assert.ok(typeof expectedVersion === 'string' && expectedVersion.length > 0, 'expected package version is required');
await requireControlledPath(tarball, 'tarball');
await requireControlledMutationPath(workspace, 'consumer workspace');
if (exactQueryRoot !== undefined) await requireControlledPath(resolve(exactQueryRoot), 'exact query root');
await assertDisjointPaths(workspace, tarball, 'consumer workspace must not overlap tarball');
if (exactQueryRoot !== undefined) {
  await assertDisjointPaths(workspace, resolve(exactQueryRoot), 'consumer workspace must not overlap exact query root');
}
await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true, mode: 0o700 });
try {
  await writeFile(
    resolve(workspace, 'package.json'),
    `${JSON.stringify({ name: `cdr3po-${runtime}-smoke`, version: '1.0.0', private: true, type: 'module' }, null, 2)}\n`,
    'utf8',
  );
  await writeFile(resolve(workspace, 'fixture.fa'), await readFile(resolve(root, 'tests/fixtures/trust4_port_toy.fa')));
  await writeFile(resolve(workspace, 'consumer.mjs'), consumerSource(), 'utf8');
  await writeFile(resolve(workspace, 'worker-harness.mjs'), workerHarnessSource(), 'utf8');

  if (runtime === 'npm') {
    await run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', '--offline', tarball]);
    await run('node', ['consumer.mjs'], consumerEnvironment());
  } else {
    await run('bun', ['add', '--ignore-scripts', '--no-progress', '--no-save', '--offline', tarball]);
    await run('bun', ['consumer.mjs'], consumerEnvironment());
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}

async function run(command, args, env = process.env) {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: workspace,
    env,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
}

function consumerEnvironment() {
  if (exactQueryRoot === undefined) return process.env;
  return { ...process.env, CDR3PO_EXACT_QUERY_ROOT: resolve(exactQueryRoot) };
}

async function requireControlledPath(path, label) {
  const approvedRoot = await realpath('/data/tmp/opencode');
  const lexical = resolve(path);
  const canonical = await canonicalCandidate(path);
  for (const candidate of [lexical, canonical]) {
    const relation = relative(approvedRoot, candidate);
    assert.ok(
      relation !== '' && !isOutsidePath(relation),
      `${label} must be under ${approvedRoot}`,
    );
  }
}

async function requireControlledMutationPath(path, label) {
  await requireControlledPath(path, label);
  await assertNoSymlinkComponents(await realpath('/data/tmp/opencode'), resolve(path), label);
}

async function assertNoSymlinkComponents(base, path, label) {
  const relation = relative(base, path);
  assert.ok(relation !== '' && !isOutsidePath(relation), `${label} is unsafe`);
  let current = base;
  for (const part of relation.split(sep).filter(Boolean)) {
    current = resolve(current, part);
    try {
      const metadata = await lstat(current);
      assert.ok(!metadata.isSymbolicLink(), `${label} must not contain symbolic links`);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
  }
}

async function assertDisjointPaths(first, second, message) {
  const [resolvedFirst, resolvedSecond] = await Promise.all([
    canonicalCandidate(first),
    canonicalCandidate(second),
  ]);
  for (const firstIdentity of new Set([resolve(first), resolvedFirst])) {
    for (const secondIdentity of new Set([resolve(second), resolvedSecond])) {
      assertDisjointIdentityPair(firstIdentity, secondIdentity, message);
    }
  }
}

function assertDisjointIdentityPair(first, second, message) {
  const relation = relative(first, second);
  const reverse = relative(second, first);
  assert.ok(isOutsidePath(relation) && isOutsidePath(reverse), message);
}

function isOutsidePath(relation) {
  return relation === '..' || relation.startsWith(`..${sep}`) || isAbsolute(relation);
}

async function canonicalCandidate(path) {
  let pending = resolve(path);
  for (let symlinks = 0; symlinks < 40; symlinks += 1) {
    const root = parse(pending).root;
    const parts = pending.slice(root.length).split(sep).filter(Boolean);
    let current = root;
    let redirected = false;
    for (let index = 0; index < parts.length; index += 1) {
      const candidate = resolve(current, parts[index]);
      let metadata;
      try {
        metadata = await lstat(candidate);
      } catch (error) {
        if (error?.code === 'ENOENT') return resolve(current, ...parts.slice(index));
        throw error;
      }
      if (metadata.isSymbolicLink()) {
        pending = resolve(dirname(candidate), await readlink(candidate), ...parts.slice(index + 1));
        redirected = true;
        break;
      }
      current = candidate;
    }
    if (!redirected) return current;
  }
  throw new Error(`too many symbolic links while resolving ${path}`);
}

function consumerSource() {
  return `import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { Worker as NodeWorker } from 'node:worker_threads';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const exactQuerySha256 = Object.freeze({
  'human-igh.fa': '2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1',
  'mouse-igh.fa': '95b5811017138235ccf64cc116bd2eed573fdb026a7fca538b1fe29c4c1e00d7',
});

const installedPkg = JSON.parse(await readFile(resolve('node_modules/@obenno/cdr3po/package.json'), 'utf8'));
assert.equal(installedPkg.version, ${JSON.stringify(expectedVersion)}, 'installed package version mismatch');

const originalInstantiate = WebAssembly.instantiate;
const originalFetch = globalThis.fetch;
let rootInstantiations = 0;
let rootFetches = 0;
WebAssembly.instantiate = async (...args) => {
  rootInstantiations += 1;
  return originalInstantiate(...args);
};
globalThis.fetch = async (...args) => {
  rootFetches += 1;
  return originalFetch(...args);
};
const root = await import('@obenno/cdr3po');
WebAssembly.instantiate = originalInstantiate;
globalThis.fetch = originalFetch;
assert.equal(root.PACKAGE_NAME, '@obenno/cdr3po');
assert.equal(root.VERSION, installedPkg.version, 'exported package version mismatch');
assert.equal(root.COMPATIBILITY_PROFILES.length, 2);
assert.equal(root.REFERENCE_PACKS.length, 2);
assert.equal(rootInstantiations, 0);
assert.equal(rootFetches, 0);

const { createDirectAnnotator } = await import('@obenno/cdr3po/direct');
const { createWorkerAnnotator } = await import('@obenno/cdr3po/worker');
const fixture = await readFile(new URL('./fixture.fa', import.meta.url));
const query = 'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';
const relocated = [];
const annotator = await createDirectAnnotator({
  reference: { kind: 'custom', bytes: fixture },
  locateAsset(asset) {
    relocated.push(asset);
    return './cdr3po.wasm';
  },
});
assert.deepEqual(relocated, ['wasm']);
const first = annotator.annotate(query);
assert.equal(first.schema, 'cdr3po.annotation/2');
assert.equal(first.result.airr.sequence, query);
assert.equal(first.provenance.qualification.reason, 'CUSTOM_REFERENCE');
assert.deepEqual(annotator.annotate(query), first);
assert.throws(() => annotator.annotate('\\uFEFF \\n\\t'), (error) => error?.code === 'QUERY_REQUIRED');
annotator.dispose();
annotator.dispose();
assert.throws(() => annotator.annotate(query), (error) => error?.code === 'ANNOTATOR_DISPOSED');

const defaults = await createDirectAnnotator({ reference: { kind: 'custom', bytes: fixture } });
assert.equal(defaults.annotate('ATGC').schema, 'cdr3po.annotation/2');
defaults.dispose();

await assert.rejects(
  createDirectAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => new URL('file:///definitely/missing/cdr3po.wasm'),
  }),
  (error) => error?.code === 'ASSET_LOAD_FAILED' && error?.details?.asset === 'wasm',
);

await withWorkerRuntime(async () => {
  const workerAssets = [];
  const worker = await createWorkerAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    maxPending: 2,
    locateAsset(asset) {
      workerAssets.push(asset);
      return './cdr3po.wasm';
    },
  });
  try {
    assert.deepEqual(workerAssets, ['wasm']);
    assert.deepEqual(await worker.annotate(query), first);
    const completionOrder = [];
    const accepted = [
      worker.annotate('ATGC').then((record) => {
        completionOrder.push('ATGC');
        return record;
      }),
      worker.annotate('ATGCA').then((record) => {
        completionOrder.push('ATGCA');
        return record;
      }),
    ];
    for (const queued of accepted) queued.catch(() => {});
    await assert.rejects(
      worker.annotate('ATGCAA'),
      (error) => error?.code === 'WORKER_CAPACITY_EXCEEDED',
    );
    await Promise.all(accepted);
    assert.deepEqual(completionOrder, ['ATGC', 'ATGCA']);
    const pending = worker.annotate(query);
    worker.dispose();
    worker.dispose();
    await assert.rejects(pending, (error) => error?.code === 'ANNOTATOR_DISPOSED');
    await assert.rejects(worker.annotate(query), (error) => error?.code === 'ANNOTATOR_DISPOSED');
  } finally {
    worker.dispose();
  }
});

await withWorkerRuntime(async () => {
  const defaultCapacity = await createWorkerAnnotator({
    reference: { kind: 'custom', bytes: fixture },
    locateAsset: () => './cdr3po.wasm',
  });
  try {
    const accepted = Array.from({ length: 64 }, (_, index) =>
      defaultCapacity.annotate(index % 2 === 0 ? 'ATGC' : 'ATGCA'),
    );
    for (const queued of accepted) queued.catch(() => {});
    await assert.rejects(
      defaultCapacity.annotate('ATGCAA'),
      (error) =>
        error?.code === 'WORKER_CAPACITY_EXCEEDED' &&
        error?.details?.pending === 64 &&
        error?.details?.capacity === 64,
    );
    await Promise.all(accepted);
  } finally {
    defaultCapacity.dispose();
  }
});

const originalWorker = globalThis.Worker;
globalThis.Worker = class {
  constructor() {
    throw new Error('injected startup failure');
  }
};
try {
  await assert.rejects(
    createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => './cdr3po.wasm',
    }),
    (error) => error?.code === 'WORKER_START_FAILED',
  );
} finally {
  if (originalWorker === undefined) delete globalThis.Worker;
  else globalThis.Worker = originalWorker;
}

await withWorkerRuntime(async () => {
  const RealWorker = globalThis.Worker;
  await withInjectedWorker(
    class {
      #inner;
      #wrappers = new Map();

      constructor(moduleUrl, options) {
        this.#inner = new RealWorker(moduleUrl, options);
      }

      addEventListener(type, listener, options) {
        if (type !== 'message') {
          this.#inner.addEventListener(type, listener, options);
          return;
        }
        const wrapped = (event) => {
          const data = event?.data?.type === 'result'
            ? { schema: 'cdr3po.worker/1', type: 'result', id: event.data.id }
            : event?.data;
          listener({ data });
        };
        this.#wrappers.set(listener, wrapped);
        this.#inner.addEventListener(type, wrapped, options);
      }

      removeEventListener(type, listener, options) {
        const target = type === 'message' ? (this.#wrappers.get(listener) ?? listener) : listener;
        if (type === 'message') this.#wrappers.delete(listener);
        this.#inner.removeEventListener(type, target, options);
      }

      postMessage(...args) {
        this.#inner.postMessage(...args);
      }

      terminate() {
        this.#inner.terminate();
      }
    },
    async () => {
      const terminal = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => './cdr3po.wasm',
      });
      try {
        await assert.rejects(terminal.annotate('ATGC'), (error) => error?.code === 'WORKER_PROTOCOL_ERROR');
        await assert.rejects(terminal.annotate('ATGC'), (error) => error?.code === 'WORKER_PROTOCOL_ERROR');
      } finally {
        terminal.dispose();
      }
    },
  );
});

if (process.env.CDR3PO_EXACT_QUERY_ROOT !== undefined) {
  const exactProfiles = [
    {
      profile: 'human-bcr',
      pack: 'human-bcr@1',
      queryFile: 'human-igh.fa',
      organism: 'human',
      rawSha256: 'f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2',
    },
    {
      profile: 'mouse-bcr',
      pack: 'mouse-bcr@1',
      queryFile: 'mouse-igh.fa',
      organism: 'mouse',
      rawSha256: '76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2',
    },
  ];
  const installed = resolve('node_modules/@obenno/cdr3po');
  const relocated = resolve('relocated');
  await mkdir(relocated, { recursive: true, mode: 0o700 });
  await copyFile(resolve(installed, 'npm/dist/cdr3po.wasm'), resolve(relocated, 'cdr3po.wasm'));
  for (const profile of exactProfiles) {
    await copyFile(
      resolve(installed, 'references', profile.pack + '.fa.gz'),
      resolve(relocated, profile.pack + '.fa.gz'),
    );
  }
  for (const profile of exactProfiles) {
    const query = await firstFastaSequence(
      resolve(process.env.CDR3PO_EXACT_QUERY_ROOT, profile.queryFile),
      exactQuerySha256[profile.queryFile],
    );
    await exerciseProfile(profile, query);
    const located = [];
    await exerciseProfile(profile, query, (asset) => {
      located.push(asset);
      const filename = asset === 'wasm' ? 'cdr3po.wasm' : asset + '.fa.gz';
      return pathToFileURL(resolve(relocated, filename));
    });
    assert.deepEqual(located, ['wasm', profile.pack]);
    await withWorkerRuntime(async () => {
      let direct;
      let defaultWorker;
      let relocatedWorker;
      try {
        direct = await createDirectAnnotator({
          reference: { kind: 'profile', profile: profile.profile },
        });
        defaultWorker = await createWorkerAnnotator({
          reference: { kind: 'profile', profile: profile.profile },
        });
        const workerLocated = [];
        relocatedWorker = await createWorkerAnnotator({
          reference: { kind: 'profile', profile: profile.profile },
          locateAsset(asset) {
            workerLocated.push(asset);
            const filename = asset === 'wasm' ? 'cdr3po.wasm' : asset + '.fa.gz';
            return pathToFileURL(resolve(relocated, filename));
          },
        });
        const request = {
          sequence: query,
          scope: { kind: 'known', organism: profile.organism, locus: 'IGH' },
        };
        const directRecord = direct.annotate(request);
        assert.ok(
          isDeepStrictEqual(await defaultWorker.annotate(request), directRecord),
          profile.profile + ' default Worker record differed from Direct record',
        );
        assert.ok(
          isDeepStrictEqual(await relocatedWorker.annotate(request), directRecord),
          profile.profile + ' relocated Worker record differed from Direct record',
        );
        assert.deepEqual(workerLocated, ['wasm', profile.pack]);
      } finally {
        relocatedWorker?.dispose();
        defaultWorker?.dispose();
        direct?.dispose();
      }
    });
  }
}
console.log(${JSON.stringify(runtime)} + ' packed consumer passed');

async function waitForWorkerTerminations(promises, timeoutMs = 10_000) {
  if (promises.length === 0) return true;
  let timeout;
  const settled = await Promise.race([
    Promise.all(promises).then(() => true),
    new Promise((resolveTimeout) => {
      timeout = setTimeout(() => resolveTimeout(false), timeoutMs);
      timeout.unref?.();
    }),
  ]);
  if (timeout !== undefined) clearTimeout(timeout);
  return settled;
}

async function withWorkerRuntime(run) {
  if (${JSON.stringify(runtime)} === 'bun') {
    assert.equal(typeof globalThis.Worker, 'function', 'Bun must expose its native Worker implementation');
    const OriginalWorker = globalThis.Worker;
    const activeWorkers = new Set();
    const unterminatedWorkers = new Set();
    const terminationPromises = [];
    class TrackedBunWorker {
      constructor(...args) {
        const worker = new OriginalWorker(...args);
        const terminate = worker.terminate.bind(worker);
        let terminated = false;
        let resolveTermination;
        const termination = new Promise((resolve) => {
          resolveTermination = resolve;
        });
        const markTerminated = () => {
          if (terminated) return;
          terminated = true;
          activeWorkers.delete(worker);
          unterminatedWorkers.delete(worker);
          resolveTermination();
        };
        activeWorkers.add(worker);
        unterminatedWorkers.add(worker);
        terminationPromises.push(termination);
        worker.addEventListener('close', markTerminated, { once: true });
        Object.defineProperty(worker, 'terminate', {
          configurable: true,
          value() {
            unterminatedWorkers.delete(worker);
            const result = terminate();
            if (
              result !== null &&
              (typeof result === 'object' || typeof result === 'function') &&
              typeof result.then === 'function'
            ) {
              void Promise.resolve(result).finally(markTerminated);
            }
            return result;
          },
        });
        return worker;
      }
    }
    globalThis.Worker = TrackedBunWorker;
    let runFailed = false;
    try {
      await run();
    } catch (error) {
      runFailed = true;
      throw error;
    } finally {
      globalThis.Worker = OriginalWorker;
      const leakedWorkers = runFailed ? 0 : unterminatedWorkers.size;
      if (runFailed || leakedWorkers > 0) {
        for (const worker of activeWorkers) worker.terminate();
      }
      const exited = await waitForWorkerTerminations(terminationPromises);
      if (!exited) {
        for (const worker of activeWorkers) worker.terminate();
      }
      if (!runFailed) {
        assert.equal(leakedWorkers, 0, 'Bun worker runtime leaked ' + leakedWorkers + ' active worker(s)');
        assert.equal(exited, true, 'Bun worker runtime timed out waiting for worker termination');
      }
    }
    return;
  }
  const terminationPromises = [];
  const activeWorkers = new Set();
  class NodeBrowserWorker {
    #worker;
    #listeners = new Map();
    #terminationRequested = false;

    constructor(moduleUrl) {
      this.#worker = new NodeWorker(new URL('./worker-harness.mjs', import.meta.url), {
        type: 'module',
        workerData: { moduleUrl: String(moduleUrl) },
      });
      activeWorkers.add(this.#worker);
      terminationPromises.push(
        new Promise((resolveTermination) => {
          this.#worker.once('exit', () => {
            activeWorkers.delete(this.#worker);
            resolveTermination();
          });
        }),
      );
      this.#worker.on('message', (data) => this.#emit('message', { data }));
      this.#worker.on('messageerror', (error) => this.#emit('messageerror', { data: error }));
      this.#worker.on('error', (error) =>
        this.#emit('error', { error, message: error.message, preventDefault() {} }),
      );
      this.#worker.on('exit', (code) => this.#emit('close', { code }));
    }

    addEventListener(type, listener) {
      const listeners = this.#listeners.get(type) ?? new Set();
      listeners.add(listener);
      this.#listeners.set(type, listeners);
    }

    removeEventListener(type, listener) {
      this.#listeners.get(type)?.delete(listener);
    }

    postMessage(message, transfer = []) {
      this.#worker.postMessage(message, transfer);
    }

    terminate() {
      if (this.#terminationRequested) return;
      this.#terminationRequested = true;
      void this.#worker.terminate();
    }

    #emit(type, event) {
      for (const listener of this.#listeners.get(type) ?? []) listener(event);
    }
  }
  const original = globalThis.Worker;
  globalThis.Worker = NodeBrowserWorker;
  try {
    await run();
  } finally {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
    for (const worker of activeWorkers) void worker.terminate();
    await Promise.all(terminationPromises);
  }
}

async function withInjectedWorker(WorkerClass, run) {
  const original = globalThis.Worker;
  globalThis.Worker = WorkerClass;
  try {
    await run();
  } finally {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  }
}

async function exerciseProfile(profile, query, locateAsset) {
  const exact = await createDirectAnnotator({
    reference: { kind: 'profile', profile: profile.profile },
    ...(locateAsset === undefined ? {} : { locateAsset }),
  });
  try {
    const record = exact.annotate({
      sequence: query,
      scope: { kind: 'known', organism: profile.organism, locus: 'IGH' },
    });
    assert.equal(record.schema, 'cdr3po.annotation/2');
    assert.ok(record.result.airr.sequence === query, profile.profile + ' annotated sequence differed from input query');
    assert.equal(record.provenance.compatibilityProfile.id, profile.profile);
    assert.equal(record.provenance.reference.packId, profile.pack);
    assert.equal(record.provenance.reference.rawSha256, profile.rawSha256);
    assert.equal(record.provenance.qualification.status, 'qualified');
    assert.equal(
      record.provenance.qualification.evidenceId,
      'cdr3po-1.1.0-bcr-qualification-2026-12-06',
    );
    assert.equal(record.provenance.qualification.reason, null);
  } finally {
    exact.dispose();
  }
}

async function firstFastaSequence(path, expectedSha256) {
  const bytes = await readFile(path);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  assert.equal(Buffer.from(digest).toString('hex'), expectedSha256, path + ' SHA-256 mismatch');
  const text = bytes.toString('utf8');
  let seenHeader = false;
  const sequence = [];
  for (const line of text.split(/\\r?\\n/)) {
    if (line.startsWith('>')) {
      if (seenHeader) break;
      seenHeader = true;
    } else if (seenHeader && line.length > 0) {
      sequence.push(line.trim());
    }
  }
  const value = sequence.join('');
  assert.ok(value.length > 0, path + ' has no FASTA sequence');
  return value;
}
`;
}

function workerHarnessSource() {
  return `import { parentPort, workerData } from 'node:worker_threads';

if (parentPort === null) throw new Error('worker harness requires a parent port');
const messageListeners = new Set();
const queuedMessages = [];
globalThis.addEventListener = (type, listener) => {
  if (type !== 'message') return;
  messageListeners.add(listener);
  while (queuedMessages.length > 0) listener({ data: queuedMessages.shift() });
};
globalThis.removeEventListener = (type, listener) => {
  if (type === 'message') messageListeners.delete(listener);
};
globalThis.postMessage = (message, transfer = []) => parentPort.postMessage(message, transfer);
globalThis.close = () => process.exit(0);
parentPort.on('message', (message) => {
  if (messageListeners.size === 0) queuedMessages.push(message);
  else for (const listener of messageListeners) listener({ data: message });
});
await import(workerData.moduleUrl);
`;
}
