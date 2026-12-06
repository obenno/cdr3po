import './style.css';

const customQuery =
  'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';
const profileCases = Object.freeze([
  {
    id: 'human-bcr',
    pack: 'human-bcr@1',
    organism: 'human',
    queryFile: 'human-igh.fa',
  },
  {
    id: 'mouse-bcr',
    pack: 'mouse-bcr@1',
    organism: 'mouse',
    queryFile: 'mouse-igh.fa',
  },
]);

const checkList = document.querySelector('#check-list');
const profileCards = document.querySelector('#profile-cards');
const errorCards = document.querySelector('#error-cards');
const overallStatus = document.querySelector('#overall-status');
const checks = [];
const errors = Object.create(null);
const profiles = Object.create(null);
const cleanup = [];
const resources = createResourceTracker();
let nativeWorkers;
let Cdr3poError;
let createDirectAnnotator;
let createWorkerAnnotator;

window.__CDR3PO_BROWSER_REPORT__ = null;
window.addEventListener('pagehide', () => {
  disposeAll();
});

try {
  const rootModule = await importRootWithoutSideEffects();
  const {
    COMPATIBILITY_PROFILES,
    PACKAGE_METADATA,
    REFERENCE_PACKS,
    RUNTIME_LIMITS,
  } = rootModule;
  Cdr3poError = rootModule.Cdr3poError;
  assert(PACKAGE_METADATA.researchOnly === true, 'root metadata must state research-only use');
  assert(
    PACKAGE_METADATA.publicationStatus === 'APPROVED_FOR_PUBLIC_NPM',
    'root metadata must match approved publication status',
  );
  assert(COMPATIBILITY_PROFILES.length === 2, 'expected two built-in Compatibility Profiles');
  assert(REFERENCE_PACKS.length === 2, 'expected two built-in Reference Packs');
  pass('root-import', 'Package root imported without initializing WASM or a worker.');

  nativeWorkers = installNativeWorkerTracker();
  ({ createDirectAnnotator } = await import('@obenno/cdr3po/direct'));
  ({ createWorkerAnnotator } = await import('@obenno/cdr3po/worker'));

  const customReference = await fetchOk('./fixtures/trust4_port_toy.fa', 'custom fixture');
  const customBytes = await customReference.arrayBuffer();
  const direct = await createTrackedDirect({
    reference: { kind: 'custom', bytes: customBytes },
  });
  cleanup.push(() => direct.dispose());
  const directRecord = direct.annotate(customQuery);
  assert(directRecord.provenance.qualification.reason === 'CUSTOM_REFERENCE', 'custom provenance');
  assert(JSON.stringify(direct.annotate(customQuery)) === JSON.stringify(directRecord), 'Direct determinism');
  const prepared = direct.annotate(' acgtryswkmbdhvn-5\u0085é\n');
  assert(prepared.result.airr.sequence === 'ACGTRYSWKMBDHVNNNNN', 'query preparation result');
  errors.queryBytes = captureSyncError('RESOURCE_LIMIT_EXCEEDED', () =>
    direct.annotate('A'.repeat(RUNTIME_LIMITS.queryBytes + 1)),
    'query_bytes',
  );
  errors.queryTransportBytes = captureSyncError('RESOURCE_LIMIT_EXCEEDED', () =>
    direct.annotate('A'.repeat(RUNTIME_LIMITS.queryTransportBytes + 1)),
    'query_transport_bytes',
  );
  pass('direct-custom', 'Direct initialized asynchronously, annotated synchronously, and returned provenance.');
  direct.dispose();
  direct.dispose();
  errors.disposed = captureSyncError('ANNOTATOR_DISPOSED', () => direct.annotate(customQuery));

  const relocatedAssets = [];
  const relocated = await createTrackedDirect({
    reference: { kind: 'custom', bytes: customBytes },
    locateAsset(asset) {
      relocatedAssets.push(asset);
      return relocatedAsset(asset);
    },
  });
  cleanup.push(() => relocated.dispose());
  assert(relocated.annotate('ATGC').schema === 'cdr3po.annotation/2', 'relocated Direct record');
  relocated.dispose();
  assert(JSON.stringify(relocatedAssets) === JSON.stringify(['wasm']), 'custom relocation sequence');
  pass('direct-relocation', 'locateAsset relocated the WASM asset through a copied static path.');

  errors.asset = await captureAsyncError('ASSET_LOAD_FAILED', () =>
    createDirectAnnotator({
      reference: { kind: 'custom', bytes: customBytes },
      locateAsset() {
        throw new Error('browser example injected asset-location failure');
      },
    }),
  );
  errors.integrity = await captureAsyncError('REFERENCE_INTEGRITY_MISMATCH', () =>
    createDirectAnnotator({
      reference: { kind: 'profile', profile: 'human-bcr' },
      locateAsset(asset) {
        return asset === 'wasm'
          ? relocatedAsset(asset)
          : new URL('./failures/human-bcr@1-integrity-mutant.fa.gz', location.href);
      },
    }),
  );

  for (const profileCase of profileCases) {
    const queryResponse = await fetchOk(`./queries/${profileCase.queryFile}`, profileCase.queryFile);
    const query = firstFastaSequence(await queryResponse.text());
    const located = [];
    const defaultDirect = await createTrackedDirect({
      reference: { kind: 'profile', profile: profileCase.id },
    });
    cleanup.push(() => defaultDirect.dispose());
    const directProfile = await createTrackedDirect({
      reference: { kind: 'profile', profile: profileCase.id },
      locateAsset(asset) {
        located.push(asset);
        return relocatedAsset(asset);
      },
    });
    cleanup.push(() => directProfile.dispose());
    const request = {
      sequence: query,
      scope: { kind: 'known', organism: profileCase.organism, locus: 'IGH' },
    };
    const defaultRecord = defaultDirect.annotate(request);
    const directProfileRecord = directProfile.annotate(request);
    assert(JSON.stringify(directProfileRecord) === JSON.stringify(defaultRecord), 'default/relocated Direct equality');
    assert(directProfileRecord.provenance.reference.packId === profileCase.pack, 'profile pack identity');
    assert(
      directProfileRecord.provenance.qualification.status === 'qualified' &&
        directProfileRecord.provenance.qualification.evidenceId ===
          'cdr3po-1.0.0-bcr-qualification-2026-12-06' &&
        directProfileRecord.provenance.qualification.reason === null,
      'profile qualification status',
    );
    assert(
      JSON.stringify(located) === JSON.stringify(['wasm', profileCase.pack]),
      'profile relocation order',
    );
    directProfile.dispose();

    const workerProfile = await createTrackedWorker({
      reference: { kind: 'profile', profile: profileCase.id },
    });
    cleanup.push(() => workerProfile.dispose());
    const workerProfileRecord = await workerProfile.annotate(request);
    workerProfile.dispose();
    assert(JSON.stringify(workerProfileRecord) === JSON.stringify(directProfileRecord), 'Direct/Worker record equality');
    const workerLocated = [];
    const relocatedWorker = await createTrackedWorker({
      reference: { kind: 'profile', profile: profileCase.id },
      locateAsset(asset) {
        workerLocated.push(asset);
        return relocatedAsset(asset);
      },
    });
    cleanup.push(() => relocatedWorker.dispose());
    assert(
      JSON.stringify(await relocatedWorker.annotate(request)) === JSON.stringify(defaultRecord),
      'relocated Worker record equality',
    );
    assert(
      JSON.stringify(workerLocated) === JSON.stringify(['wasm', profileCase.pack]),
      'Worker relocation order',
    );
    relocatedWorker.dispose();
    defaultDirect.dispose();
    profiles[profileCase.id] = directProfileRecord.provenance;
    renderProfile(profileCase.id, directProfileRecord.provenance);
  }
  pass('profiles', 'Human BCR and Mouse BCR profiles loaded gzip assets and matched across Direct and Worker.');

  const scopeErrors = await captureProfileScopeErrors();
  errors.scopeOrganism = scopeErrors.organism;
  errors.scopeLocus = scopeErrors.locus;

  const worker = await createTrackedWorker({
    reference: { kind: 'custom', bytes: customBytes },
    locateAsset: relocatedAsset,
    maxPending: 2,
  });
  cleanup.push(() => worker.dispose());
  const completionOrder = [];
  const accepted = [
    worker.annotate('ATGC').then((record) => {
      completionOrder.push(record.result.airr.sequence);
      return record;
    }),
    worker.annotate('ATGCA').then((record) => {
      completionOrder.push(record.result.airr.sequence);
      return record;
    }),
  ];
  for (const queued of accepted) queued.catch(() => {});
  errors.capacity = await captureAsyncError('WORKER_CAPACITY_EXCEEDED', () =>
    worker.annotate('ATGCAA'),
  );
  await Promise.all(accepted);
  assert(JSON.stringify(completionOrder) === JSON.stringify(['ATGC', 'ATGCA']), 'worker FIFO');
  errors.workerQueryBytes = await captureAsyncError('RESOURCE_LIMIT_EXCEEDED', () =>
    worker.annotate('A'.repeat(RUNTIME_LIMITS.queryBytes + 1)),
    'query_bytes',
  );
  errors.workerQueryTransportBytes = await captureAsyncError('RESOURCE_LIMIT_EXCEEDED', () =>
    worker.annotate('A'.repeat(RUNTIME_LIMITS.queryTransportBytes + 1)),
    'query_transport_bytes',
  );
  assert(errors.capacity.code !== errors.workerQueryBytes.code, 'capacity and runtime limits must differ');
  const pending = worker.annotate(customQuery);
  pending.catch(() => {});
  worker.dispose();
  worker.dispose();
  errors.workerDisposedPending = await capturePromiseError('ANNOTATOR_DISPOSED', pending);
  errors.workerDisposedFuture = await captureAsyncError('ANNOTATOR_DISPOSED', () =>
    worker.annotate(customQuery),
  );
  pass('worker-lifecycle', 'Worker ran off-thread with FIFO, backpressure, pending rejection, and deterministic cleanup.');

  errors.worker = await captureWorkerStartError(customBytes);
  errors.workerReference = await captureAsyncError('REFERENCE_INTEGRITY_MISMATCH', () =>
    createWorkerAnnotator({
      reference: { kind: 'profile', profile: 'human-bcr' },
      locateAsset(asset) {
        return asset === 'wasm'
          ? relocatedAsset(asset)
          : new URL('./failures/human-bcr@1-integrity-mutant.fa.gz', location.href);
      },
    }),
  );
  const workerProtocol = await captureWorkerProtocolError(customBytes);
  errors.workerProtocol = workerProtocol.triggering;
  pass('typed-errors', 'Representative stable typed errors were rendered for every required category.');

  for (const [name, envelope] of Object.entries(errors)) renderError(name, envelope);
  const cleanupFailures = disposeAll();
  assert(cleanupFailures.length === 0, `browser cleanup failed: ${cleanupFailures.join('; ')}`);
  const cleanupMeasurements = resources.snapshot();
  const workerMeasurements = nativeWorkers.snapshot();
  assert(cleanupMeasurements.activeDirect === 0, 'browser left an active Direct annotator');
  assert(cleanupMeasurements.activeWorkers === 0, 'browser left an active Worker annotator');
  assert(cleanupMeasurements.pendingWorkerRequests === 0, 'browser left a pending Worker request');
  assert(workerMeasurements.active === 0, 'browser left an active native Worker');
  document.documentElement.dataset.status = 'passed';
  overallStatus.textContent = 'Passed';
  overallStatus.className = 'passed';
  window.__CDR3PO_BROWSER_REPORT__ = Object.freeze({
    status: 'passed',
    checks,
    profiles,
    errors,
    policy: PACKAGE_METADATA,
    workerProtocol,
    cleanup: {
      complete: true,
      unsettled:
        cleanupMeasurements.activeDirect +
        cleanupMeasurements.activeWorkers +
        cleanupMeasurements.pendingWorkerRequests +
        workerMeasurements.active,
      resources: cleanupMeasurements,
      nativeWorkers: workerMeasurements,
    },
  });
  console.info('cdr3po browser validation passed');
} catch (error) {
  document.documentElement.dataset.status = 'failed';
  overallStatus.textContent = 'Failed';
  overallStatus.className = 'failed';
  const message = String(error?.stack ?? error);
  fail('fatal', message);
  window.__CDR3PO_BROWSER_REPORT__ = Object.freeze({ status: 'failed', checks, fatal: message });
  console.info('cdr3po browser validation failed', String(error));
} finally {
  disposeAll();
  nativeWorkers?.restore();
}

