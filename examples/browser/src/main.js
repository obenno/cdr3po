import {
  COMPATIBILITY_PROFILES,
  PACKAGE_METADATA,
  REFERENCE_PACKS,
  Cdr3poError,
} from '@obenno/cdr3po';
import { createDirectAnnotator } from '@obenno/cdr3po/direct';
import { createWorkerAnnotator } from '@obenno/cdr3po/worker';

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

window.__CDR3PO_BROWSER_REPORT__ = null;

try {
  assert(PACKAGE_METADATA.researchOnly === true, 'root metadata must state research-only use');
  assert(
    PACKAGE_METADATA.publicationStatus ===
      'PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION',
    'root metadata must retain the publication block',
  );
  assert(COMPATIBILITY_PROFILES.length === 2, 'expected two built-in Compatibility Profiles');
  assert(REFERENCE_PACKS.length === 2, 'expected two built-in Reference Packs');
  pass('root-import', 'Package root imported without initializing WASM or a worker.');

  const customReference = await fetchOk('./fixtures/trust4_port_toy.fa', 'custom fixture');
  const customBytes = await customReference.arrayBuffer();
  const direct = await createDirectAnnotator({
    reference: { kind: 'custom', bytes: customBytes },
  });
  cleanup.push(() => direct.dispose());
  const directRecord = direct.annotate(customQuery);
  assert(directRecord.provenance.qualification.reason === 'CUSTOM_REFERENCE', 'custom provenance');
  pass('direct-custom', 'Direct initialized asynchronously, annotated synchronously, and returned provenance.');
  direct.dispose();
  direct.dispose();
  errors.disposed = captureSyncError('ANNOTATOR_DISPOSED', () => direct.annotate(customQuery));

  const relocatedAssets = [];
  const relocated = await createDirectAnnotator({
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
    const directProfile = await createDirectAnnotator({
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
    const directProfileRecord = directProfile.annotate(request);
    assert(directProfileRecord.provenance.reference.packId === profileCase.pack, 'profile pack identity');
    assert(
      directProfileRecord.provenance.qualification.reason === 'PROFILE_NOT_QUALIFIED',
      'profile qualification status',
    );
    assert(
      JSON.stringify(located) === JSON.stringify(['wasm', profileCase.pack]),
      'profile relocation order',
    );
    directProfile.dispose();

    const workerProfile = await createWorkerAnnotator({
      reference: { kind: 'profile', profile: profileCase.id },
    });
    cleanup.push(() => workerProfile.dispose());
    const workerProfileRecord = await workerProfile.annotate(request);
    workerProfile.dispose();
    assert(JSON.stringify(workerProfileRecord) === JSON.stringify(directProfileRecord), 'Direct/Worker record equality');
    profiles[profileCase.id] = directProfileRecord.provenance;
    renderProfile(profileCase.id, directProfileRecord.provenance);
  }
  pass('profiles', 'Human BCR and Mouse BCR profiles loaded gzip assets and matched across Direct and Worker.');

  errors.scope = await captureProfileScopeError();

  const worker = await createWorkerAnnotator({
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
  errors.capacity = await captureAsyncError('WORKER_CAPACITY_EXCEEDED', () =>
    worker.annotate('ATGCAA'),
  );
  await Promise.all(accepted);
  assert(JSON.stringify(completionOrder) === JSON.stringify(['ATGC', 'ATGCA']), 'worker FIFO');
  const pending = worker.annotate(customQuery);
  worker.dispose();
  worker.dispose();
  errors.workerDisposedPending = await capturePromiseError('ANNOTATOR_DISPOSED', pending);
  errors.workerDisposedFuture = await captureAsyncError('ANNOTATOR_DISPOSED', () =>
    worker.annotate(customQuery),
  );
  pass('worker-lifecycle', 'Worker ran off-thread with FIFO, backpressure, pending rejection, and deterministic cleanup.');

  errors.worker = await captureWorkerStartError(customBytes);
  pass('typed-errors', 'Representative stable typed errors were rendered for every required category.');

  for (const [name, envelope] of Object.entries(errors)) renderError(name, envelope);
  const cleanupFailures = disposeAll();
  assert(cleanupFailures.length === 0, `browser cleanup failed: ${cleanupFailures.join('; ')}`);
  document.documentElement.dataset.status = 'passed';
  overallStatus.textContent = 'Passed';
  overallStatus.className = 'passed';
  window.__CDR3PO_BROWSER_REPORT__ = Object.freeze({
    status: 'passed',
    checks,
    profiles,
    errors,
    policy: PACKAGE_METADATA,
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

async function captureProfileScopeError() {
  const annotator = await createDirectAnnotator({
    reference: { kind: 'profile', profile: 'human-bcr' },
    locateAsset: relocatedAsset,
  });
  cleanup.push(() => annotator.dispose());
  try {
    return captureSyncError('PROFILE_SCOPE_MISMATCH', () =>
      annotator.annotate({
        sequence: customQuery,
        scope: { kind: 'known', organism: 'mouse', locus: 'IGH' },
      }),
    );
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
    return await captureAsyncError('WORKER_START_FAILED', () => createWorkerAnnotator({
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

function captureSyncError(code, operation) {
  try {
    operation();
  } catch (error) {
    return requireTypedError(error, code);
  }
  throw new Error(`expected ${code}`);
}

async function captureAsyncError(code, operation) {
  try {
    await operation();
  } catch (error) {
    return requireTypedError(error, code);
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
  return error.toJSON();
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
  const title = document.createElement('strong');
  title.textContent = id;
  const body = document.createElement('span');
  body.textContent = detail;
  item.append(title, body);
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
  pre.textContent = JSON.stringify(envelope, null, 2);
  article.append(heading, summary, pre);
  errorCards.append(article);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
