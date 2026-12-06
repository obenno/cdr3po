import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';

let phase = 'arguments';
let cleanupMutationRoot = null;
function failWithoutPayload() {
  if (cleanupMutationRoot !== null) {
    try {
      fs.rmSync(cleanupMutationRoot, { recursive: true, force: true });
    } catch {}
  }
  fs.writeSync(2, `installed consumer checks failed: ${phase}\n`);
  process.exit(1);
}
process.on('uncaughtException', failWithoutPayload);
process.on('unhandledRejection', failWithoutPayload);

const [runtime, projectRootInput, inputRootInput] = process.argv.slice(2);
assert.ok(runtime === 'npm' || runtime === 'bun', 'runtime must be npm or bun');
assert.ok(
  projectRootInput && inputRootInput,
  'usage: smoke-installed-consumer RUNTIME PROJECT INPUT_ROOT',
);
const projectRoot = path.resolve(projectRootInput);
const inputRoot = path.resolve(inputRootInput);
const queryRoot = path.join(inputRoot, 'queries');
const fixturePath = path.join(inputRoot, 'fixture.fa');
const workerHostPath = path.join(inputRoot, 'worker-node-host.mjs');
const installedRoot = path.resolve(projectRoot, 'node_modules/@obenno/cdr3po');
assert.equal(
  path.resolve(fileURLToPath(import.meta.url)),
  path.resolve(projectRoot, 'smoke-installed-consumer.mjs'),
  'installed consumer harness must execute from the clean consumer project',
);
phase = 'package-import';
const root = await import('@obenno/cdr3po');
const directModule = await import('@obenno/cdr3po/direct');
const workerModule = await import('@obenno/cdr3po/worker');
assert.strictEqual(
  root,
  await import(pathToFileURL(path.join(installedRoot, 'npm/dist/index.js')).href),
  'installed root package resolution drift',
);
assert.strictEqual(
  directModule,
  await import(pathToFileURL(path.join(installedRoot, 'npm/dist/direct.js')).href),
  'installed Direct package resolution drift',
);
assert.strictEqual(
  workerModule,
  await import(pathToFileURL(path.join(installedRoot, 'npm/dist/worker.js')).href),
  'installed Worker package resolution drift',
);
const { createDirectAnnotator } = directModule;
const { createWorkerAnnotator } = workerModule;
const resourceTracker = createResourceTracker();
const workerTerminationPromises = [];
const workerResources = { active: 0, created: 0, terminated: 0 };
const mutationRoot = path.join(projectRoot, '.cdr3po-installed-consumer-mutations');

phase = 'package-metadata';
assert.equal(root.PACKAGE_NAME, '@obenno/cdr3po');
assert.equal(root.VERSION, '1.0.0');
assert.equal(root.PACKAGE_METADATA.publicationStatus, 'APPROVED_FOR_PUBLIC_NPM');
assert.equal(root.COMPATIBILITY_PROFILES[0].queryPreparationPolicy, 'iupac-query-preparation/1');
assert.equal(root.COMPATIBILITY_PROFILES[0].runtimeLimitPolicy, 'runtime-limits/1');
const runtimeImmutability = assertPublicMetadataImmutability(root);

phase = 'input-binding';
const fixture = fs.readFileSync(fixturePath);
const fixtureIdentity = fileMeasurement(fixturePath);
const workerHostIdentity = runtime === 'npm'
  ? fileMeasurement(workerHostPath)
  : null;
