#!/usr/bin/env node
/**
 * Slim cross-OS (Linux/macOS/Windows) packed-tarball consumer smoke test.
 *
 * Clean-installs a packed `@obenno/cdr3po` `.tgz` with npm and/or Bun inside a
 * fresh OS temp directory and verifies:
 *   1. Optional exact SHA-256 of the `.tgz` artifact.
 *   2. Side-effect-free root import + shared error helpers (root only on the frozen 1.1.0 artifact).
 *   3. Direct Annotator: custom FASTA, bundled `human-bcr` and `mouse-bcr` packs (default `file:` URLs),
 *      typed error handling (`QUERY_REQUIRED`, `PROFILE_SCOPE_MISMATCH`, `ANNOTATOR_DISPOSED`), idempotent dispose.
 *   4. Worker Annotator (native `Worker` on Bun, minimal `node:worker_threads` bridge on Node):
 *      exact parity with Direct on custom FASTA and bundled `human-bcr` pack + clean disposal.
 *
 * Usage:
 *   node scripts/smoke-cross-os.mjs <tarball-path> [--runtimes npm,bun] [--expected-sha256 <hex>]
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixturePath = join(repoRoot, 'tests', 'fixtures', 'trust4_port_toy.fa');

const options = parseArgs(process.argv.slice(2));
const tarballPath = resolve(options.tarball);
const tarballBytes = await readFile(tarballPath);
const actualSha256 = createHash('sha256').update(tarballBytes).digest('hex');
const frozenV110 = actualSha256 === '7f9b82633c92c538e23d9f60e76884504cb7d83fc6226458dc580b873ec573fb';

if (options.expectedSha256 !== null) {
  assert.equal(
    actualSha256,
    options.expectedSha256.toLowerCase(),
    `tarball SHA-256 mismatch: expected ${options.expectedSha256}, got ${actualSha256}`,
  );
}

for (const runtime of options.runtimes) {
  await runConsumerSmoke(runtime, tarballPath);
}

console.log(
  `cross-os smoke passed (${process.platform}/${process.arch}): runtimes=[${options.runtimes.join(',')}] sha256=${actualSha256.slice(0, 12)}`,
);

function parseArgs(argv) {
  let tarball = null;
  let runtimes = ['npm', 'bun'];
  let expectedSha256 = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--runtimes') {
      runtimes = parseRuntimes(argv[++i]);
    } else if (arg.startsWith('--runtimes=')) {
      runtimes = parseRuntimes(arg.slice('--runtimes='.length));
    } else if (arg === '--expected-sha256') {
      expectedSha256 = argv[++i] ?? null;
    } else if (arg.startsWith('--expected-sha256=')) {
      expectedSha256 = arg.slice('--expected-sha256='.length);
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/smoke-cross-os.mjs <tarball-path> [--runtimes npm,bun] [--expected-sha256 <hex>]',
      );
      process.exit(0);
    } else if (!arg.startsWith('-') && tarball === null) {
      tarball = arg;
    } else {
      throw new Error(`Unknown or duplicate argument: ${arg}`);
    }
  }

  assert.ok(tarball, 'tarball path is required');
  if (expectedSha256 !== null) {
    assert.match(expectedSha256, /^[0-9a-fA-F]{64}$/, '--expected-sha256 must be a 64-char hex digest');
  }
  return { tarball, runtimes, expectedSha256 };
}

function parseRuntimes(value) {
  assert.ok(value, '--runtimes requires a comma-separated value (npm,bun)');
  const list = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  assert.ok(list.length > 0, '--runtimes must include at least one runtime');
  for (const runtime of list) {
    assert.ok(runtime === 'npm' || runtime === 'bun', `unsupported runtime: ${runtime}`);
  }
  return list;
}

async function runConsumerSmoke(runtime, sourceTarball) {
  const workspace = await mkdtemp(join(tmpdir(), `cdr3po-${runtime}-smoke-`));
  try {
    await copyFile(sourceTarball, join(workspace, 'package.tgz'));
    await copyFile(fixturePath, join(workspace, 'fixture.fa'));
    await writeFile(
      join(workspace, 'package.json'),
      `${JSON.stringify({ name: `cdr3po-${runtime}-cross-os-smoke`, version: '1.0.0', private: true, type: 'module' }, null, 2)}\n`,
      'utf8',
    );
    await writeFile(join(workspace, 'consumer.mjs'), consumerSource(runtime), 'utf8');
    await writeFile(join(workspace, 'worker-harness.mjs'), workerHarnessSource(), 'utf8');

    if (runtime === 'npm') {
      const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      await execInWorkspace(
        npmBin,
        ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', '--offline', './package.tgz'],
        workspace,
        { shell: process.platform === 'win32' },
      );
      await execInWorkspace(process.execPath, ['consumer.mjs'], workspace);
    } else {
      await execInWorkspace(
        'bun',
        ['add', '--ignore-scripts', '--no-progress', '--no-save', '--offline', './package.tgz'],
        workspace,
      );
      await execInWorkspace('bun', ['consumer.mjs'], workspace);
    }
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function execInWorkspace(command, args, cwd, extraOptions = {}) {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    ...extraOptions,
  });
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
}

function consumerSource(runtime) {
  return `import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Worker as NodeWorker } from 'node:worker_threads';
import { isDeepStrictEqual } from 'node:util';

const installedPkg = JSON.parse(
  await readFile(new URL('./node_modules/@obenno/cdr3po/package.json', import.meta.url), 'utf8'),
);

// 1. Root entry is inert (zero WASM instantiation or fetch)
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
assert.equal(root.VERSION, installedPkg.version);
assert.equal(root.COMPATIBILITY_PROFILES.length, 2);
assert.equal(root.REFERENCE_PACKS.length, 2);
assert.equal(rootInstantiations, 0);
assert.equal(rootFetches, 0);

// 2. Single-import error helper re-exports match across all 3 entries
const directMod = await import('@obenno/cdr3po/direct');
const workerMod = await import('@obenno/cdr3po/worker');
if (!${frozenV110}) {
  assert.equal(directMod.Cdr3poError, root.Cdr3poError);
  assert.equal(workerMod.Cdr3poError, root.Cdr3poError);
  assert.equal(directMod.isCdr3poError, root.isCdr3poError);
  assert.equal(workerMod.isCdr3poError, root.isCdr3poError);
}

const fixture = await readFile(new URL('./fixture.fa', import.meta.url));
const query = 'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';

// 3. Direct: custom FASTA + typed errors + idempotent dispose
const customDirect = await directMod.createDirectAnnotator({
  reference: { kind: 'custom', bytes: fixture },
});
const customRecord = customDirect.annotate(query);
assert.equal(customRecord.schema, 'cdr3po.annotation/2');
assert.equal(customRecord.result.airr.sequence, query);
assert.equal(customRecord.provenance.qualification.reason, 'CUSTOM_REFERENCE');
assert.throws(
  () => customDirect.annotate('   \\n\\t'),
  (err) => root.isCdr3poError(err) && err.code === 'QUERY_REQUIRED',
);
customDirect.dispose();
customDirect.dispose();
assert.throws(
  () => customDirect.annotate(query),
  (err) => root.isCdr3poError(err) && err.code === 'ANNOTATOR_DISPOSED',
);

// 4. Direct: bundled human-bcr & mouse-bcr packs via default OS file:// URLs
const humanDirect = await directMod.createDirectAnnotator({
  reference: { kind: 'profile', profile: 'human-bcr' },
});
const humanProfile = root.COMPATIBILITY_PROFILES.find((entry) => entry.id === 'human-bcr');
const mouseProfile = root.COMPATIBILITY_PROFILES.find((entry) => entry.id === 'mouse-bcr');
const humanQualified = humanProfile?.qualificationState === 'qualified';
const mouseQualified = mouseProfile?.qualificationState === 'qualified';
const humanRequest = {
  sequence: query,
  scope: { kind: 'known', organism: 'human', locus: 'IGH' },
};
const ambiguousRequest = { sequence: 'ATGN', scope: { ...humanRequest.scope, locus: 'IGK' } };
let humanRecord;
let ambiguousRecord;
try {
  humanRecord = humanDirect.annotate(humanRequest);
  ambiguousRecord = humanDirect.annotate(ambiguousRequest);
  if (!${frozenV110}) {
    assert.deepEqual(ambiguousRecord.provenance.qualification, {
      status: 'unqualified',
      evidenceId: null,
      reason: humanQualified ? 'OUTSIDE_QUALIFIED_SCOPE' : 'PROFILE_NOT_QUALIFIED',
    });
  }
  assert.equal(humanRecord.schema, 'cdr3po.annotation/2');
  assert.equal(humanRecord.provenance.compatibilityProfile.id, 'human-bcr');
  assert.equal(humanRecord.provenance.reference.packId, 'human-bcr@1');
  assert.equal(humanRecord.provenance.qualification.status, humanQualified ? 'qualified' : 'unqualified');
  assert.equal(humanRecord.provenance.qualification.reason, humanQualified ? null : 'PROFILE_NOT_QUALIFIED');
  if (humanProfile?.revision >= 5) {
    assert.deepEqual(humanDirect.annotate(query), humanRecord);
    assert.deepEqual(humanDirect.annotate({ sequence: query, scope: { kind: 'known', organism: 'human' } }), humanRecord);
    assert.deepEqual(humanDirect.annotate({ sequence: query, scope: { kind: 'known', locus: 'IGH' } }), humanRecord);
    assert.throws(
      () => humanDirect.annotate({ sequence: query, scope: { kind: 'known', organism: 'mouse' } }),
      (err) => root.isCdr3poError(err) && err.code === 'PROFILE_SCOPE_MISMATCH',
    );
    assert.throws(
      () => humanDirect.annotate({ sequence: query, scope: { kind: 'known', locus: 'TRA' } }),
      (err) => root.isCdr3poError(err) && err.code === 'PROFILE_SCOPE_MISMATCH',
    );
  }
  assert.throws(
    () => humanDirect.annotate({ sequence: query, scope: { kind: 'known', organism: 'mouse', locus: 'IGH' } }),
    (err) => root.isCdr3poError(err) && err.code === 'PROFILE_SCOPE_MISMATCH',
  );
} finally {
  humanDirect.dispose();
}

const mouseDirect = await directMod.createDirectAnnotator({
  reference: { kind: 'profile', profile: 'mouse-bcr' },
});
try {
  const mouseRecord = mouseDirect.annotate({
    sequence: query,
    scope: { kind: 'known', organism: 'mouse', locus: 'IGH' },
  });
  assert.equal(mouseRecord.schema, 'cdr3po.annotation/2');
  assert.equal(mouseRecord.provenance.compatibilityProfile.id, 'mouse-bcr');
  assert.equal(mouseRecord.provenance.reference.packId, 'mouse-bcr@1');
  assert.equal(mouseRecord.provenance.qualification.status, mouseQualified ? 'qualified' : 'unqualified');
  assert.equal(mouseRecord.provenance.qualification.reason, mouseQualified ? null : 'PROFILE_NOT_QUALIFIED');
} finally {
  mouseDirect.dispose();
}

// 5. Worker: exact parity with Direct on custom FASTA and bundled human-bcr pack
await withWorkerRuntime(async () => {
  const customWorker = await workerMod.createWorkerAnnotator({
    reference: { kind: 'custom', bytes: fixture },
  });
  try {
    const workerCustomRecord = await customWorker.annotate(query);
    assert.ok(isDeepStrictEqual(workerCustomRecord, customRecord), 'Worker custom record differed from Direct');
    customWorker.dispose();
    customWorker.dispose();
    await assert.rejects(
      customWorker.annotate(query),
      (err) => root.isCdr3poError(err) && err.code === 'ANNOTATOR_DISPOSED',
    );
  } finally {
    customWorker.dispose();
  }

  const humanWorker = await workerMod.createWorkerAnnotator({
    reference: { kind: 'profile', profile: 'human-bcr' },
  });
  try {
    const workerHumanRecord = await humanWorker.annotate(humanRequest);
    assert.ok(isDeepStrictEqual(workerHumanRecord, humanRecord), 'Worker human-bcr record differed from Direct');
    assert.deepEqual(await humanWorker.annotate(ambiguousRequest), ambiguousRecord);
    if (humanProfile?.revision >= 5) {
      assert.deepEqual(await humanWorker.annotate(query), humanRecord);
      assert.deepEqual(await humanWorker.annotate({ sequence: query, scope: { kind: 'known', organism: 'human' } }), humanRecord);
      assert.deepEqual(await humanWorker.annotate({ sequence: query, scope: { kind: 'known', locus: 'IGH' } }), humanRecord);
      await assert.rejects(
        humanWorker.annotate({ sequence: query, scope: { kind: 'known', organism: 'mouse' } }),
        (err) => root.isCdr3poError(err) && err.code === 'PROFILE_SCOPE_MISMATCH' && err.details.locus === null,
      );
      await assert.rejects(
        humanWorker.annotate({ sequence: query, scope: { kind: 'known', locus: 'TRA' } }),
        (err) => root.isCdr3poError(err) && err.code === 'PROFILE_SCOPE_MISMATCH' && err.details.organism === null,
      );
    }
  } finally {
    humanWorker.dispose();
  }
});

console.log(${JSON.stringify(runtime)} + ' cross-os consumer smoke passed (' + process.platform + '/' + process.arch + ')');

async function withWorkerRuntime(run) {
  if (${JSON.stringify(runtime)} === 'bun') {
    assert.equal(typeof globalThis.Worker, 'function', 'Bun must expose native Worker');
    const OriginalWorker = globalThis.Worker;
    const exits = [];
    class TrackedBunWorker {
      constructor(...args) {
        const worker = new OriginalWorker(...args);
        const origTerminate = worker.terminate.bind(worker);
        let done = false;
        let resolveExit;
        exits.push(new Promise((r) => { resolveExit = r; }));
        const finish = () => {
          if (done) return;
          done = true;
          resolveExit();
        };
        worker.addEventListener('close', finish, { once: true });
        Object.defineProperty(worker, 'terminate', {
          configurable: true,
          value() {
            const res = origTerminate();
            if (res && typeof res.then === 'function') void Promise.resolve(res).finally(finish);
            return res;
          },
        });
        return worker;
      }
    }
    globalThis.Worker = TrackedBunWorker;
    try {
      await run();
    } finally {
      globalThis.Worker = OriginalWorker;
      await waitWithTimeout(exits, 10_000);
    }
    return;
  }

  const activeWorkers = new Set();
  const exits = [];
  class NodeBrowserWorker {
    #worker;
    #listeners = new Map();
    #terminated = false;

    constructor(moduleUrl) {
      this.#worker = new NodeWorker(new URL('./worker-harness.mjs', import.meta.url), {
        type: 'module',
        workerData: { moduleUrl: String(moduleUrl) },
      });
      activeWorkers.add(this.#worker);
      exits.push(new Promise((resolveExit) => {
        this.#worker.once('exit', () => {
          activeWorkers.delete(this.#worker);
          resolveExit();
        });
      }));
      this.#worker.on('message', (data) => this.#emit('message', { data }));
      this.#worker.on('messageerror', (error) => this.#emit('messageerror', { data: error }));
      this.#worker.on('error', (error) =>
        this.#emit('error', { error, message: error.message, preventDefault() {} }),
      );
      this.#worker.on('exit', (code) => this.#emit('close', { code }));
    }

    addEventListener(type, listener) {
      const set = this.#listeners.get(type) ?? new Set();
      set.add(listener);
      this.#listeners.set(type, set);
    }

    removeEventListener(type, listener) {
      this.#listeners.get(type)?.delete(listener);
    }

    postMessage(message, transfer = []) {
      this.#worker.postMessage(message, transfer);
    }

    terminate() {
      if (this.#terminated) return;
      this.#terminated = true;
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
    await waitWithTimeout(exits, 10_000);
  }
}

async function waitWithTimeout(promises, timeoutMs) {
  if (promises.length === 0) return;
  let timer;
  await Promise.race([
    Promise.all(promises),
    new Promise((r) => {
      timer = setTimeout(r, timeoutMs);
      timer.unref?.();
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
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