async function importRootWithoutSideEffects() {
  const originalFetch = globalThis.fetch;
  const originalInstantiate = WebAssembly.instantiate;
  const originalInstantiateStreaming = WebAssembly.instantiateStreaming;
  const originalWorker = globalThis.Worker;
  let fetchCalls = 0;
  let wasmInstantiateCalls = 0;
  let workerCalls = 0;
  globalThis.fetch = (...args) => {
    fetchCalls += 1;
    return originalFetch(...args);
  };
  WebAssembly.instantiate = (...args) => {
    wasmInstantiateCalls += 1;
    return originalInstantiate(...args);
  };
  if (typeof originalInstantiateStreaming === 'function') {
    WebAssembly.instantiateStreaming = (...args) => {
      wasmInstantiateCalls += 1;
      return originalInstantiateStreaming(...args);
    };
  }
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    writable: true,
    value: class {
      constructor(...args) {
        workerCalls += 1;
        return new originalWorker(...args);
      }
    },
  });
  try {
    const rootModule = await import('@obenno/cdr3po');
    assert(fetchCalls === 0, `root import unexpectedly invoked fetch (${fetchCalls})`);
    assert(
      wasmInstantiateCalls === 0,
      `root import unexpectedly invoked WebAssembly.instantiate (${wasmInstantiateCalls})`,
    );
    assert(workerCalls === 0, `root import unexpectedly created a Worker (${workerCalls})`);
    return rootModule;
  } finally {
    globalThis.fetch = originalFetch;
    WebAssembly.instantiate = originalInstantiate;
    if (typeof originalInstantiateStreaming === 'function') {
      WebAssembly.instantiateStreaming = originalInstantiateStreaming;
    }
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: originalWorker,
    });
  }
}