const queryIdentities = Object.freeze(Object.fromEntries(
  ['human-igh.fa', 'mouse-igh.fa'].map((filename) => [
    filename,
    fileMeasurement(path.join(queryRoot, filename)),
  ]),
));
const query = 'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';
phase = 'direct-checks';
const directFailures = {};
let directRecord;
let workerImplementation;
let workerDefaultCapacity;
let workerDisposal;
let workerStartupFailure;
let workerReferenceFailure;
let workerProtocolFailure;
fs.rmSync(mutationRoot, { recursive: true, force: true });
fs.mkdirSync(mutationRoot, { recursive: true, mode: 0o700 });
cleanupMutationRoot = mutationRoot;
try {
  const integrityMutantPath = createIntegrityMutant(mutationRoot, installedRoot);
  const direct = await createTrackedDirect({ reference: { kind: 'custom', bytes: fixture } });
  try {
    directRecord = direct.annotate(query);
    assert.deepEqual(direct.annotate(query), directRecord);
    const prepared = direct.annotate(' acgtryswkmbdhvn-5\u0085é\n');
    assert.equal(prepared.result.airr.sequence, 'ACGTRYSWKMBDHVNNNNN');
    assert.equal(prepared.provenance.queryPreparationPolicy, 'iupac-query-preparation/1');
    directFailures.queryBytes = captureSyncError(
      () => direct.annotate('A'.repeat(root.RUNTIME_LIMITS.queryBytes + 1)),
      'RESOURCE_LIMIT_EXCEEDED',
      'query_bytes',
    );
    directFailures.queryTransportBytes = captureSyncError(
      () => direct.annotate('A'.repeat(root.RUNTIME_LIMITS.queryTransportBytes + 1)),
      'RESOURCE_LIMIT_EXCEEDED',
      'query_transport_bytes',
    );
    directFailures.queryRequired = captureSyncError(
      () => direct.annotate(' \n\t'),
      'QUERY_REQUIRED',
    );
  } finally {
    direct.dispose();
    direct.dispose();
  }
  directFailures.disposed = captureSyncError(() => direct.annotate(query), 'ANNOTATOR_DISPOSED');

  directFailures.missingWasm = await captureAsyncError(
    createTrackedDirect({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => new URL('file:///definitely/missing/cdr3po.wasm'),
    }),
    'ASSET_LOAD_FAILED',
    undefined,
    { asset: 'wasm' },
  );
  directFailures.integrity = await captureAsyncError(
    createTrackedDirect({
      reference: { kind: 'profile', profile: 'human-bcr' },
      locateAsset: integrityMutantLocator(installedRoot, integrityMutantPath),
    }),
    'REFERENCE_INTEGRITY_MISMATCH',
  );

  phase = 'worker-checks';
  workerImplementation = await withWorkerRuntime(runtime, async () => {
    const worker = await createTrackedWorker({
      reference: { kind: 'custom', bytes: fixture },
      maxPending: 2,
    });
    try {
      assert.deepEqual(await worker.annotate(query), directRecord);
      const order = [];
      const accepted = [
        worker.annotate('ATGC').then((record) => {
          order.push('first');
          return record;
        }),
        worker.annotate('ATGCA').then((record) => {
          order.push('second');
          return record;
        }),
      ];
      for (const queued of accepted) queued.catch(() => {});
      const capacityFailure = await captureAsyncError(
        worker.annotate('ATGCAA'),
        'WORKER_CAPACITY_EXCEEDED',
      );
      await Promise.all(accepted);
      assert.deepEqual(order, ['first', 'second']);
      const resourceFailure = await captureAsyncError(
        worker.annotate('A'.repeat(root.RUNTIME_LIMITS.queryBytes + 1)),
        'RESOURCE_LIMIT_EXCEEDED',
        'query_bytes',
      );
      const queryFailure = await captureAsyncError(
        worker.annotate(' \n\t'),
        'QUERY_REQUIRED',
      );
      assert.notEqual(capacityFailure.code, resourceFailure.code);
      return {
        implementation: runtime === 'bun' ? 'native-bun-worker' : 'node-worker-thread-browser-host',
        capacityFailure,
        resourceFailure,
        queryFailure,
      };
    } finally {
      worker.dispose();
      worker.dispose();
    }
  });

  workerDefaultCapacity = await withWorkerRuntime(runtime, async () => {
    const worker = await createTrackedWorker({
      reference: { kind: 'custom', bytes: fixture },
    });
    try {
      const accepted = Array.from({ length: 64 }, (_, index) =>
        worker.annotate(index % 2 === 0 ? 'ATGC' : 'ATGCA'),
      );
      for (const queued of accepted) queued.catch(() => {});
      await assert.rejects(
        worker.annotate('ATGCAA'),
        (error) =>
          error?.code === 'WORKER_CAPACITY_EXCEEDED' &&
          error?.details?.pending === 64 &&
          error?.details?.capacity === 64,
      );
      await Promise.all(accepted);
      return 64;
    } finally {
      worker.dispose();
    }
  });

  workerDisposal = await withWorkerRuntime(runtime, async () => {
    const worker = await createTrackedWorker({
      reference: { kind: 'custom', bytes: fixture },
    });
    const pending = worker.annotate(query);
    worker.dispose();
    worker.dispose();
    await assert.rejects(pending, (error) => error?.code === 'ANNOTATOR_DISPOSED');
    await assert.rejects(worker.annotate(query), (error) => error?.code === 'ANNOTATOR_DISPOSED');
    return 'pending-and-future-rejected';
  });

  workerStartupFailure = await withFailingWorker(async () => {
    return captureAsyncError(
      createWorkerAnnotator({ reference: { kind: 'custom', bytes: fixture } }),
      'WORKER_START_FAILED',
    );
  });

  workerReferenceFailure = await withWorkerRuntime(runtime, () =>
    captureAsyncError(
      createWorkerAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: integrityMutantLocator(installedRoot, integrityMutantPath),
      }),
      'REFERENCE_INTEGRITY_MISMATCH',
    ));

  workerProtocolFailure = await exerciseInstalledProtocolFailure(runtime, installedRoot, fixture);
} finally {
  fs.rmSync(mutationRoot, { recursive: true, force: true });
  cleanupMutationRoot = null;
}

