#!/usr/bin/env node

import assert from 'node:assert/strict';
import { Worker as NodeWorker } from 'node:worker_threads';
import { copyFile, lstat, mkdir, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const QUERY_ROOT_SHA256 = Object.freeze({
  'human-igh.fa': '2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1',
  'mouse-igh.fa': '95b5811017138235ccf64cc116bd2eed573fdb026a7fca538b1fe29c4c1e00d7',
});

const [packageRootInput, queryRootInput, workspaceInput] = process.argv.slice(2);
assert.ok(packageRootInput, 'controlled package root is required');
assert.ok(queryRootInput, 'controlled query root is required');
assert.ok(workspaceInput, 'controlled smoke workspace is required');

const packageRoot = resolve(packageRootInput);
const queryRoot = resolve(queryRootInput);
const workspace = resolve(workspaceInput);
await requireControlledPath(packageRoot, 'package root');
await requireControlledPath(queryRoot, 'query root');
await requireControlledMutationPath(workspace, 'smoke workspace');
await assertDisjointPaths(workspace, packageRoot, 'smoke workspace must not overlap package root');
await assertDisjointPaths(workspace, queryRoot, 'smoke workspace must not overlap query root');

const directUrl = pathToFileURL(resolve(packageRoot, 'npm/dist/direct.js'));
const { createDirectAnnotator } = await import(`${directUrl.href}?exact-smoke=${Date.now()}`);
const workerUrl = pathToFileURL(resolve(packageRoot, 'npm/dist/worker.js'));
const { createWorkerAnnotator } = await import(`${workerUrl.href}?exact-smoke=${Date.now()}`);
const profiles = [
  {
    profile: 'human-bcr',
    pack: 'human-bcr@1',
    queryPath: resolve(queryRoot, 'human-igh.fa'),
    querySha256: QUERY_ROOT_SHA256['human-igh.fa'],
    organism: 'human',
    rawSha256: 'f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2',
  },
  {
    profile: 'mouse-bcr',
    pack: 'mouse-bcr@1',
    queryPath: resolve(queryRoot, 'mouse-igh.fa'),
    querySha256: QUERY_ROOT_SHA256['mouse-igh.fa'],
    organism: 'mouse',
    rawSha256: '76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2',
  },
];

await rm(workspace, { recursive: true, force: true });
await mkdir(workspace, { recursive: true, mode: 0o700 });
try {
  const relocated = resolve(workspace, 'relocated');
  await mkdir(relocated, { recursive: true, mode: 0o700 });
  await copyFile(resolve(packageRoot, 'npm/dist/cdr3po.wasm'), resolve(relocated, 'cdr3po.wasm'));
  for (const profile of profiles) {
    await copyFile(
      resolve(packageRoot, `references/${profile.pack}.fa.gz`),
      resolve(relocated, `${profile.pack}.fa.gz`),
    );
  }

  for (const profile of profiles) {
    const query = await firstFastaSequence(profile.queryPath, profile.querySha256);
    await exerciseProfile(createDirectAnnotator, profile, query);
    const seen = [];
    await exerciseProfile(createDirectAnnotator, profile, query, (asset) => {
      seen.push(asset);
      const filename = asset === 'wasm' ? 'cdr3po.wasm' : `${asset}.fa.gz`;
      return pathToFileURL(resolve(relocated, filename));
    });
    assert.deepEqual(seen, ['wasm', profile.pack]);
    await withBrowserWorker(workspace, async () => {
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
        const workerSeen = [];
        relocatedWorker = await createWorkerAnnotator({
          reference: { kind: 'profile', profile: profile.profile },
          locateAsset(asset) {
            workerSeen.push(asset);
            const filename = asset === 'wasm' ? 'cdr3po.wasm' : `${asset}.fa.gz`;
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
          `${profile.profile} default Worker record differed from Direct record`,
        );
        assert.ok(
          isDeepStrictEqual(await relocatedWorker.annotate(request), directRecord),
          `${profile.profile} relocated Worker record differed from Direct record`,
        );
        assert.deepEqual(workerSeen, ['wasm', profile.pack]);
      } finally {
        relocatedWorker?.dispose();
        defaultWorker?.dispose();
        direct?.dispose();
      }
    });
  }
} finally {
  await rm(workspace, { recursive: true, force: true });
}

console.log('controlled exact-profile Direct/Worker smoke passed');

async function exerciseProfile(createDirectAnnotator, profile, query, locateAsset) {
  const annotator = await createDirectAnnotator({
    reference: { kind: 'profile', profile: profile.profile },
    ...(locateAsset === undefined ? {} : { locateAsset }),
  });
  try {
    const record = annotator.annotate({
      sequence: query,
      scope: { kind: 'known', organism: profile.organism, locus: 'IGH' },
    });
    assert.equal(record.schema, 'cdr3po.annotation/2');
    assert.ok(
      record.result.airr.sequence === query,
      `${profile.profile} annotated sequence differed from input query`,
    );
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
    annotator.dispose();
  }
}

async function firstFastaSequence(path, expectedSha256) {
  const bytes = await readFile(path);
  assert.equal(await sha256(bytes), expectedSha256, `${path} SHA-256 mismatch`);
  const text = bytes.toString('utf8');
  let seenHeader = false;
  const sequence = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('>')) {
      if (seenHeader) break;
      seenHeader = true;
    } else if (seenHeader && line.length > 0) {
      sequence.push(line.trim());
    }
  }
  const value = sequence.join('');
  assert.ok(value.length > 0, `${path} has no FASTA sequence`);
  return value;
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Buffer.from(digest).toString('hex');
}

async function withBrowserWorker(workspace, run) {
  const harness = resolve(workspace, 'worker-harness.mjs');
  await writeFile(
    harness,
    `import { parentPort, workerData } from 'node:worker_threads';
if (parentPort === null) throw new Error('worker harness requires a parent port');
const listeners = new Set();
const queued = [];
globalThis.addEventListener = (type, listener) => {
  if (type !== 'message') return;
  listeners.add(listener);
  while (queued.length > 0) listener({ data: queued.shift() });
};
globalThis.removeEventListener = (type, listener) => {
  if (type === 'message') listeners.delete(listener);
};
globalThis.postMessage = (message, transfer = []) => parentPort.postMessage(message, transfer);
globalThis.close = () => process.exit(0);
parentPort.on('message', (message) => {
  if (listeners.size === 0) queued.push(message);
  else for (const listener of listeners) listener({ data: message });
});
await import(workerData.moduleUrl);
`,
    'utf8',
  );
  const terminationPromises = [];
  const activeWorkers = new Set();
  class NodeBrowserWorker {
    #worker;
    #listeners = new Map();
    #terminationRequested = false;

    constructor(moduleUrl) {
      this.#worker = new NodeWorker(pathToFileURL(harness), {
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