function relocatedAsset(asset) {
  const path = asset === 'wasm' ? 'cdr3po.wasm' : `references/${asset}.fa.gz`;
  return new URL(`./assets/cdr3po/${path}`, location.href);
}

function disposeAll() {
  const failures = [];
  for (const dispose of cleanup.splice(0).reverse()) {
    try {
      dispose();
    } catch (error) {
      failures.push(String(error?.stack ?? error));
    }
  }
  return failures;
}

async function captureProfileScopeErrors() {
  const annotator = await createTrackedDirect({
    reference: { kind: 'profile', profile: 'human-bcr' },
    locateAsset: relocatedAsset,
  });
  cleanup.push(() => annotator.dispose());
  try {
    const organism = captureSyncError('PROFILE_SCOPE_MISMATCH', () =>
      annotator.annotate({
        sequence: customQuery,
        scope: { kind: 'known', organism: 'mouse', locus: 'IGH' },
      }),
    );
    assert(organism.details.profile === 'human-bcr', 'scope organism profile detail');
    assert(organism.details.expectedOrganism === 'human', 'scope expected organism detail');
    assert(organism.details.actualOrganism === 'mouse', 'scope actual organism detail');
    assert(organism.details.locus === 'IGH', 'scope organism locus detail');
    const locus = captureSyncError('PROFILE_SCOPE_MISMATCH', () =>
      annotator.annotate({
        sequence: customQuery,
        scope: { kind: 'known', organism: 'human', locus: 'TRA' },
      }),
    );
    return Object.freeze({ organism, locus });
  } finally {
    annotator.dispose();
  }
}