phase = 'profile-checks';
const exactProfiles = [];
for (const descriptor of [
  { profile: 'human-bcr', pack: 'human-bcr@1', organism: 'human', queryFile: 'human-igh.fa', querySha256: '2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1' },
  { profile: 'mouse-bcr', pack: 'mouse-bcr@1', organism: 'mouse', queryFile: 'mouse-igh.fa', querySha256: '95b5811017138235ccf64cc116bd2eed573fdb026a7fca538b1fe29c4c1e00d7' },
]) {
  const exactQuery = firstFastaSequence(path.join(queryRoot, descriptor.queryFile), descriptor.querySha256);
  const defaultDirect = await createTrackedDirect({ reference: { kind: 'profile', profile: descriptor.profile } });
  const relocated = [];
  const relocatedDirect = await createTrackedDirect({
    reference: { kind: 'profile', profile: descriptor.profile },
    locateAsset(asset) {
      relocated.push(asset);
      return pathToFileURL(
        path.join(
          installedRoot,
          asset === 'wasm' ? 'npm/dist/cdr3po.wasm' : `references/${asset}.fa.gz`,
        ),
      );
    },
  });
  try {
    const request = {
      sequence: exactQuery,
      scope: { kind: 'known', organism: descriptor.organism, locus: 'IGH' },
    };
    const defaultRecord = defaultDirect.annotate(request);
    assert.deepEqual(relocatedDirect.annotate(request), defaultRecord);
    assert.deepEqual(relocated, ['wasm', descriptor.pack]);
    assert.equal(defaultRecord.provenance.compatibilityProfile.id, descriptor.profile);
    assert.equal(defaultRecord.provenance.reference.packId, descriptor.pack);
    assert.equal(defaultRecord.provenance.qualification.status, 'qualified');
    assert.equal(
      defaultRecord.provenance.qualification.evidenceId,
      'cdr3po-1.0.0-bcr-qualification-2026-12-06',
    );
    assert.equal(defaultRecord.provenance.qualification.reason, null);
    const mismatchedOrganism = descriptor.organism === 'human' ? 'mouse' : 'human';
    assert.throws(
      () => defaultDirect.annotate({
        sequence: exactQuery,
        scope: {
          kind: 'known',
          organism: mismatchedOrganism,
          locus: 'IGH',
        },
      }),
      (error) =>
        error?.code === 'PROFILE_SCOPE_MISMATCH' &&
        error?.details?.profile === descriptor.profile &&
        error?.details?.expectedOrganism === descriptor.organism &&
        error?.details?.actualOrganism === mismatchedOrganism &&
        error?.details?.locus === 'IGH',
    );
    const mismatchedLocus = descriptor.profile === 'human-bcr' ? 'TRA' : 'TRB';
    assert.throws(
      () => defaultDirect.annotate({
        sequence: exactQuery,
        scope: {
          kind: 'known',
          organism: descriptor.organism,
          locus: mismatchedLocus,
        },
      }),
      (error) => error?.code === 'PROFILE_SCOPE_MISMATCH',
    );
    const workerProfileChecks = await withWorkerRuntime(runtime, async () => {
      const worker = await createTrackedWorker({
        reference: { kind: 'profile', profile: descriptor.profile },
      });
      try {
        const record = await worker.annotate(request);
        const organismError = await worker.annotate({
          sequence: exactQuery,
          scope: {
            kind: 'known',
            organism: mismatchedOrganism,
            locus: 'IGH',
          },
        }).catch((error) => error);
        assert.deepEqual(organismError?.toJSON(), {
          schema: 'cdr3po.error/1',
          code: 'PROFILE_SCOPE_MISMATCH',
          operation: 'annotation.annotate',
          message: 'query organism is outside the selected compatibility profile',
          details: {
            profile: descriptor.profile,
            expectedOrganism: descriptor.organism,
            actualOrganism: mismatchedOrganism,
            locus: 'IGH',
          },
        });
        const locusError = await worker.annotate({
          sequence: exactQuery,
          scope: {
            kind: 'known',
            organism: descriptor.organism,
            locus: mismatchedLocus,
          },
        }).catch((error) => error);
        assert.equal(locusError?.code, 'PROFILE_SCOPE_MISMATCH');
        assert.equal((await worker.annotate(request)).schema, 'cdr3po.annotation/2');
        return { locusError, organismError, record };
      } finally {
        worker.dispose();
      }
    });
    assert.deepEqual(workerProfileChecks.record, defaultRecord);
    exactProfiles.push({
      profile: descriptor.profile,
      pack: descriptor.pack,
      recordSha256: sha256(Buffer.from(JSON.stringify(defaultRecord))),
      qualification: defaultRecord.provenance.qualification,
      directWorkerParity: true,
      scopeFailures: Object.freeze({
        direct: Object.freeze({
          organism: 'PROFILE_SCOPE_MISMATCH',
          locus: 'PROFILE_SCOPE_MISMATCH',
        }),
        worker: Object.freeze({
          organism: workerProfileChecks.organismError.code,
          locus: workerProfileChecks.locusError.code,
        }),
      }),
    });
  } finally {
    relocatedDirect.dispose();
    defaultDirect.dispose();
  }
}

await Promise.all(workerTerminationPromises);
phase = 'cleanup';
const resourceCleanup = resourceTracker.snapshot();
assert.deepEqual(resourceCleanup, {
  activeDirect: 0,
  activeWorkers: 0,
  createdDirect: resourceCleanup.createdDirect,
  createdWorkers: resourceCleanup.createdWorkers,
  terminatedDirect: resourceCleanup.createdDirect,
  terminatedWorkers: resourceCleanup.createdWorkers,
});
assert.deepEqual(workerResources, {
  active: 0,
  created: workerResources.created,
  terminated: workerResources.created,
});
const installedPackageRestoration = inspectInstalledPackage(installedRoot);

const output = {
  schema: 'cdr3po.installed-consumer-behavior/1',
  status: 'passed',
  runtime,
  workerImplementation: workerImplementation.implementation,
  direct: {
    repeatedDeterministic: true,
    resultSha256: sha256(Buffer.from(JSON.stringify(directRecord))),
    disposal: 'idempotent-terminal',
    failures: directFailures,
  },
  worker: {
    directParity: true,
    fifo: true,
    capacity: 2,
    defaultCapacity: workerDefaultCapacity,
    capacityError: workerImplementation.capacityFailure,
    resourceLimitError: workerImplementation.resourceFailure,
    queryFailure: workerImplementation.queryFailure,
    referenceFailure: workerReferenceFailure,
    protocolFailure: workerProtocolFailure,
    disposal: workerDisposal,
    startupFailure: workerStartupFailure,
  },
  queryPreparation: {
    policy: 'iupac-query-preparation/1',
    ambiguityPreserved: true,
    unsupportedScalarsMappedToN: true,
  },
  runtimeLimits: {
    policy: 'runtime-limits/1',
    queryBytes: root.RUNTIME_LIMITS.queryBytes,
    queryTransportBytes: root.RUNTIME_LIMITS.queryTransportBytes,
  },
  runtimeImmutability,
  exactProfiles,
  inputBindings: {
    fixture: fixtureIdentity,
    queries: queryIdentities,
    workerHost: workerHostIdentity,
  },
  installedPackageRestoration,
  cleanup: {
    complete: true,
    unsettled: resourceCleanup.activeDirect + resourceCleanup.activeWorkers + workerResources.active,
    resources: { ...resourceCleanup, workerThreads: { ...workerResources } },
  },
};
assert.equal(output.cleanup.unsettled, 0);
phase = 'evidence-output';
process.stdout.write(`${JSON.stringify(output)}\n`);