async function captureWorkerStartError(referenceBytes) {
  const OriginalWorker = globalThis.Worker;
  try {
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: class {
        constructor() {
          throw new Error('browser example injected startup failure');
        }
      },
    });
    return await captureAsyncError('WORKER_START_FAILED', () => createTrackedWorker({
      reference: { kind: 'custom', bytes: referenceBytes },
      locateAsset: relocatedAsset,
    }));
  } finally {
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: OriginalWorker,
    });
  }
}

async function captureWorkerProtocolError(referenceBytes) {
  const OriginalWorker = globalThis.Worker;
  const mutantRuntime = new URL(
    './failures/protocol/npm/dist/worker-runtime.js',
    location.href,
  );
  try {
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: class {
        constructor(_moduleUrl, options) {
          return new OriginalWorker(mutantRuntime, options);
        }
      },
    });
    const annotator = await createTrackedWorker({
      reference: { kind: 'custom', bytes: referenceBytes },
      locateAsset: relocatedAsset,
    });
    cleanup.push(() => annotator.dispose());
    try {
      const triggering = annotator.annotate(customQuery);
      const pending = annotator.annotate('ATGC');
      pending.catch(() => {});
      const triggeringError = await rejectedError(triggering, 'WORKER_PROTOCOL_ERROR');
      const pendingError = await rejectedError(pending, 'WORKER_PROTOCOL_ERROR');
      assert(pendingError === triggeringError, 'pending Worker protocol rejection must share the terminal error');
      const futureError = await rejectedError(
        annotator.annotate('ATGC'),
        'WORKER_PROTOCOL_ERROR',
      );
      assert(futureError === triggeringError, 'future Worker protocol rejection must share the terminal error');
      return Object.freeze({
        triggering: triggeringError.toJSON(),
        pendingShared: true,
        futureShared: true,
      });
    } finally {
      annotator.dispose();
    }
  } finally {
    Object.defineProperty(globalThis, 'Worker', {
      configurable: true,
      writable: true,
      value: OriginalWorker,
    });
  }
}