function fileMeasurement(file) {
  const bytes = fs.readFileSync(file);
  return Object.freeze({ bytes: bytes.length, sha256: sha256(bytes) });
}

function assertPublicMetadataImmutability(rootModule) {
  const checks = [
    ['CDR3PO_ERROR_CODES', rootModule.CDR3PO_ERROR_CODES, () => rootModule.CDR3PO_ERROR_CODES.push('MUTATED')],
    ['COMPARED_FIELDS', rootModule.COMPARED_FIELDS, () => { rootModule.COMPARED_FIELDS[0] = 'mutated'; }],
    ['COMPATIBILITY_PROFILES', rootModule.COMPATIBILITY_PROFILES, () => {
      rootModule.COMPATIBILITY_PROFILES[0].trust4Baseline.commit = 'mutated';
    }],
    ['PACKAGE_METADATA', rootModule.PACKAGE_METADATA, () => { rootModule.PACKAGE_METADATA.version = '9.9.9'; }],
    ['REFERENCE_PACKS', rootModule.REFERENCE_PACKS, () => { rootModule.REFERENCE_PACKS[0].asset = 'mutated'; }],
    ['RUNTIME_LIMITS', rootModule.RUNTIME_LIMITS, () => { rootModule.RUNTIME_LIMITS.queryBytes = 0; }],
  ];
  for (const [name, value, mutate] of checks) {
    assert.equal(Object.isFrozen(value), true, `${name} is not frozen`);
    assert.throws(mutate, TypeError, `${name} accepted a runtime mutation`);
  }
  assert.equal(Object.isFrozen(rootModule.COMPATIBILITY_PROFILES[0].trust4Baseline), true);
  assert.equal(Object.isFrozen(rootModule.PACKAGE_METADATA), true);
  assert.equal(Object.isFrozen(rootModule.REFERENCE_PACKS[0]), true);
  return Object.freeze({ status: 'passed', checked: Object.freeze(checks.map(([name]) => name)) });
}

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

async function withWorkerRuntime(runtimeName, callback) {
  const scopedActiveWorkers = new Set();
  const scopedUnterminatedWorkers = new Set();
  const scopedTerminationPromises = [];
  if (runtimeName === 'bun') {
    assert.equal(typeof globalThis.Worker, 'function', 'Bun must expose native Worker');
    const OriginalWorker = globalThis.Worker;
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
          scopedActiveWorkers.delete(worker);
          scopedUnterminatedWorkers.delete(worker);
          workerResources.active -= 1;
          workerResources.terminated += 1;
          resolveTermination();
        };
        scopedActiveWorkers.add(worker);
        scopedUnterminatedWorkers.add(worker);
        workerResources.created += 1;
        workerResources.active += 1;
        scopedTerminationPromises.push(termination);
        workerTerminationPromises.push(termination);
        worker.addEventListener('close', markTerminated, { once: true });
        Object.defineProperty(worker, 'terminate', {
          configurable: true,
          value() {
            scopedUnterminatedWorkers.delete(worker);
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
    let callbackFailed = false;
    try {
      return await callback();
    } catch (error) {
      callbackFailed = true;
      throw error;
    } finally {
      globalThis.Worker = OriginalWorker;
      const leakedWorkers = callbackFailed ? 0 : scopedUnterminatedWorkers.size;
      if (callbackFailed || leakedWorkers > 0) {
        for (const worker of scopedActiveWorkers) worker.terminate();
      }
      const exited = await waitForWorkerTerminations(scopedTerminationPromises);
      if (!exited) {
        for (const worker of scopedActiveWorkers) worker.terminate();
      }
      if (!callbackFailed) {
        assert.equal(leakedWorkers, 0, `worker runtime leaked ${leakedWorkers} active worker(s)`);
        assert.equal(exited, true, 'worker runtime timed out waiting for worker termination');
      }
    }
  }
  class NodeBrowserWorker {
    #worker;
    #listeners = new Map();
    #termination;
    #terminationRequested = false;

    constructor(moduleUrl) {
      this.#worker = new NodeWorker(pathToFileURL(workerHostPath), {
        type: 'module',
        workerData: { moduleUrl: String(moduleUrl) },
      });
      scopedActiveWorkers.add(this);
      scopedUnterminatedWorkers.add(this);
      workerResources.created += 1;
      workerResources.active += 1;
      this.#termination = new Promise((resolveTermination) => {
        this.#worker.once('exit', () => {
          scopedActiveWorkers.delete(this);
          scopedUnterminatedWorkers.delete(this);
          workerResources.active -= 1;
          workerResources.terminated += 1;
          resolveTermination();
        });
      });
      scopedTerminationPromises.push(this.#termination);
      workerTerminationPromises.push(this.#termination);
      this.#worker.on('message', (data) => this.#emit('message', { data }));
      this.#worker.on('messageerror', (error) => this.#emit('messageerror', { data: error }));
      this.#worker.on('error', (error) => this.#emit('error', { error, message: error.message, preventDefault() {} }));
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
      scopedUnterminatedWorkers.delete(this);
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
  let callbackFailed = false;
  try {
    return await callback();
  } catch (error) {
    callbackFailed = true;
    throw error;
  } finally {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
    const leakedWorkers = callbackFailed ? 0 : scopedUnterminatedWorkers.size;
    if (callbackFailed || leakedWorkers > 0) {
      for (const worker of scopedActiveWorkers) worker.terminate();
    }
    const exited = await waitForWorkerTerminations(scopedTerminationPromises);
    if (!exited) {
      for (const worker of scopedActiveWorkers) worker.terminate();
    }
    if (!callbackFailed) {
      assert.equal(leakedWorkers, 0, `worker runtime leaked ${leakedWorkers} active worker(s)`);
      assert.equal(exited, true, 'worker runtime timed out waiting for worker termination');
    }
  }
}

async function withFailingWorker(callback) {
  class FailingWorker {
    #listeners = new Map();
    #terminated = false;

    constructor() {
      workerResources.created += 1;
      workerResources.active += 1;
    }

    addEventListener(type, listener) {
      const listeners = this.#listeners.get(type) ?? new Set();
      listeners.add(listener);
      this.#listeners.set(type, listeners);
    }

    removeEventListener(type, listener) {
      this.#listeners.get(type)?.delete(listener);
    }

    postMessage() {
      queueMicrotask(() => {
        const event = { message: 'worker startup failed', preventDefault() {} };
        for (const listener of this.#listeners.get('error') ?? []) listener(event);
      });
    }

    terminate() {
      if (this.#terminated) return;
      this.#terminated = true;
      workerResources.active -= 1;
      workerResources.terminated += 1;
    }
  }
  const original = globalThis.Worker;
  globalThis.Worker = FailingWorker;
  try {
    return await callback();
  } finally {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  }
}

function createTrackedDirect(options) {
  return resourceTracker.trackDirect(createDirectAnnotator(options));
}

async function createTrackedWorker(options) {
  return resourceTracker.trackWorker(await createWorkerAnnotator(options));
}

function createResourceTracker() {
  const resources = {
    activeDirect: 0,
    activeWorkers: 0,
    createdDirect: 0,
    createdWorkers: 0,
    terminatedDirect: 0,
    terminatedWorkers: 0,
  };
  return Object.freeze({
    async trackDirect(creating) {
      const annotator = await creating;
      resources.createdDirect += 1;
      resources.activeDirect += 1;
      let disposed = false;
      return Object.freeze({
        annotate(request) {
          return annotator.annotate(request);
        },
        dispose() {
          annotator.dispose();
          if (disposed) return;
          disposed = true;
          resources.activeDirect -= 1;
          resources.terminatedDirect += 1;
        },
      });
    },
    trackWorker(annotator) {
      resources.createdWorkers += 1;
      resources.activeWorkers += 1;
      let disposed = false;
      return Object.freeze({
        annotate(request) {
          return annotator.annotate(request);
        },
        dispose() {
          annotator.dispose();
          if (disposed) return;
          disposed = true;
          resources.activeWorkers -= 1;
          resources.terminatedWorkers += 1;
        },
      });
    },
    snapshot() {
      return Object.freeze({ ...resources });
    },
  });
}

async function exerciseInstalledProtocolFailure(runtimeName, packageRoot, referenceBytes) {
  const workerRuntime = path.join(packageRoot, 'npm/dist/worker-runtime.js');
  const originalRuntime = fs.readFileSync(workerRuntime, 'utf8');
  const mutatedRuntime = originalRuntime.replace(
    'post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record, binding });',
    'post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record: null, binding });',
  );
  assert.notEqual(mutatedRuntime, originalRuntime, 'installed Worker protocol mutation seam drift');
  const mutantPackageRoot = path.join(mutationRoot, 'protocol-package');
  fs.rmSync(mutantPackageRoot, { recursive: true, force: true });
  fs.cpSync(packageRoot, mutantPackageRoot, { recursive: true, errorOnExist: true, force: false });
  fs.writeFileSync(path.join(mutantPackageRoot, 'npm/dist/worker-runtime.js'), mutatedRuntime);
  try {
    return await withWorkerRuntime(runtimeName, async () => {
      const { createWorkerAnnotator: createMutatedWorker } = await import(
        `${pathToFileURL(path.join(mutantPackageRoot, 'npm/dist/worker.js')).href}?protocol-mutant=${Date.now()}`
      );
      const annotator = resourceTracker.trackWorker(await createMutatedWorker({
        reference: { kind: 'custom', bytes: referenceBytes },
      }));
      try {
        const triggering = annotator.annotate(query);
        const pending = annotator.annotate('ATGC');
        const triggeringError = await triggering.catch((error) => error);
        const pendingError = await pending.catch((error) => error);
        assert.equal(triggeringError?.code, 'WORKER_PROTOCOL_ERROR');
        assert.equal(triggeringError?.operation, 'worker.protocol');
        assert.strictEqual(pendingError, triggeringError);
        const futureError = await annotator.annotate('ATGC').catch((error) => error);
        assert.strictEqual(futureError, triggeringError);
        return Object.freeze({
          triggering: errorEnvelope(triggeringError),
          pendingShared: pendingError === triggeringError,
          futureShared: futureError === triggeringError,
        });
      } finally {
        annotator.dispose();
      }
    });
  } finally {
    fs.rmSync(mutantPackageRoot, { recursive: true, force: true });
  }
}

function createIntegrityMutant(rootDirectory, packageRoot) {
  const source = path.join(packageRoot, 'references/human-bcr@1.fa.gz');
  const bytes = Buffer.from(fs.readFileSync(source));
  assert.ok(bytes.length > 0, 'human Reference Pack is unexpectedly empty');
  bytes[Math.floor(bytes.length / 2)] ^= 0x01;
  const destination = path.join(rootDirectory, 'human-bcr@1-integrity-mutant.fa.gz');
  fs.writeFileSync(destination, bytes, { mode: 0o600 });
  return destination;
}

function integrityMutantLocator(packageRoot, integrityMutantPath) {
  return (asset) => pathToFileURL(
    asset === 'wasm'
      ? path.join(packageRoot, 'npm/dist/cdr3po.wasm')
      : asset === 'human-bcr@1'
        ? integrityMutantPath
        : path.join(packageRoot, `references/${asset}.fa.gz`),
  );
}

function captureSyncError(operation, expectedCode, expectedResource, expectedDetails = {}) {
  try {
    operation();
  } catch (error) {
    return requireError(error, expectedCode, expectedResource, expectedDetails);
  }
  assert.fail(`expected ${expectedCode}`);
}

async function captureAsyncError(operation, expectedCode, expectedResource, expectedDetails = {}) {
  try {
    await operation;
  } catch (error) {
    return requireError(error, expectedCode, expectedResource, expectedDetails);
  }
  assert.fail(`expected ${expectedCode}`);
}

function requireError(error, expectedCode, expectedResource, expectedDetails) {
  assert.equal(error?.code, expectedCode);
  if (expectedResource !== undefined) assert.equal(error?.details?.resource, expectedResource);
  for (const [name, value] of Object.entries(expectedDetails)) {
    assert.equal(error?.details?.[name], value);
  }
  return errorEnvelope(error);
}

function errorEnvelope(error) {
  return Object.freeze({
    schema: error?.schema,
    code: error?.code,
    operation: error?.operation,
    message: error?.message,
    details: Object.freeze({ ...error?.details }),
  });
}

function inspectInstalledPackage(packageRoot) {
  const workerRuntime = path.join(packageRoot, 'npm/dist/worker-runtime.js');
  const text = fs.readFileSync(workerRuntime, 'utf8');
  assert.ok(
    text.includes('post({ schema: WORKER_PROTOCOL_SCHEMA, type: "result", id: message.id, record, binding });'),
    'installed Worker runtime was not restored after protocol mutation',
  );
  return Object.freeze({ restored: true, workerRuntimeSha256: sha256(Buffer.from(text)) });
}

function firstFastaSequence(file, expectedSha256) {
  const bytes = fs.readFileSync(file);
  assert.equal(sha256(bytes), expectedSha256, `${path.basename(file)} SHA-256 mismatch`);
  const sequence = [];
  let header = false;
  for (const line of bytes.toString('utf8').split(/\r?\n/u)) {
    if (line.startsWith('>')) {
      if (header) break;
      header = true;
    } else if (header && line.length > 0) sequence.push(line.trim());
  }
  const value = sequence.join('');
  assert.ok(value.length > 0, `${path.basename(file)} has no sequence`);
  return value;
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