function captureSyncError(code, operation, resource) {
  try {
    operation();
  } catch (error) {
    return requireTypedError(error, code, resource);
  }
  throw new Error(`expected ${code}`);
}

async function captureAsyncError(code, operation, resource) {
  let resolved;
  try {
    resolved = await operation();
  } catch (error) {
    return requireTypedError(error, code, resource);
  }
  if (resolved !== null && typeof resolved === 'object' && typeof resolved.dispose === 'function') {
    try {
      resolved.dispose();
    } catch {}
  }
  throw new Error(`expected ${code}`);
}

async function capturePromiseError(code, promise) {
  try {
    await promise;
  } catch (error) {
    return requireTypedError(error, code);
  }
  throw new Error(`expected ${code}`);
}

function requireTypedError(error, code) {
  assert(error instanceof Cdr3poError, `${code} must be a Cdr3poError`);
  assert(error.code === code, `expected ${code}, got ${error.code}`);
  if (arguments.length >= 3 && arguments[2] !== undefined) {
    assert(error.details.resource === arguments[2], `expected ${arguments[2]}, got ${error.details.resource}`);
  }
  return error.toJSON();
}

async function rejectedError(promise, code) {
  try {
    await promise;
  } catch (error) {
    assert(error instanceof Cdr3poError, `${code} must be a Cdr3poError`);
    assert(error.code === code, `expected ${code}, got ${error.code}`);
    return error;
  }
  throw new Error(`expected ${code}`);
}

async function createTrackedDirect(options) {
  return resources.trackDirect(await createDirectAnnotator(options));
}

async function createTrackedWorker(options) {
  return resources.trackWorker(await createWorkerAnnotator(options));
}

function createResourceTracker() {
  const state = {
    activeDirect: 0,
    activeWorkers: 0,
    createdDirect: 0,
    createdWorkers: 0,
    disposedDirect: 0,
    disposedWorkers: 0,
    pendingWorkerRequests: 0,
  };
  return Object.freeze({
    trackDirect(annotator) {
      state.activeDirect += 1;
      state.createdDirect += 1;
      let disposed = false;
      return Object.freeze({
        annotate(request) {
          return annotator.annotate(request);
        },
        dispose() {
          annotator.dispose();
          if (disposed) return;
          disposed = true;
          state.activeDirect -= 1;
          state.disposedDirect += 1;
        },
      });
    },
    trackWorker(annotator) {
      state.activeWorkers += 1;
      state.createdWorkers += 1;
      let disposed = false;
      return Object.freeze({
        annotate(request) {
          state.pendingWorkerRequests += 1;
          return annotator.annotate(request).finally(() => {
            state.pendingWorkerRequests -= 1;
          });
        },
        dispose() {
          annotator.dispose();
          if (disposed) return;
          disposed = true;
          state.activeWorkers -= 1;
          state.disposedWorkers += 1;
        },
      });
    },
    snapshot() {
      return Object.freeze({ ...state });
    },
  });
}

function installNativeWorkerTracker() {
  const OriginalWorker = globalThis.Worker;
  const state = { active: 0, created: 0, terminated: 0 };
  class TrackedWorker {
    constructor(...args) {
      const worker = new OriginalWorker(...args);
      const terminate = worker.terminate.bind(worker);
      let terminated = false;
      state.active += 1;
      state.created += 1;
      Object.defineProperty(worker, 'terminate', {
        configurable: true,
        value() {
          if (!terminated) {
            terminated = true;
            state.active -= 1;
            state.terminated += 1;
          }
          return terminate();
        },
      });
      return worker;
    }
  }
  Object.defineProperty(globalThis, 'Worker', {
    configurable: true,
    writable: true,
    value: TrackedWorker,
  });
  return Object.freeze({
    snapshot() {
      return Object.freeze({ ...state });
    },
    restore() {
      Object.defineProperty(globalThis, 'Worker', {
        configurable: true,
        writable: true,
        value: OriginalWorker,
      });
    },
  });
}

async function fetchOk(path, label) {
  const response = await fetch(new URL(path, location.href));
  assert(response.ok, `${label} fetch failed with ${response.status}`);
  return response;
}

function firstFastaSequence(text) {
  const sequence = [];
  let started = false;
  for (const line of text.split(/\r?\n/u)) {
    if (line.startsWith('>')) {
      if (started) break;
      started = true;
    } else if (started && line.trim().length > 0) {
      sequence.push(line.trim());
    }
  }
  assert(sequence.length > 0, 'query FASTA has no sequence');
  return sequence.join('');
}

function pass(id, detail) {
  checks.push(Object.freeze({ id, status: 'passed', detail }));
  renderCheck('passed', id, detail);
}

function fail(id, detail) {
  checks.push(Object.freeze({ id, status: 'failed', detail }));
  renderCheck('failed', id, detail);
}

function renderCheck(status, id, detail) {
  const item = document.createElement('li');
  item.className = `check ${status}`;
  const badge = document.createElement('span');
  badge.className = 'check-status';
  badge.textContent = status === 'passed' ? 'PASS' : 'FAIL';
  const title = document.createElement('strong');
  title.textContent = id;
  const body = document.createElement('span');
  body.textContent = detail;
  item.append(badge, title, body);
  checkList.append(item);
}

function renderProfile(id, provenance) {
  const article = document.createElement('article');
  article.className = 'card';
  const heading = document.createElement('h3');
  heading.textContent = id;
  const summary = document.createElement('p');
  summary.textContent = `${provenance.reference.packId} · ${provenance.qualification.status} · ${provenance.qualification.reason}`;
  const pre = document.createElement('pre');
  pre.tabIndex = 0;
  pre.setAttribute('role', 'region');
  pre.setAttribute('aria-label', `${id} provenance JSON`);
  pre.textContent = JSON.stringify(provenance, null, 2);
  article.append(heading, summary, pre);
  profileCards.append(article);
}

function renderError(name, envelope) {
  const article = document.createElement('article');
  article.className = 'card error-card';
  const heading = document.createElement('h3');
  heading.textContent = `${name}: ${envelope.code}`;
  const summary = document.createElement('p');
  summary.textContent = `${envelope.operation} · ${envelope.message}`;
  const pre = document.createElement('pre');
  pre.tabIndex = 0;
  pre.setAttribute('role', 'region');
  pre.setAttribute('aria-label', `${name} ${envelope.code} error envelope JSON`);
  pre.textContent = JSON.stringify(envelope, null, 2);
  article.append(heading, summary, pre);
  errorCards.append(article);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
