import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Worker as NodeWorker } from 'node:worker_threads';
import { resolve } from 'node:path';
import test from 'node:test';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { strictFastaCases } from './support/strict_fasta_cases.mjs';
import {
  expectedRuntimeLimitError,
  materializeRuntimeLimitCase,
  runtimeLimitCase,
  runtimeLimitFixture,
} from './support/runtime_limit_cases.mjs';
import {
  emptyAfterQueryPreparation,
  expandedQueryPreparationSuccessCases,
  queryLimitCases,
} from './support/query_preparation_cases.mjs';
import {
  annotationEnvelopeFor,
  annotationRecordMutants,
  coordinatedCustomReferenceForgery,
  coordinatedProfileForgery,
  coordinatedQualificationForgery,
  coordinatedRuntimeForgery,
  requestForAnnotationMutant,
  runtimeValidationFor,
} from './support/annotation_record_mutants.mjs';

const root = resolve(import.meta.dirname, '..');
const rootEntry = pathToFileURL(resolve(root, 'npm/dist/index.js')).href;
const directEntry = pathToFileURL(resolve(root, 'npm/dist/direct.js')).href;
const workerEntry = pathToFileURL(resolve(root, 'npm/dist/worker.js')).href;
const wasmUrl = pathToFileURL(resolve(root, 'npm/dist/cdr3po.wasm'));
const fixtureUrl = pathToFileURL(resolve(root, 'tests/fixtures/trust4_port_toy.fa'));
const fixture = await readFile(fixtureUrl);
const harnessUrl = pathToFileURL(resolve(root, 'tests/worker-thread-browser-harness.mjs'));
const query =
  'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';
const runtimeLimits = await runtimeLimitFixture(root);

function hostileWorkerObjectMutants() {
  return [
    {
      name: 'a record with a non-enumerable extra field',
      details: { path: 'record', category: 'fields' },
      mutate({ record }) {
        Object.defineProperty(record, 'extra', { value: true });
      },
    },
    {
      name: 'a record with a symbol extra field',
      details: { path: 'record', category: 'fields' },
      mutate({ record }) {
        record[Symbol('extra')] = true;
      },
    },
    {
      name: 'a record with an accessor field',
      details: { path: 'record', category: 'fields' },
      mutate({ record }) {
        const provenance = record.provenance;
        Object.defineProperty(record, 'provenance', {
          enumerable: true,
          get: () => provenance,
        });
      },
    },
    {
      name: 'warnings with a non-enumerable extra field',
      details: { path: 'result.warnings', category: 'fields' },
      mutate({ record }) {
        Object.defineProperty(record.result.warnings, 'extra', { value: true });
      },
    },
    {
      name: 'warnings with a symbol extra field',
      details: { path: 'result.warnings', category: 'fields' },
      mutate({ record }) {
        record.result.warnings[Symbol('extra')] = true;
      },
    },
  ];
}

function caughtError(callback) {
  try {
    callback();
  } catch (error) {
    return error;
  }
  assert.fail('expected callback to throw');
}

test('worker export import is inert until creation', async () => {
  const original = globalThis.Worker;
  let constructions = 0;
  globalThis.Worker = class {
    constructor() {
      constructions += 1;
    }
  };
  try {
    const rootModule = await import(rootEntry);
    const module = await import(`${workerEntry}?worker-import-inert=${Date.now()}`);
    assert.equal(typeof module.createWorkerAnnotator, 'function');
    assert.strictEqual(module.Cdr3poError, rootModule.Cdr3poError);
    assert.strictEqual(module.isCdr3poError, rootModule.isCdr3poError);
    const sample = new module.Cdr3poError({
      code: 'QUERY_REQUIRED',
      operation: 'annotation.annotate',
      message: 'fixture',
      details: {},
    });
    assert.equal(module.isCdr3poError(sample), true);
    assert.equal(rootModule.isCdr3poError(sample), true);
    assert.equal(constructions, 0);
  } finally {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  }
});

test('Worker retains exactly one annotation runtime inside the worker', async () => {
  const workerCounterBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const workerCounter = new Int32Array(workerCounterBuffer);
  let hostRuntimeCreations = 0;

  class RuntimeCountingWorker extends NodeBrowserWorker {
    constructor(moduleUrl) {
      super(moduleUrl, { runtimeCreateCounter: workerCounterBuffer });
    }
  }

  await withBrowserWorker(RuntimeCountingWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const originalInstantiate = WebAssembly.instantiate;
    const fakeRuntime = fakeRuntimeExportsForWorker({});
    for (const name of ['cdr3po_runtime_create_custom', 'cdr3po_runtime_create_verified']) {
      const originalCreate = fakeRuntime.exports[name];
      fakeRuntime.exports[name] = (...args) => {
        hostRuntimeCreations += 1;
        return originalCreate(...args);
      };
    }
    WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
    try {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        assert.equal((await annotator.annotate('ATGC')).schema, 'cdr3po.annotation/2');
      } finally {
        annotator.dispose();
      }
    } finally {
      WebAssembly.instantiate = originalInstantiate;
    }
  });

  assert.equal(hostRuntimeCreations, 0, 'the caller-thread validator must not retain a runtime');
  assert.equal(Atomics.load(workerCounter, 0), 1, 'the worker must retain exactly one Direct runtime');
});

test('Direct, Worker host and Worker runtime each reject cached profile-only WASM before readiness', async () => {
  const { createDirectAnnotator } = await import(directEntry);
  const { createWorkerAnnotator } = await import(workerEntry);
  const workspace = await mkdtemp(resolve(tmpdir(), 'cdr3po-stale-wasm-'));
  try {
    // Model a stale cache without retaining a release artifact. Change only the private
    // schema in a temporary copy of the compiled module, keeping the package version.
    const staleUrl = pathToFileURL(resolve(workspace, 'stale.wasm'));
    const wasm = await readFile(wasmUrl);
    const prefix = 'cdr3po.runtime-validation/';
    const offset = wasm.indexOf(prefix);
    assert.notEqual(offset, -1);
    wasm.write('1', offset + prefix.length);
    await writeFile(staleUrl, wasm);
    const options = { reference: { kind: 'custom', bytes: fixture }, locateAsset: () => staleUrl };
    const rejection = { code: 'INITIALIZATION_FAILED', operation: 'runtime.initialize' };
    await assert.rejects(createDirectAnnotator(options), rejection);

    let workerStarts = 0;
    class StaleCacheWorker extends NodeBrowserWorker {
      postMessage(message, transfer) {
        workerStarts += 1;
        super.postMessage({ ...message, assets: [{ asset: 'wasm', href: staleUrl.href }] }, transfer);
      }
    }
    await withBrowserWorker(StaleCacheWorker, async () => {
      await assert.rejects(createWorkerAnnotator(options), rejection);
      assert.equal(workerStarts, 0, 'the host must reject before starting the Worker');
      await assert.rejects(createWorkerAnnotator({ ...options, locateAsset: () => wasmUrl }), rejection);
      assert.equal(workerStarts, 1, 'current host, stale WASM in the Worker');
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('worker annotator asynchronously preserves Direct records and disposes synchronously', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    const direct = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const worker = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });

    try {
      assert.deepEqual(await worker.annotate(query), direct.annotate(query));
      assert.deepEqual(await worker.annotate({ sequence: query }), direct.annotate({ sequence: query }));
    } finally {
      worker.dispose();
      worker.dispose();
      direct.dispose();
    }

    await assert.rejects(worker.annotate(query), (error) => error?.code === 'ANNOTATOR_DISPOSED');
  });
});

test('worker and Direct preserve the same IUPAC query policy record', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    const direct = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const worker = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const rawQuery = ' acgtryswkmbdhvn-5\u0085é\n';

    try {
      const directRecord = direct.annotate(rawQuery);
      const workerRecord = await worker.annotate(rawQuery);
      assert.deepEqual(workerRecord, directRecord);
      assert.equal(workerRecord.result.airr.sequence, 'ACGTRYSWKMBDHVNNNNN');
      assert.equal(workerRecord.provenance.queryPreparationPolicy, 'iupac-query-preparation/1');
    } finally {
      worker.dispose();
      direct.dispose();
    }
  });
});

test('worker and Direct apply the shared query preparation matrix repeatedly', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    const direct = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const worker = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });

    try {
      for (const caseData of expandedQueryPreparationSuccessCases) {
        for (let run = 0; run < 2; run += 1) {
          const directRecord = direct.annotate(caseData.raw);
          const workerRecord = await worker.annotate(caseData.raw);
          assert.deepEqual(workerRecord, directRecord, caseData.id);
          assert.equal(workerRecord.result.airr.sequence, caseData.prepared, caseData.id);
        }
      }
      assert.throws(
        () => direct.annotate(emptyAfterQueryPreparation),
        (error) => error?.code === 'QUERY_REQUIRED',
      );
      await assert.rejects(
        worker.annotate(emptyAfterQueryPreparation),
        (error) => error?.code === 'QUERY_REQUIRED',
      );
    } finally {
      worker.dispose();
      direct.dispose();
    }
  });
});

test('Worker shared matrix exactly matches Direct complete records and typed errors', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    const direct = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const worker = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });

    try {
      for (const caseData of expandedQueryPreparationSuccessCases) {
        const expected = direct.annotate(caseData.prepared);
        for (let run = 0; run < 2; run += 1) {
          assert.deepEqual(
            await worker.annotate(caseData.raw),
            expected,
            `${caseData.id} run ${run}`,
          );
        }
      }

      const directError = caughtError(() => direct.annotate(''));
      for (let run = 0; run < 2; run += 1) {
        const workerError = await worker.annotate(emptyAfterQueryPreparation).catch((error) => error);
        assert.deepEqual(workerError.toJSON(), directError.toJSON(), `formatting-only run ${run}`);
      }
    } finally {
      worker.dispose();
      direct.dispose();
    }
  });
});

test('real Worker applies every shared query limit case by ID and matches Direct', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    const direct = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const worker = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });

    try {
      for (const caseData of queryLimitCases(runtimeLimits.limits)) {
        if (caseData.expected.kind === 'success') {
          assert.deepEqual(
            await worker.annotate(caseData.raw),
            direct.annotate(caseData.raw),
            caseData.id,
          );
        } else {
          const directError = caughtError(() => direct.annotate(caseData.raw));
          const workerError = await worker.annotate(caseData.raw).catch((error) => error);
          const expected = expectedRuntimeLimitError({
            operation: 'annotation.annotate',
            ...caseData.expected,
          });
          assert.deepEqual(directError.toJSON(), expected, caseData.id);
          assert.deepEqual(workerError.toJSON(), expected, caseData.id);
        }
      }
    } finally {
      worker.dispose();
      direct.dispose();
    }
  });
});

test('worker annotator processes FIFO and bounds accepted-unsettled work', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const custom = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
      maxPending: 3,
    });
    try {
      const settled = [];
      const accepted = ['ATGC', 'ATGCA', 'ATGCAA'].map((sequence, index) =>
        custom.annotate(sequence).then((record) => {
          settled.push(index);
          return record;
        }),
      );
      await assert.rejects(
        custom.annotate('ATGCAAA'),
        (error) =>
          error?.code === 'WORKER_CAPACITY_EXCEEDED' &&
          error?.operation === 'worker.lifecycle' &&
          assert.deepEqual(error.details, { pending: 3, capacity: 3 }) === undefined,
      );
      const records = await Promise.all(accepted);
      assert.deepEqual(settled, [0, 1, 2]);
      assert.deepEqual(
        records.map((record) => record.result.airr.sequence),
        ['ATGC', 'ATGCA', 'ATGCAA'],
      );
    } finally {
      custom.dispose();
    }

    const defaults = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const accepted = Array.from({ length: 64 }, () => defaults.annotate('ATGC'));
      await assert.rejects(
        defaults.annotate('ATGC'),
        (error) =>
          error?.code === 'WORKER_CAPACITY_EXCEEDED' &&
          assert.deepEqual(error.details, { pending: 64, capacity: 64 }) === undefined,
      );
      assert.equal((await Promise.all(accepted)).length, 64);
    } finally {
      defaults.dispose();
    }
  });
});

test('worker overload rejection is handled before annotate returns', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
        maxPending: 1,
      });
      const accepted = annotator.annotate('ATGC');
      const overloaded = annotator.annotate('ATGCA');
      assert.equal(await promiseState(overloaded), 'rejected');
      annotator.dispose();
      await assert.rejects(accepted, (error) => error?.code === 'ANNOTATOR_DISPOSED');
      await assert.rejects(overloaded, (error) => error?.code === 'WORKER_CAPACITY_EXCEEDED');
    },
  );
});

test('Worker raw query transport limits remain independent from pending capacity', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
        maxPending: 1,
      });
      const accepted = annotator.annotate('ATGC');
      const scenario = runtimeLimitCase(runtimeLimits, 'query-transport-bytes-over-limit');
      const oversized = 'A'.repeat(scenario.actual);
      await assert.rejects(
        annotator.annotate(oversized),
        (error) =>
          assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
      );
      annotator.dispose();
      await assert.rejects(accepted, (error) => error?.code === 'ANNOTATOR_DISPOSED');
    },
  );
});

test('worker maxPending is a positive bounded safe integer', async () => {
  const { isCdr3poErrorEnvelope } = await import(
    pathToFileURL(resolve(root, 'npm/dist/errors.js')).href
  );
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const cases = [
      [null, null],
      [0, 0],
      [-1, -1],
      [1.5, 1.5],
      [Number.NaN, 'NaN'],
      [Number.POSITIVE_INFINITY, 'Infinity'],
      [Number.NEGATIVE_INFINITY, '-Infinity'],
      [65_537, 65_537],
      [1n, 'bigint'],
      [Symbol('x'), 'symbol'],
      [{ a: 1 }, 'object'],
      [() => {}, 'function'],
    ];
    for (const [value, expected] of cases) {
      const error = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
          maxPending: value,
        }),
      );
      assert.equal(error?.code, 'INITIALIZATION_FAILED');
      assert.equal(error?.operation, 'worker.start');
      assert.deepEqual(error?.details, { field: 'maxPending', value: expected });
      assert.equal(isCdr3poErrorEnvelope(error.toJSON()), true);
      assert.doesNotThrow(() => JSON.stringify(error));
      assert.doesNotThrow(() => structuredClone(error.toJSON()));
    }
  });
});

test('worker validates malformed references with stable typed errors', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const detached = new ArrayBuffer(4);
    structuredClone(detached, { transfer: [detached] });
    const cases = [
      {
        options: { reference: {} },
        expected: (error) =>
          error?.code === 'INITIALIZATION_FAILED' && error?.operation === 'runtime.initialize',
      },
      {
        options: { reference: { kind: 'custom' } },
        expected: (error) =>
          error?.code === 'INITIALIZATION_FAILED' && error?.details?.field === 'reference.bytes',
      },
      {
        options: { reference: { kind: 'custom', bytes: fixture, encoding: 'zip' } },
        expected: (error) =>
          error?.code === 'REFERENCE_FORMAT_INVALID' && error?.details?.value === 'zip',
      },
      {
        options: { reference: { kind: 'profile', profile: 'rat-bcr' } },
        expected: (error) =>
          error?.code === 'PROFILE_UNSUPPORTED' && error?.details?.value === 'rat-bcr',
      },
      {
        options: { reference: { kind: 'custom', bytes: detached } },
        expected: (error) =>
          error?.code === 'INITIALIZATION_FAILED' && error?.details?.field === 'reference.bytes',
      },
    ];
    for (const scenario of cases) {
      await assert.rejects(createWorkerAnnotator(scenario.options), scenario.expected);
    }
  });
});

test('Worker loads every shared malformed FASTA case through its public initialization seam', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    for (const scenario of await strictFastaCases(root)) {
      const error = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: scenario.bytes },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.deepEqual(error.toJSON(), scenario.expected, scenario.id);
    }
  });
});

test('worker reference-option failures exactly match Direct before asset resolution', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    const detached = new ArrayBuffer(4);
    structuredClone(detached, { transfer: [detached] });
    const references = [
      {},
      { kind: 'unknown' },
      { kind: 'custom' },
      { kind: 'custom', bytes: detached },
      { kind: 'custom', bytes: fixture, encoding: 'zip' },
      { kind: 'profile', profile: 'rat-bcr' },
    ];

    for (const reference of references) {
      let directAssetCalls = 0;
      let workerAssetCalls = 0;
      const directError = await rejectionOf(
        createDirectAnnotator({
          reference,
          locateAsset: () => {
            directAssetCalls += 1;
            return wasmUrl;
          },
        }),
      );
      const workerError = await rejectionOf(
        createWorkerAnnotator({
          reference,
          locateAsset: () => {
            workerAssetCalls += 1;
            return wasmUrl;
          },
        }),
      );

      assert.deepEqual(workerError.toJSON(), directError.toJSON());
      assert.equal(directAssetCalls, 0);
      assert.equal(workerAssetCalls, 0);
    }
  });
});

test('Worker rejects oversized custom references before asset lookup, construction, or transfer', async () => {
  class CountingWorker {
    static constructions = 0;
    static posts = 0;

    constructor() {
      CountingWorker.constructions += 1;
    }

    postMessage() {
      CountingWorker.posts += 1;
    }

    addEventListener() {}
    removeEventListener() {}
    terminate() {}
  }

  await withBrowserWorker(CountingWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    let assetCalls = 0;
    for (const scenario of [
      {
        encoding: 'fasta',
        case: runtimeLimitCase(runtimeLimits, 'decompressed-reference-bytes-over-limit'),
      },
      {
        encoding: 'gzip',
        case: runtimeLimitCase(runtimeLimits, 'compressed-reference-bytes-over-limit'),
      },
    ]) {
      await assert.rejects(
        createWorkerAnnotator({
          reference: {
            kind: 'custom',
            bytes: materializeRuntimeLimitCase(scenario.case),
            encoding: scenario.encoding,
          },
          locateAsset: () => {
            assetCalls += 1;
            return wasmUrl;
          },
        }),
        (error) =>
          assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario.case)) === undefined,
      );
    }
    assert.equal(assetCalls, 0);
    assert.equal(CountingWorker.constructions, 0);
    assert.equal(CountingWorker.posts, 0);
  });
});

test('Worker delegates prepared query limit enforcement to the Rust runtime', async () => {
  class CountingAnnotationWorker extends ScriptedWorker {
    static annotationPosts = 0;

    onPost(message) {
      if (message.type === 'initialize') {
        this.emitMessage(initializedResponse());
      } else if (message.type === 'annotate') {
        CountingAnnotationWorker.annotationPosts += 1;
        const scenario = runtimeLimitCase(runtimeLimits, 'query-bytes-over-limit');
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'error',
          id: message.id,
          error: expectedRuntimeLimitError(scenario),
        });
      }
    }
  }

  await withBrowserWorker(CountingAnnotationWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const scenario = runtimeLimitCase(runtimeLimits, 'query-bytes-over-limit');
      const queryBytes = materializeRuntimeLimitCase(scenario);
      await assert.rejects(
        annotator.annotate(` ${new TextDecoder().decode(queryBytes)} `),
        (error) => assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
      );
      assert.equal(CountingAnnotationWorker.annotationPosts, 0);
    } finally {
      annotator.dispose();
    }
  });
});

test('Worker enforces the raw UTF-8 query transport boundary before posting it', async () => {
  class CountingTransportWorker extends ScriptedWorker {
    static annotationPosts = 0;

    onPost(message) {
      if (message.type === 'initialize') {
        this.emitMessage(initializedResponse());
      } else if (message.type === 'annotate') {
        CountingTransportWorker.annotationPosts += 1;
      }
    }
  }

  await withBrowserWorker(CountingTransportWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const scenario = runtimeLimitCase(runtimeLimits, 'query-transport-bytes-over-limit');
      const justOver = 'A'.repeat(runtimeLimits.limits.queryTransportBytes + 1);
      const hostileRequest = {
        sequence: justOver,
        get scope() {
          throw new Error('scope must not be read before raw transport validation');
        },
      };
      await assert.rejects(
        annotator.annotate(hostileRequest),
        (error) =>
          assert.deepEqual(
            error?.toJSON(),
            expectedRuntimeLimitError({ ...scenario, actual: justOver.length }),
          ) === undefined,
      );

      const over = 'A'.repeat(scenario.actual);
      const actual = new TextEncoder().encode(over).byteLength;
      assert.equal(actual, scenario.actual);
      await assert.rejects(
        annotator.annotate(over),
        (error) =>
          assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
      );
      assert.equal(CountingTransportWorker.annotationPosts, 0);
    } finally {
      annotator.dispose();
    }
  });
});

test('Worker posts a raw UTF-8 query at exactly the transport boundary', async () => {
  class ExactTransportWorker extends ScriptedWorker {
    static annotationPosts = 0;

    onPost(message) {
      if (message.type === 'initialize') {
        this.emitMessage(initializedResponse());
      } else if (message.type === 'annotate') {
        ExactTransportWorker.annotationPosts += 1;
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'error',
          id: message.id,
          error: {
            schema: 'cdr3po.error/1',
            code: 'QUERY_REQUIRED',
            operation: 'annotation.annotate',
            message: 'query sequence is required',
            details: {},
          },
        });
      }
    }
  }

  await withBrowserWorker(ExactTransportWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const exact = `${'\u3000'.repeat(10_921)} ATGC`;
      assert.equal(new TextEncoder().encode(exact).byteLength, runtimeLimits.limits.queryTransportBytes);
      await assert.rejects(annotator.annotate(exact), (error) => error?.code === 'QUERY_REQUIRED');
      assert.equal(ExactTransportWorker.annotationPosts, 1);
    } finally {
      annotator.dispose();
    }
  });
});

test('Worker counts complete UTF-8 length for unpaired surrogate input', async () => {
  class SurrogateTransportWorker extends ScriptedWorker {
    static annotationPosts = 0;

    onPost(message) {
      if (message.type === 'initialize') {
        this.emitMessage(initializedResponse());
      } else if (message.type === 'annotate') {
        SurrogateTransportWorker.annotationPosts += 1;
      }
    }
  }

  await withBrowserWorker(SurrogateTransportWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const query = '\ud800'.repeat(11_000);
      const actual = new TextEncoder().encode(query).byteLength;
      assert.equal(actual, 33_000);
      await assert.rejects(
        annotator.annotate(query),
        (error) =>
          assert.deepEqual(error?.toJSON(), {
            schema: 'cdr3po.error/1',
            code: 'RESOURCE_LIMIT_EXCEEDED',
            operation: 'annotation.annotate',
            message: 'runtime resource limit exceeded',
            details: {
              policy: 'runtime-limits/2',
              resource: 'query_transport_bytes',
              actual,
              limit: runtimeLimits.limits.queryTransportBytes,
            },
          }) === undefined,
      );
      assert.equal(SurrogateTransportWorker.annotationPosts, 0);
    } finally {
      annotator.dispose();
    }
  });
});

test('Worker preserves raw whitespace beyond the prepared query ceiling', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const record = await annotator.annotate(`${' '.repeat(runtimeLimits.limits.queryBytes + 1)}ATGC`);
      assert.equal(record.result.queryLength, 4);
      assert.equal(record.result.airr.sequence, 'ATGC');
    } finally {
      annotator.dispose();
    }
  });
});

test('Worker posts only the normalized annotation request projection', async () => {
  class NormalizedRequestWorker extends ScriptedWorker {
    static postedRequest = null;

    onPost(message) {
      if (message.type === 'initialize') {
        this.emitMessage(initializedResponse());
      } else if (message.type === 'annotate') {
        NormalizedRequestWorker.postedRequest = message.request;
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'error',
          id: message.id,
          error: {
            schema: 'cdr3po.error/1',
            code: 'QUERY_REQUIRED',
            operation: 'annotation.annotate',
            message: 'query sequence is required',
            details: {},
          },
        });
      }
    }
  }

  await withBrowserWorker(NormalizedRequestWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      await assert.rejects(
        annotator.annotate({
          sequence: 'ATGC',
          scope: { kind: 'known', organism: () => 'human', locus: 'IGH' },
        }),
        (error) =>
          error?.code === 'QUERY_INVALID' &&
          assert.deepEqual(error.details, {
            field: 'scope.organism',
            value: 'function',
          }) === undefined,
      );
      assert.equal(NormalizedRequestWorker.postedRequest, null);

      const request = {
        sequence: 'ATGC',
        scope: {
          kind: 'known',
          organism: 'human',
          locus: 'IGH',
          extra: () => 'unserializable',
        },
        extra: () => 'unserializable',
      };
      await assert.rejects(annotator.annotate(request), (error) => error?.code === 'QUERY_REQUIRED');
      assert.deepEqual(NormalizedRequestWorker.postedRequest, {
        sequence: 'ATGC',
        scope: { kind: 'known', organism: 'human', locus: 'IGH' },
      });
    } finally {
      annotator.dispose();
    }
  });
});

test('Worker uses the generated runtime limit fixture across custom-reference parser limits', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    for (const id of [
      'reference-records-over-limit',
      'header-bytes-over-limit',
      'reference-record-bases-over-limit',
      'total-reference-bases-over-limit',
    ]) {
      const scenario = runtimeLimitCase(runtimeLimits, id);
      const error = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: materializeRuntimeLimitCase(scenario) },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.deepEqual(error.toJSON(), expectedRuntimeLimitError(scenario), id);
    }
  });
});

test('worker missing reference exactly matches Direct before asset resolution', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    let directAssetCalls = 0;
    let workerAssetCalls = 0;
    const directError = await rejectionOf(
      createDirectAnnotator({
        locateAsset: () => {
          directAssetCalls += 1;
          return wasmUrl;
        },
      }),
    );
    const workerError = await rejectionOf(
      createWorkerAnnotator({
        locateAsset: () => {
          workerAssetCalls += 1;
          return wasmUrl;
        },
      }),
    );

    assert.deepEqual(workerError.toJSON(), directError.toJSON());
    assert.equal(directAssetCalls, 0);
    assert.equal(workerAssetCalls, 0);
  });
});

test('worker copies custom reference views without transferring or detaching caller storage', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const storage = new Uint8Array(fixture.byteLength + 10);
    storage.set(fixture, 5);
    const view = storage.subarray(5, 5 + fixture.byteLength);
    const before = Buffer.from(view);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: view },
      locateAsset: () => wasmUrl,
    });
    try {
      assert.equal(storage.byteLength, fixture.byteLength + 10);
      assert.deepEqual(Buffer.from(view), before);
      assert.equal((await annotator.annotate('ATGC')).schema, 'cdr3po.annotation/2');
    } finally {
      annotator.dispose();
    }
  });
});

test('worker snapshots custom reference bytes before asynchronous asset resolution', async () => {
  class SnapshotWorker extends ScriptedWorker {
    static initializedBytes = null;

    onPost(message) {
      if (message.type === 'initialize') {
        SnapshotWorker.initializedBytes = new Uint8Array(message.reference.bytes).slice();
        this.emitMessage(initializedResponse());
      }
    }
  }

  await withBrowserWorker(SnapshotWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    let resolveWasm;
    const wasmLocation = new Promise((resolve) => { resolveWasm = resolve; });
    const bytes = new Uint8Array(fixture);
    const creating = createWorkerAnnotator({
      reference: { kind: 'custom', bytes },
      locateAsset: () => wasmLocation,
    });
    bytes.fill(0);
    resolveWasm(wasmUrl);
    const annotator = await creating;
    assert.deepEqual(SnapshotWorker.initializedBytes, new Uint8Array(fixture));
    annotator.dispose();
  });
});

test('worker disposal rejects pending and future work with identical stable errors', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
      maxPending: 4,
    });
    const pending = [annotator.annotate(query), annotator.annotate('ATGC')];
    annotator.dispose();
    annotator.dispose();
    const settled = await Promise.allSettled(pending);
    assert.equal(settled[0].status, 'rejected');
    assert.equal(settled[1].status, 'rejected');
    assert.strictEqual(settled[0].reason, settled[1].reason);
    assert.deepEqual(
      settled.map(({ status, reason }) =>
        status === 'rejected'
          ? { schema: reason.schema, code: reason.code, operation: reason.operation, message: reason.message, details: reason.details }
          : status,
      ),
      Array.from({ length: 2 }, () => ({
        schema: 'cdr3po.error/1',
        code: 'ANNOTATOR_DISPOSED',
        operation: 'annotator.lifecycle',
        message: 'worker annotator has been disposed',
        details: {},
      })),
    );
    const future = await annotator.annotate(query).catch((error) => error);
    assert.strictEqual(future, settled[0].reason);
    assert.equal(future.code, 'ANNOTATOR_DISPOSED');
    assert.equal(future.operation, 'annotator.lifecycle');
    assert.equal(future.message, 'worker annotator has been disposed');
    assert.deepEqual(future.details, {});
  });
});

test('worker preserves Direct typed errors and safe details', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const queryLimit = runtimeLimitCase(runtimeLimits, 'query-bytes-over-limit');
      await assert.rejects(
        annotator.annotate(new TextDecoder().decode(materializeRuntimeLimitCase(queryLimit))),
        (error) =>
          assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(queryLimit)) === undefined,
      );
      await assert.rejects(
        annotator.annotate({
          sequence: query,
          scope: { kind: 'known', organism: 'rat', locus: 'IGH' },
        }),
        (error) =>
          error?.code === 'QUERY_INVALID' &&
          assert.deepEqual(error.details, { field: 'scope.organism', value: 'rat' }) === undefined,
      );
      assert.equal((await annotator.annotate('ATGC')).schema, 'cdr3po.annotation/2');
    } finally {
      annotator.dispose();
    }
  });
});

test('worker preserves Rust profile-scope locus details', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: message.id,
            error: {
              schema: 'cdr3po.error/1',
              code: 'PROFILE_SCOPE_MISMATCH',
              operation: 'annotation.annotate',
              message: 'query receptor locus is outside the selected compatibility profile',
              details: {
                profile: 'human-bcr',
                organism: 'human',
                locus: 'TRA',
              },
            },
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) => assert.deepEqual(error?.toJSON(), {
            schema: 'cdr3po.error/1',
            code: 'PROFILE_SCOPE_MISMATCH',
            operation: 'annotation.annotate',
            message: 'query receptor locus is outside the selected compatibility profile',
            details: {
              profile: 'human-bcr',
              organism: 'human',
              locus: 'TRA',
            },
          }) === undefined,
        );
      } finally {
        annotator.dispose();
      }
    },
  );
});

test('worker preserves Rust profile-scope organism details', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: message.id,
            error: {
              schema: 'cdr3po.error/1',
              code: 'PROFILE_SCOPE_MISMATCH',
              operation: 'annotation.annotate',
              message: 'query organism is outside the selected compatibility profile',
              details: {
                profile: 'human-bcr',
                expectedOrganism: 'human',
                actualOrganism: 'mouse',
                locus: 'IGH',
              },
            },
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) => assert.deepEqual(error?.toJSON(), {
            schema: 'cdr3po.error/1',
            code: 'PROFILE_SCOPE_MISMATCH',
            operation: 'annotation.annotate',
            message: 'query organism is outside the selected compatibility profile',
            details: {
              profile: 'human-bcr',
              expectedOrganism: 'human',
              actualOrganism: 'mouse',
              locus: 'IGH',
            },
          }) === undefined,
        );
      } finally {
        annotator.dispose();
      }
    },
  );
});

test('worker resolves every asset once before startup and never reruns policy inside the worker', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const customSeen = [];
    const custom = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset(asset) {
        customSeen.push(asset);
        return wasmUrl;
      },
    });
    try {
      await custom.annotate('ATGC');
      await custom.annotate('ATGCA');
      assert.deepEqual(customSeen, ['wasm']);
    } finally {
      custom.dispose();
    }

    const seen = [];
    await assert.rejects(
      createWorkerAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset(asset) {
          seen.push(asset);
          return asset === 'wasm' ? wasmUrl : new URL('file:///definitely/missing/human-bcr.fa.gz');
        },
      }),
      (error) => error?.code === 'ASSET_LOAD_FAILED' && error?.details?.asset === 'human-bcr@1',
    );
    assert.deepEqual(seen, ['wasm', 'human-bcr@1']);
  });
});

test('Worker profile initialization preserves the bounded file-asset resource error', async () => {
  const scenario = runtimeLimitCase(runtimeLimits, 'compressed-reference-bytes-over-limit');
  const directory = await mkdtemp(resolve(tmpdir(), 'cdr3po-worker-profile-limit-'));
  const oversized = resolve(directory, 'profile.fa.gz');
  await writeFile(oversized, materializeRuntimeLimitCase(scenario));
  try {
    await withBrowserWorker(NodeBrowserWorker, async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      await assert.rejects(
        createWorkerAnnotator({
          reference: { kind: 'profile', profile: 'human-bcr' },
          locateAsset: (asset) => (asset === 'wasm' ? wasmUrl : pathToFileURL(oversized)),
        }),
        (error) => assert.deepEqual(error?.toJSON(), expectedRuntimeLimitError(scenario)) === undefined,
      );
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Direct and Worker return the same safe envelope for an unreadable asset', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'cdr3po-missing-asset-'));
  try {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    const directError = await rejectionOf(createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => pathToFileURL(resolve(directory, 'missing.wasm')),
    }));
    assert.equal(directError?.message, 'asset bytes could not be loaded');
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type !== 'initialize') return;
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: null,
            error: { ...directError.toJSON(), message: 'arbitrary diagnostic' },
          });
        }
      },
      async () => {
        const received = await rejectionOf(createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }));
        assert.deepEqual(received.toJSON(), directError.toJSON());
      },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('worker startup, protocol, and unexpected termination failures are terminal', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);

  class ThrowingWorker {
    constructor() {
      throw new Error('injected startup failure');
    }
  }
  await withBrowserWorker(ThrowingWorker, async () => {
    await assert.rejects(
      createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      }),
      (error) => error?.code === 'WORKER_START_FAILED' && error?.operation === 'worker.start',
    );
  });

  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') this.emitMessage({ nope: true });
      }
    },
    async () => {
      await assert.rejects(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
        (error) => error?.code === 'WORKER_PROTOCOL_ERROR' && error?.operation === 'worker.protocol',
      );
    },
  );

  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') this.emitMessage(initializedResponse());
        else if (message.type === 'annotate') this.emitError(new Error('injected worker death'));
      }
    },
    async () => {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const first = annotator.annotate(query);
      const second = annotator.annotate('ATGC');
      for (const promise of [first, second]) {
        await assert.rejects(
          promise,
          (error) => error?.code === 'WORKER_TERMINATED' && error?.operation === 'worker.lifecycle',
        );
      }
      await assert.rejects(annotator.annotate(query), (error) => error?.code === 'WORKER_TERMINATED');
      annotator.dispose();
    },
  );
});

test('unexpected Worker runtime exceptions reject triggering, pending, and future work terminally', async () => {
  class ThrowingNodeBrowserWorker extends NodeBrowserWorker {
    constructor(moduleUrl) {
      super(moduleUrl, { workerException: 'result-post' });
    }
  }

  await withBrowserWorker(ThrowingNodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const triggering = annotator.annotate('ATGC');
    const pending = annotator.annotate('ATGC');
    const triggeringError = await rejectionOf(triggering);
    const pendingError = await rejectionOf(pending);

    assert.deepEqual(triggeringError.toJSON(), {
      schema: 'cdr3po.error/1',
      code: 'WORKER_TERMINATED',
      operation: 'worker.lifecycle',
      message: 'worker annotator terminated unexpectedly',
      details: {},
    });
    assert.strictEqual(pendingError, triggeringError);
    await assert.rejects(annotator.annotate('ATGC'), (error) => error === triggeringError);
    annotator.dispose();
  });
});

test('Worker rejects late initialization even before its timeout callback runs', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  class LateWorker extends ScriptedWorker {
    onPost() {
      mock.timers.setTime(Date.now() + 30_001);
      this.emitMessage(initializedResponse());
    }
  }
  await withBrowserWorker(LateWorker, async () => {
    mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    try {
      await assert.rejects(createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      }), { code: 'WORKER_START_FAILED' });
    } finally {
      mock.timers.reset();
    }
  });
});

for (const phase of ['locator', 'host validator', 'Worker startup message']) {
  test(`Worker deadline takes precedence over a late ${phase} failure before timer dispatch`, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const originalInstantiate = WebAssembly.instantiate;
    mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    try {
      for (const elapsed of [29_999, 30_001]) {
        const failAt = () => mock.timers.setTime(Date.now() + elapsed);
        let terminations = 0;
        class FailingWorker extends ScriptedWorker {
          onPost() {
            failAt();
            this.emitMessage({
              schema: 'cdr3po.worker/1', type: 'error', id: null,
              error: {
                schema: 'cdr3po.error/1', code: 'INITIALIZATION_FAILED', operation: 'runtime.initialize',
                message: 'startup failed', details: {},
              },
            });
          }
          terminate() {
            terminations += 1;
            super.terminate();
          }
        }
        if (phase === 'host validator') {
          const fake = fakeRuntimeExportsForWorker({}, { ...runtimeValidationFor({}), schema: 'cdr3po.runtime-validation/1' });
          const validate = fake.exports.cdr3po_runtime_validation_custom_json;
          fake.exports.cdr3po_runtime_validation_custom_json = (...args) => {
            failAt();
            return validate(...args);
          };
          WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
        }
        await withBrowserWorker(FailingWorker, async () => {
          const creation = createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset() {
              if (phase !== 'locator') return wasmUrl;
              failAt();
              throw new Error('locator failed');
            },
          });
          await assert.rejects(creation, elapsed < 30_000
            ? { code: phase === 'locator' ? 'ASSET_LOAD_FAILED' : 'INITIALIZATION_FAILED' }
            : { code: 'WORKER_START_FAILED', operation: 'worker.start', message: 'worker annotator initialization timed out' });
          assert.equal(terminations, phase === 'Worker startup message' ? 1 : 0);
        });
      }
    } finally {
      WebAssembly.instantiate = originalInstantiate;
      mock.timers.reset();
    }
  });
}

test('worker startup deadline includes asynchronous asset resolution before construction', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    try {
      const creation = createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => new Promise(() => {}),
      });
      mock.timers.tick(30_000);
      await assert.rejects(
        creation,
        (error) => error?.code === 'WORKER_START_FAILED' &&
          error?.operation === 'worker.start' &&
          error?.message === 'worker annotator initialization timed out',
      );
    } finally {
      mock.timers.reset();
    }
  });
});

test('Worker treats a malformed host prepared-query attestation as one terminal protocol error', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const originalInstantiate = WebAssembly.instantiate;
      const fakeRuntime = fakeRuntimeExportsForWorker({});
      fakeRuntime.exports.cdr3po_prepare_scoped_query_binding_json = () => fakeRuntime.writeJson({
        schema: 'cdr3po.prepared-query-binding/1',
        queryLength: 4,
        querySha256: 'bad',
        rawQuerySha256: '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c',
      });
      WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
      try {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        const error = await rejectionOf(annotator.annotate('ATGC'));
        assert.deepEqual(error.toJSON(), {
          schema: 'cdr3po.error/1',
          code: 'WORKER_PROTOCOL_ERROR',
          operation: 'worker.protocol',
          message: 'worker returned an invalid Annotation Record',
          details: {
            path: 'preparedQueryBinding.querySha256',
            category: 'format',
          },
        });
        await assert.rejects(annotator.annotate('ATGC'), (future) => future === error);
        annotator.dispose();
      } finally {
        WebAssembly.instantiate = originalInstantiate;
      }
    },
  );
});

test('Worker retires a trapped host validator without reusing its WASM instance', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const originalInstantiate = WebAssembly.instantiate;
      const fakeRuntime = fakeRuntimeExportsForWorker({});
      let prepareCalls = 0;
      fakeRuntime.exports.cdr3po_prepare_scoped_query_binding_json = () => {
        prepareCalls += 1;
        throw new WebAssembly.RuntimeError('injected host-validator trap');
      };
      WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
      try {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        const trapped = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(trapped?.code, 'RUNTIME_TERMINATED');
        assert.equal(trapped?.operation, 'runtime.lifecycle');
        const future = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(future?.code, 'WORKER_TERMINATED');
        assert.equal(future?.operation, 'worker.lifecycle');
        assert.equal(prepareCalls, 1, 'a trapped host-validator WASM instance must never be reused');
        annotator.dispose();
      } finally {
        WebAssembly.instantiate = originalInstantiate;
      }
    },
  );
});

test('Worker preserves a trapped host record validator only for the triggering request', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        } else if (message.type === 'annotate' && message.id === 1) {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'result',
            id: message.id,
            ...annotationEnvelopeFor({}),
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const originalInstantiate = WebAssembly.instantiate;
      const fakeRuntime = fakeRuntimeExportsForWorker({});
      let validationCalls = 0;
      fakeRuntime.exports.cdr3po_validate_annotation_record_json = () => {
        validationCalls += 1;
        throw new WebAssembly.RuntimeError('injected record-validator trap');
      };
      WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
      try {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        const triggering = annotator.annotate('ATGC');
        const pending = annotator.annotate('ATGC');
        const triggeringError = await rejectionOf(triggering);
        const pendingError = await rejectionOf(pending);
        assert.equal(triggeringError?.code, 'RUNTIME_TERMINATED');
        assert.equal(triggeringError?.operation, 'runtime.lifecycle');
        assert.equal(pendingError?.code, 'WORKER_TERMINATED');
        assert.equal(pendingError?.operation, 'worker.lifecycle');
        await assert.rejects(annotator.annotate('ATGC'), (error) => error === pendingError);
        assert.equal(validationCalls, 1, 'a trapped record validator must never be reused');
        annotator.dispose();
      } finally {
        WebAssembly.instantiate = originalInstantiate;
      }
    },
  );
});

test('host validator cleanup still deallocates input after result-string cleanup traps', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const originalInstantiate = WebAssembly.instantiate;
      const fakeRuntime = fakeRuntimeExportsForWorker({});
      let freeCalls = 0;
      let deallocCalls = 0;
      let deallocationsAtAnnotationStart = 0;
      let annotationStarted = false;
      const originalPrepare = fakeRuntime.exports.cdr3po_prepare_scoped_query_binding_json;
      fakeRuntime.exports.cdr3po_prepare_scoped_query_binding_json = (...args) => {
        deallocationsAtAnnotationStart = deallocCalls;
        annotationStarted = true;
        return originalPrepare(...args);
      };
      fakeRuntime.exports.cdr3po_free_string = () => {
        freeCalls += 1;
        if (annotationStarted) throw new WebAssembly.RuntimeError('injected free trap');
      };
      fakeRuntime.exports.cdr3po_dealloc = () => {
        deallocCalls += 1;
      };
      WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
      try {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        const error = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(error?.code, 'RUNTIME_TERMINATED');
        assert.ok(freeCalls >= 2);
        assert.equal(
          deallocCalls,
          deallocationsAtAnnotationStart + 1,
          'the query allocation must be released after the free trap',
        );
        await assert.rejects(annotator.annotate('ATGC'), (future) => future?.code === 'WORKER_TERMINATED');
        annotator.dispose();
      } finally {
        WebAssembly.instantiate = originalInstantiate;
      }
    },
  );
});

test('profile host validator cleanup attempts both deallocations after the first traps', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({ profile: 'human-bcr' })));
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const originalInstantiate = WebAssembly.instantiate;
      const fakeRuntime = fakeRuntimeExportsForWorker({ profile: 'human-bcr' });
      let deallocCalls = 0;
      fakeRuntime.exports.cdr3po_dealloc = () => {
        deallocCalls += 1;
        if (deallocCalls === 1) throw new WebAssembly.RuntimeError('injected dealloc trap');
      };
      WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
      try {
        await assert.rejects(
          createWorkerAnnotator({
            reference: { kind: 'profile', profile: 'human-bcr' },
            locateAsset: (asset) => asset === 'wasm' ? wasmUrl : fixtureUrl,
          }),
          (error) => error?.code === 'INITIALIZATION_FAILED',
        );
        assert.equal(deallocCalls, 2, 'both profile validation allocations must be released');
      } finally {
        WebAssembly.instantiate = originalInstantiate;
      }
    },
  );
});

test('worker rejects duplicate initialization while the Direct Annotator is still loading', async () => {
  class DuplicateInitializeWorker extends NodeBrowserWorker {
    postMessage(message, transfer = []) {
      const duplicate = message.type === 'initialize' ? structuredClone(message) : null;
      super.postMessage(message, transfer);
      if (duplicate !== null) super.postMessage(duplicate, [duplicate.reference.bytes]);
    }
  }

  await withBrowserWorker(DuplicateInitializeWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    await assert.rejects(
      createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      }),
      (error) => error?.code === 'WORKER_PROTOCOL_ERROR' && error?.operation === 'worker.protocol',
    );
  });
});

test('worker rejects malformed result/error envelopes and message deserialization failures terminally', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const scenarios = [
    {
      name: 'missing result record',
      respond(worker, message) {
        worker.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'result',
          id: message.id,
        });
      },
      expected: 'WORKER_PROTOCOL_ERROR',
    },
    ...[
      ['null result record', null],
      ['undefined result record', undefined],
      ['primitive result record', 'not-an-annotation'],
      ['wrong-schema result record', { schema: 'cdr3po.annotation/1' }],
    ].map(([name, record]) => ({
      name,
      respond(worker, message) {
        worker.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'result',
          id: message.id,
          record,
          binding: annotationEnvelopeFor({}).binding,
        });
      },
      expected: 'WORKER_PROTOCOL_ERROR',
      expectedMessage: 'worker returned an invalid Annotation Record',
    })),
    {
      name: 'malformed error',
      respond(worker, message) {
        worker.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'error',
          id: message.id,
          error: {
            schema: 'cdr3po.error/1',
            code: 'QUERY_INVALID',
            operation: 'not.an.operation',
            message: 'injected malformed error',
            details: {},
          },
        });
      },
      expected: 'WORKER_PROTOCOL_ERROR',
    },
    {
      name: 'messageerror',
      respond(worker) {
        worker.emitMessageError(new Error('injected message decoding failure'));
      },
      expected: 'WORKER_PROTOCOL_ERROR',
    },
  ];

  for (const scenario of scenarios) {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
          } else if (message.type === 'annotate') {
            scenario.respond(this, message);
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) =>
            error?.code === scenario.expected &&
            (scenario.expectedMessage === undefined || error?.message === scenario.expectedMessage),
          scenario.name,
        );
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) =>
            error?.code === scenario.expected &&
            (scenario.expectedMessage === undefined || error?.message === scenario.expectedMessage),
          `${scenario.name} future work`,
        );
        annotator.dispose();
      },
    );
  }
});

test('Worker rejects malformed initialization validation contract terminally', async () => {
  for (const response of [
    { schema: 'cdr3po.worker/1', type: 'initialized' },
    initializedResponse('bad'),
    { ...initializedResponse(), extra: true },
  ]) {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') this.emitMessage(response);
        }
      },
      async () => {
        const { createWorkerAnnotator } = await import(workerEntry);
        await assert.rejects(
          createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset: () => wasmUrl,
          }),
          (error) => error?.code === 'WORKER_PROTOCOL_ERROR' || error?.code === 'WORKER_START_FAILED',
        );
      },
    );
  }
});

test('Worker rejects extra fields on result and terminal envelopes', async () => {
  for (const responseType of ['result', 'terminated']) {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
            return;
          }
          if (message.type !== 'annotate') return;
          if (responseType === 'result') {
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              ...annotationEnvelopeFor({}),
              extra: true,
            });
          } else {
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'terminated',
              error: {
                schema: 'cdr3po.error/1',
                code: 'WORKER_TERMINATED',
                operation: 'worker.lifecycle',
                message: 'worker annotator terminated unexpectedly',
                details: {},
              },
              extra: true,
            });
          }
        }
      },
      async () => {
        const { createWorkerAnnotator } = await import(workerEntry);
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) => error?.code === 'WORKER_PROTOCOL_ERROR',
          responseType,
        );
        annotator.dispose();
      },
    );
  }
});

test('Worker rejects a terminated envelope whose error is not WORKER_TERMINATED', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'terminated',
            error: {
              schema: 'cdr3po.error/1',
              code: 'QUERY_INVALID',
              operation: 'annotation.annotate',
              message: 'injected invalid terminal error',
              details: {},
            },
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      await assert.rejects(
        annotator.annotate('ATGC'),
        (error) => error?.code === 'WORKER_PROTOCOL_ERROR' && error?.operation === 'worker.protocol',
      );
      annotator.dispose();
    },
  );
});

test('Worker validation keeps the initialized reference kind when caller options mutate', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'result',
            id: message.id,
            ...annotationEnvelopeFor({}),
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const reference = { kind: 'custom', bytes: fixture };
      const annotator = await createWorkerAnnotator({
        reference,
        locateAsset: () => wasmUrl,
      });
      reference.kind = 'profile';
      reference.profile = 'human-bcr';
      delete reference.bytes;
      assert.equal((await annotator.annotate('ATGC')).provenance.reference.kind, 'custom');
      annotator.dispose();
    },
  );
});

for (const mutant of annotationRecordMutants()) {
  test(`Worker rejects independent ${mutant.name} Annotation Record mutant terminally`, async () => {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse(
              runtimeValidationFor(mutant),
            ));
          } else if (message.type === 'annotate') {
            const original = annotationEnvelopeFor(mutant);
            const response = {
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              ...structuredClone(original),
            };
            mutant.mutate(response);
            this.emitMessage(response);
          }
        }
      },
      async () => {
        const { createWorkerAnnotator } = await import(workerEntry);
        const originalInstantiate = WebAssembly.instantiate;
        const fakeRuntime = fakeRuntimeExportsForWorker(mutant);
        WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
        try {
        const annotator = await createWorkerAnnotator({
          reference: mutant.profile === undefined
            ? { kind: 'custom', bytes: fixture }
            : { kind: 'profile', profile: mutant.profile },
          locateAsset: (asset) => asset === 'wasm' ? wasmUrl : fixtureUrl,
        });
        const triggering = annotator.annotate(requestForAnnotationMutant(mutant));
        const pending = annotator.annotate('ATGC');
        const triggeringError = await rejectionOf(triggering);
        const pendingError = await rejectionOf(pending);
        assert.equal(triggeringError?.code, 'WORKER_PROTOCOL_ERROR', mutant.name);
        assert.equal(triggeringError?.operation, 'worker.protocol', mutant.name);
        assert.deepEqual(triggeringError?.details, mutant.details, mutant.name);
        assert.strictEqual(pendingError, triggeringError, `${mutant.name} pending work`);
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) => error === triggeringError,
          `${mutant.name} future work`,
        );
        annotator.dispose();
        } finally {
          WebAssembly.instantiate = originalInstantiate;
        }
      },
    );
  });
}

for (const mutant of hostileWorkerObjectMutants()) {
  test(`Worker rejects ${mutant.name} terminally`, async () => {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse(runtimeValidationFor({})));
          } else if (message.type === 'annotate') {
            const response = {
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              ...annotationEnvelopeFor({}),
            };
            mutant.mutate(response);
            this.emitMessage(response);
          }
        }
      },
      async () => {
        const { createWorkerAnnotator } = await import(workerEntry);
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        const triggering = annotator.annotate('ATGC');
        const pending = annotator.annotate('ATGC');
        const triggeringError = await rejectionOf(triggering);
        const pendingError = await rejectionOf(pending);
        assert.equal(triggeringError?.code, 'WORKER_PROTOCOL_ERROR', mutant.name);
        assert.equal(triggeringError?.operation, 'worker.protocol', mutant.name);
        assert.deepEqual(triggeringError?.details, mutant.details, mutant.name);
        assert.strictEqual(pendingError, triggeringError, `${mutant.name} pending work`);
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) => error === triggeringError,
          `${mutant.name} future work`,
        );
        annotator.dispose();
      },
    );
  });
}

for (const mutant of annotationRecordMutants().filter((candidate) => candidate.realWorker === true)) {
  test(`real Worker runtime rejects independent ${mutant.name} Annotation Record mutant terminally`, async () => {
    class MutantNodeBrowserWorker extends NodeBrowserWorker {
      constructor(moduleUrl) {
        super(moduleUrl, { runtimeMutant: mutant.name });
      }
    }

    await withBrowserWorker(MutantNodeBrowserWorker, async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const triggering = annotator.annotate('ATGC');
      const pending = annotator.annotate('ATGC');
      const triggeringError = await rejectionOf(triggering);
      const pendingError = await rejectionOf(pending);

      assert.deepEqual(triggeringError.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'WORKER_PROTOCOL_ERROR',
        operation: 'worker.protocol',
        message: 'worker returned an invalid Annotation Record',
        details: mutant.details,
      });
      assert.strictEqual(pendingError, triggeringError);
      await assert.rejects(annotator.annotate('ATGC'), (error) => error === triggeringError);
      annotator.dispose();
    });
  });
}

test('Worker rejects matching coordinated qualification forgery before annotation', async () => {
  const forged = coordinatedQualificationForgery();
  let annotationPosts = 0;
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(forged.validation));
        } else if (message.type === 'annotate') {
          annotationPosts += 1;
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'result',
            id: message.id,
            ...forged.envelope,
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const originalInstantiate = WebAssembly.instantiate;
      const fakeRuntime = fakeRuntimeExportsForWorker({}, forged.validation);
      WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
      try {
        await assert.rejects(
          createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset: () => wasmUrl,
          }),
          (error) => error?.code === 'INITIALIZATION_FAILED',
        );
      } finally {
        WebAssembly.instantiate = originalInstantiate;
      }
    },
  );
  assert.equal(annotationPosts, 0);
});

test('Worker canonicalizes untrusted contract violation diagnostics terminally', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        } else if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: message.id,
            error: {
              schema: 'cdr3po.error/1',
              code: 'RESULT_CONTRACT_VIOLATION',
              operation: 'reference.load',
              message: 'controlled-sequence-content',
              details: {
                path: 'controlled-sequence-content',
                category: 'controlled-sequence-content',
              },
            },
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const error = await rejectionOf(annotator.annotate('ATGC'));
      assert.deepEqual(error.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'WORKER_PROTOCOL_ERROR',
        operation: 'worker.protocol',
        message: 'worker returned an invalid Annotation Record',
        details: { path: 'record', category: 'value' },
      });
      await assert.rejects(annotator.annotate('ATGC'), (future) => future === error);
      annotator.dispose();
    },
  );
});

test('Worker reconstructs typed request errors with canonical host-owned messages', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        } else if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: message.id,
            error: {
              schema: 'cdr3po.error/1',
              code: 'QUERY_INVALID',
              operation: 'annotation.annotate',
              message: 'A T G C A T G C A T G C',
              details: { field: 'scope.kind', value: 'other' },
            },
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const error = await rejectionOf(annotator.annotate('ATGC'));
      assert.deepEqual(error.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'QUERY_INVALID',
        operation: 'annotation.annotate',
        message: 'query scope value is unsupported',
        details: { field: 'scope.kind', value: 'other' },
      });
      assert.equal((await annotator.annotate('ATGC').catch((next) => next)).code, 'QUERY_INVALID');
      annotator.dispose();
    },
  );
});

test('Worker reconstructs typed startup errors with canonical host-owned messages', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type !== 'initialize') return;
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'error',
          id: null,
          error: {
            schema: 'cdr3po.error/1',
            code: 'INITIALIZATION_FAILED',
            operation: 'runtime.initialize',
            message: 'A-T-G-C-A-T-G-C-A-T-G-C',
            details: { field: 'reference.bytes' },
          },
        });
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const error = await rejectionOf(createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      }));
      assert.deepEqual(error.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'INITIALIZATION_FAILED',
        operation: 'runtime.initialize',
        message: 'annotation runtime initialization was rejected',
        details: { field: 'reference.bytes' },
      });
    },
  );
});

test('Worker canonicalizes hostile startup error diagnostics without exposing them', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type !== 'initialize') return;
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'error',
          id: null,
          error: {
            schema: 'cdr3po.error/1',
            code: 'WORKER_START_FAILED',
            operation: 'worker.start',
            message: 'controlled-sequence-content',
            details: {},
          },
        });
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const error = await rejectionOf(createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      }));
      assert.equal(error?.code, 'WORKER_START_FAILED');
      assert.equal(error?.operation, 'worker.start');
      assert.equal(error?.message, 'worker annotator could not be initialized');
      assert.doesNotMatch(error?.message ?? '', /controlled-sequence-content/);
      assert.doesNotMatch(JSON.stringify(error?.details), /controlled-sequence-content/);
    },
  );
});

test('Worker rejects hostile request error diagnostics without exposing them', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        } else if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: message.id,
            error: {
              schema: 'cdr3po.error/1',
              code: 'QUERY_INVALID',
              operation: 'annotation.annotate',
              message: 'controlled-sequence-content',
              details: {
                field: '/private/reference/path',
                value: 'stack\ncontrolled-sequence-content',
              },
            },
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const error = await rejectionOf(annotator.annotate('ATGC'));
      assert.equal(error?.code, 'WORKER_PROTOCOL_ERROR');
      assert.equal(error?.operation, 'worker.protocol');
      assert.doesNotMatch(error?.message ?? '', /controlled-sequence-content|private|stack/);
      assert.doesNotMatch(JSON.stringify(error?.details), /controlled-sequence-content|private|stack/);
      await assert.rejects(annotator.annotate('ATGC'), (future) => future === error);
      annotator.dispose();
    },
  );
});

test('Worker canonicalizes hostile terminal error diagnostics without exposing them', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        } else if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'terminated',
            error: {
              schema: 'cdr3po.error/1',
              code: 'WORKER_TERMINATED',
              operation: 'worker.lifecycle',
              message: 'stack\ncontrolled-sequence-content',
              details: {},
            },
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const error = await rejectionOf(annotator.annotate('ATGC'));
      assert.equal(error?.code, 'WORKER_TERMINATED');
      assert.equal(error?.operation, 'worker.lifecycle');
      assert.equal(error?.message, 'worker annotator terminated unexpectedly');
      assert.doesNotMatch(error?.message ?? '', /controlled-sequence-content|stack/);
      await assert.rejects(annotator.annotate('ATGC'), (future) => future === error);
      annotator.dispose();
    },
  );
});

for (const scenario of [
  {
    name: 'custom creation attesting a different raw reference digest',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedCustomReferenceForgery(),
  },
  {
    name: 'custom creation attesting a bundled profile',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedProfileForgery(),
  },
  {
    name: 'Human profile creation attesting the Mouse profile',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => coordinatedProfileForgery({ profile: 'mouse-bcr' }),
  },
  {
    name: 'Human profile creation attesting the Mouse pack',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => coordinatedProfileForgery({
      profile: 'human-bcr',
      packId: 'mouse-bcr@1',
      rawSha256: '76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2',
    }),
  },
  {
    name: 'custom creation attesting a different package version',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedRuntimeForgery({ field: 'cdr3poVersion', value: '9.9.9' }),
  },
  {
    name: 'custom creation attesting a different algorithm',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedRuntimeForgery({ field: 'algorithm', value: 'other' }),
  },
  {
    name: 'custom creation attesting a different query policy',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedRuntimeForgery({ field: 'queryPreparationPolicy', value: 'other' }),
  },
  {
    name: 'custom creation attesting a different limit policy',
    reference: () => ({ kind: 'custom', bytes: fixture }),
    forgery: () => coordinatedRuntimeForgery({ field: 'runtimeLimitPolicy', value: 'other' }),
  },
  {
    name: 'Human profile creation with the old v1 validation contract',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => {
      const forged = coordinatedProfileForgery();
      forged.validation.schema = 'cdr3po.runtime-validation/1';
      return forged;
    },
  },
  {
    name: 'Human profile creation with the old v2 validation contract',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => {
      const forged = coordinatedProfileForgery();
      forged.validation.schema = 'cdr3po.runtime-validation/2';
      return forged;
    },
  },
  {
    name: 'Human profile creation attesting a different TRUST4 baseline',
    reference: () => ({ kind: 'profile', profile: 'human-bcr' }),
    forgery: () => {
      const forged = coordinatedProfileForgery();
      forged.validation.trust4Baseline.version = 'v0';
      forged.envelope.record.provenance.trust4Baseline.version = 'v0';
      forged.envelope.binding.provenance = structuredClone(forged.envelope.record.provenance);
      return forged;
    },
  },
]) {
  test(`Worker rejects coordinated ${scenario.name} initialization and record forgery`, async () => {
    const forged = scenario.forgery();
    let annotationPosts = 0;
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse(forged.validation));
          } else if (message.type === 'annotate') {
            annotationPosts += 1;
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              ...forged.envelope,
            });
          }
        }
      },
      async () => {
        const { createWorkerAnnotator } = await import(workerEntry);
        const reference = scenario.reference();
        const validatorValidation = runtimeValidationFor(
          reference.kind === 'profile' ? { profile: reference.profile } : {},
        );
        const originalInstantiate = WebAssembly.instantiate;
        const fakeRuntime = fakeRuntimeExportsForWorker({}, validatorValidation);
        WebAssembly.instantiate = async () => ({ instance: { exports: fakeRuntime.exports } });
        try {
          await assert.rejects(
            createWorkerAnnotator({
              reference,
              locateAsset: (asset) => asset === 'wasm' ? wasmUrl : fixtureUrl,
            }),
            (error) => error?.code === 'WORKER_PROTOCOL_ERROR' && error?.operation === 'worker.protocol',
          );
        } finally {
          WebAssembly.instantiate = originalInstantiate;
        }
      },
    );
    assert.equal(annotationPosts, 0);
  });
}

test('Worker rejects the malformed triggering result before pending and future work', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate' && message.id === 1) {
          const response = {
            schema: 'cdr3po.worker/1',
            type: 'result',
            id: message.id,
            ...annotationEnvelopeFor({}),
          };
          delete response.record.result.junction;
          this.emitMessage(response);
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const triggering = annotator.annotate('ATGC');
      const pending = annotator.annotate('ATGC');
      const triggerError = await rejectionOf(triggering);
      const pendingError = await rejectionOf(pending);

      assert.equal(triggerError.code, 'WORKER_PROTOCOL_ERROR');
      assert.equal(pendingError.code, 'WORKER_PROTOCOL_ERROR');
      assert.strictEqual(pendingError, triggerError);
      await assert.rejects(
        annotator.annotate('ATGC'),
        (error) => error === triggerError,
      );
      annotator.dispose();
    },
  );
});

test('real Worker runtime maps Direct contract failure to one terminal protocol error', async () => {
  class MutantNodeBrowserWorker extends NodeBrowserWorker {
    constructor(moduleUrl) {
      super(moduleUrl, { runtimeMutant: 'result missing field' });
    }
  }

  await withBrowserWorker(MutantNodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const triggering = annotator.annotate('ATGC');
    const pending = annotator.annotate('ATGC');
    const triggeringError = await rejectionOf(triggering);
    const pendingError = await rejectionOf(pending);

    assert.deepEqual(triggeringError.toJSON(), {
      schema: 'cdr3po.error/1',
      code: 'WORKER_PROTOCOL_ERROR',
      operation: 'worker.protocol',
      message: 'worker returned an invalid Annotation Record',
      details: { path: 'result', category: 'fields' },
    });
    assert.strictEqual(pendingError, triggeringError);
    await assert.rejects(annotator.annotate('ATGC'), (error) => error === triggeringError);
    annotator.dispose();
  });
});

test('real Worker runtime rejects paired record and binding provenance forgery', async () => {
  class MutantNodeBrowserWorker extends NodeBrowserWorker {
    constructor(moduleUrl) {
      super(moduleUrl, { runtimeMutant: 'record and binding package version mismatch runtime contract' });
    }
  }

  await withBrowserWorker(MutantNodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const triggeringError = await rejectionOf(annotator.annotate('ATGC'));

    assert.deepEqual(triggeringError.toJSON(), {
      schema: 'cdr3po.error/1',
      code: 'WORKER_PROTOCOL_ERROR',
      operation: 'worker.protocol',
      message: 'worker returned an invalid Annotation Record',
      details: { path: 'binding.provenance.cdr3poVersion', category: 'value' },
    });
    await assert.rejects(annotator.annotate('ATGC'), (error) => error === triggeringError);
    annotator.dispose();
  });
});

test('real Worker runtime rejects paired qualification provenance forgery', async () => {
  class MutantNodeBrowserWorker extends NodeBrowserWorker {
    constructor(moduleUrl) {
      super(moduleUrl, { runtimeMutant: 'record and binding qualification mismatch runtime contract' });
    }
  }

  await withBrowserWorker(MutantNodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const triggeringError = await rejectionOf(annotator.annotate('ATGC'));

    assert.deepEqual(triggeringError.toJSON(), {
      schema: 'cdr3po.error/1',
      code: 'WORKER_PROTOCOL_ERROR',
      operation: 'worker.protocol',
      message: 'worker returned an invalid Annotation Record',
      details: { path: 'binding.provenance.qualification.status', category: 'value' },
    });
    await assert.rejects(annotator.annotate('ATGC'), (error) => error === triggeringError);
    annotator.dispose();
  });
});

test('worker preserves the trapped request error and retires the worker for pending and future work', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
          return;
        }
        if (message.type !== 'annotate' || message.id !== 1) return;
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'error',
          id: message.id,
          error: {
            schema: 'cdr3po.error/1',
            code: 'RUNTIME_TERMINATED',
            operation: 'runtime.lifecycle',
            message: 'annotation runtime is not available',
            details: {},
          },
        });
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'terminated',
          error: {
            schema: 'cdr3po.error/1',
            code: 'WORKER_TERMINATED',
            operation: 'worker.lifecycle',
            message: 'worker annotator terminated unexpectedly',
            details: {},
          },
        });
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const trapped = annotator.annotate(query);
      const queued = annotator.annotate('ATGC');
      await assert.rejects(
        trapped,
        (error) => error?.code === 'RUNTIME_TERMINATED' && error?.operation === 'runtime.lifecycle',
      );
      await assert.rejects(
        queued,
        (error) => error?.code === 'WORKER_TERMINATED' && error?.operation === 'worker.lifecycle',
      );
      await assert.rejects(
        annotator.annotate(query),
        (error) => error?.code === 'WORKER_TERMINATED' && error?.operation === 'worker.lifecycle',
      );
      annotator.dispose();
    },
  );
});

test('worker retires on a trapped request even when no terminated envelope follows', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate' && message.id === 1) {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: message.id,
            error: {
              schema: 'cdr3po.error/1',
              code: 'RUNTIME_TERMINATED',
              operation: 'runtime.lifecycle',
              message: 'annotation runtime is not available',
              details: {},
            },
          });
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const trapped = annotator.annotate(query);
      const queued = annotator.annotate('ATGC');
      await assert.rejects(trapped, (error) => error?.code === 'RUNTIME_TERMINATED');
      const queuedError = await rejectionOf(queued);
      assert.equal(queuedError?.code, 'WORKER_TERMINATED');
      await assert.rejects(
        annotator.annotate(query),
        (error) => error === queuedError,
      );
      annotator.dispose();
    },
  );
});

test('worker rejects out-of-order, duplicate, and unknown reply ids without hanging callers', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  for (const scenario of ['out-of-order', 'duplicate', 'unknown']) {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
            return;
          }
          if (message.type !== 'annotate') return;
          if (scenario === 'out-of-order') {
            if (message.id === 1) {
              this.first = message;
            } else {
              this.emitMessage({
                schema: 'cdr3po.worker/1',
                type: 'result',
                id: message.id,
                ...annotationEnvelopeFor({}),
              });
            }
          } else if (scenario === 'duplicate') {
            if (message.id === 1) {
              this.emitMessage({
                schema: 'cdr3po.worker/1',
                type: 'result',
                id: 1,
                ...annotationEnvelopeFor({}),
              });
              this.emitMessage({
                schema: 'cdr3po.worker/1',
                type: 'result',
                id: 1,
                ...annotationEnvelopeFor({}),
              });
            }
          } else {
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: 999,
              ...annotationEnvelopeFor({}),
            });
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        const settled = await Promise.allSettled([
          annotator.annotate('ATGC'),
          annotator.annotate('ATGC'),
        ]);
        if (scenario === 'duplicate') {
          assert.equal(settled[0].status, 'fulfilled');
          assert.equal(settled[0].value.schema, 'cdr3po.annotation/2');
          assert.equal(settled[1].status, 'rejected');
          assert.equal(settled[1].reason?.code, 'WORKER_PROTOCOL_ERROR');
          assert.equal(settled[1].reason?.message, 'worker response correlation is invalid');
        } else {
          for (const result of settled) {
            assert.equal(result.status, 'rejected', `${scenario} must reject pending work`);
            assert.equal(result.reason?.code, 'WORKER_PROTOCOL_ERROR');
            assert.equal(result.reason?.message, 'worker response correlation is invalid');
          }
        }
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) =>
            error?.code === 'WORKER_PROTOCOL_ERROR' &&
            error?.message === 'worker response correlation is invalid',
        );
        annotator.dispose();
      },
    );
  }
});

test('worker rejects a synchronous forged reply before the request post is accepted', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      postMessage(message) {
        if (message.type === 'annotate') {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'result',
            id: message.id,
            record: {
              schema: 'cdr3po.annotation/2',
              trusted: String(message.request?.sequence ?? message.request),
            },
            binding: annotationEnvelopeFor({}).binding,
          });
          return;
        }
        super.postMessage(message);
      }

      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      await assert.rejects(
        annotator.annotate('ATGC'),
        (error) =>
          error?.code === 'WORKER_PROTOCOL_ERROR' &&
          error?.message === 'worker returned an invalid Annotation Record',
      );
      await assert.rejects(
        annotator.annotate('ATGC'),
        (error) =>
          error?.code === 'WORKER_PROTOCOL_ERROR' &&
          error?.message === 'worker returned an invalid Annotation Record',
      );
      annotator.dispose();
    },
  );
});

test('worker repeated construction, annotation, and disposal leave no unresolved work', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    for (let cycle = 0; cycle < 30; cycle += 1) {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
        maxPending: 8,
      });
      const records = await Promise.all(
        Array.from({ length: 8 }, (_, index) => annotator.annotate(index % 2 === 0 ? query : 'ATGC')),
      );
      assert.equal(records.length, 8);
      annotator.dispose();
      annotator.dispose();
    }
  });
});

test('Worker preserves recoverable query allocation failure and init allocation failure when cdr3po_alloc returns 0', async () => {
  await withBrowserWorker(
    class extends NodeBrowserWorker {
      constructor(moduleUrl) {
        super(moduleUrl, { allocFailMode: 'annotate' });
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        const failed = await rejectionOf(annotator.annotate(query));
        assert.deepEqual(failed.toJSON(), {
          schema: 'cdr3po.error/1',
          code: 'ANNOTATION_FAILED',
          operation: 'annotation.annotate',
          message: 'WebAssembly query allocation failed',
          details: { bytes: new TextEncoder().encode(query).length },
        });
        const recovered = await annotator.annotate('ATGC');
        assert.equal(recovered.schema, 'cdr3po.annotation/2');
      } finally {
        annotator.dispose();
      }
    },
  );

  await withBrowserWorker(
    class extends NodeBrowserWorker {
      constructor(moduleUrl) {
        super(moduleUrl, { allocFailMode: 'init' });
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const error = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.deepEqual(error.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'INITIALIZATION_FAILED',
        operation: 'runtime.initialize',
        message: 'WebAssembly input allocation failed',
        details: { bytes: fixture.length },
      });
    },
  );
});

test('Worker preserves RESOURCE_LIMIT_EXCEEDED with runtime.lifecycle operation during startup', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type !== 'initialize') return;
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'error',
          id: null,
          error: {
            schema: 'cdr3po.error/1',
            code: 'RESOURCE_LIMIT_EXCEEDED',
            operation: 'runtime.lifecycle',
            message: 'ignored worker message',
            details: {
              policy: 'runtime-limits/2',
              resource: 'retained_runtime_registry_bytes',
              actual: 2048,
              limit: 1024,
            },
          },
        });
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const error = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.deepEqual(error.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'RESOURCE_LIMIT_EXCEEDED',
        operation: 'runtime.lifecycle',
        message: 'runtime resource limit exceeded',
        details: {
          policy: 'runtime-limits/2',
          resource: 'retained_runtime_registry_bytes',
          actual: 2048,
          limit: 1024,
        },
      });
    },
  );
});

test('Worker re-entrant dispose() inside request getters rejects with annotator.lifecycle disposal error', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);

      // Even at pending capacity, re-entrant dispose() must report ANNOTATOR_DISPOSED, not WORKER_CAPACITY_EXCEEDED.
      const atCapacity = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
        maxPending: 1,
      });
      const firstPending = atCapacity.annotate('ATGC');
      const reentrantAtCapacity = await rejectionOf(
        atCapacity.annotate({
          get sequence() {
            atCapacity.dispose();
            return 'ATGC';
          },
        }),
      );
      assert.deepEqual(reentrantAtCapacity.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'ANNOTATOR_DISPOSED',
        operation: 'annotator.lifecycle',
        message: 'worker annotator has been disposed',
        details: {},
      });
      assert.equal((await rejectionOf(firstPending)).code, 'ANNOTATOR_DISPOSED');

      // Below capacity, re-entrant dispose() in scope getter must not fall through to validator's runtime.lifecycle error.
      const belowCapacity = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const reentrantBelowCapacity = await rejectionOf(
        belowCapacity.annotate({
          sequence: 'ATGC',
          get scope() {
            belowCapacity.dispose();
            return { kind: 'unspecified' };
          },
        }),
      );
      assert.deepEqual(reentrantBelowCapacity.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'ANNOTATOR_DISPOSED',
        operation: 'annotator.lifecycle',
        message: 'worker annotator has been disposed',
        details: {},
      });
    },
  );
});

test('Worker settles startup and pending promises when terminate() or removeEventListener() throws', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitError(new Error('startup failure'));
        }
      }
      removeEventListener() {
        throw new Error('detach failed');
      }
      terminate() {
        throw new Error('terminate failed');
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const startupError = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.equal(startupError?.code, 'WORKER_START_FAILED');
    },
  );

  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        }
      }
      removeEventListener() {
        throw new Error('detach failed');
      }
      terminate() {
        throw new Error('terminate failed');
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const pending = annotator.annotate('ATGC');
      assert.doesNotThrow(() => annotator.dispose());
      const disposed = await rejectionOf(pending);
      assert.equal(disposed?.code, 'ANNOTATOR_DISPOSED');
      assert.equal(disposed?.operation, 'annotator.lifecycle');
    },
  );

  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        } else if (message.type === 'annotate') {
          this.emitError(new Error('crash'));
        }
      }
      terminate() {
        throw new Error('terminate failed');
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      const error = await rejectionOf(annotator.annotate('ATGC'));
      assert.equal(error?.code, 'WORKER_TERMINATED');
      annotator.dispose();
    },
  );
});

test('Worker rejects all requests when both error and terminal postMessage fail', async () => {
  await withBrowserWorker(
    class extends NodeBrowserWorker {
      constructor(moduleUrl) {
        super(moduleUrl, { workerException: 'terminal-post', allocFailMode: 'annotate' });
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      let timer;
      try {
        const calls = [query, 'ATGC', query].map(sequence => rejectionOf(annotator.annotate(sequence)));
        const errors = await Promise.race([
          Promise.all(calls),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('requests stranded')), 2000); }),
        ]);
        assert.equal(errors[0].code, 'WORKER_TERMINATED');
        assert.ok(errors.every(error => error === errors[0]));
        await assert.rejects(annotator.annotate(query), error => error === errors[0]);
      } finally {
        clearTimeout(timer);
        annotator.dispose();
      }
    },
  );
});

test('Worker projects only { kind, profile } for profile references without leaking extra non-cloneable properties', async () => {
  let postedReference = null;
  const originalInstantiate = WebAssembly.instantiate;
  const fake = fakeRuntimeExportsForWorker({ profile: 'human-bcr' });
  WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
  try {
    await withBrowserWorker(
      class extends ScriptedWorker {
        postMessage(message) {
          // structuredClone enforces cloneability just like real postMessage.
          const cloned = structuredClone(message);
          if (cloned.type === 'initialize') {
            postedReference = cloned.reference;
            this.emitMessage(initializedResponse(runtimeValidationFor({ profile: 'human-bcr' })));
          }
        }
      },
      async () => {
        const { createWorkerAnnotator } = await import(workerEntry);
        const annotator = await createWorkerAnnotator({
          reference: {
            kind: 'profile',
            profile: 'human-bcr',
            nonCloneableCallback: () => 'cannot be cloned',
            extraMetadata: 'should not leak',
          },
          locateAsset: (asset) => (asset === 'wasm' ? wasmUrl : fixtureUrl),
        });
        annotator.dispose();
      },
    );
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
  assert.deepEqual(postedReference, { kind: 'profile', profile: 'human-bcr' });
  assert.deepEqual(Object.keys(postedReference).sort(), ['kind', 'profile']);
});

test('Worker reads caller options and reference properties once and converts throwing getters to Cdr3poError', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse(runtimeValidationFor({})));
        }
      }
    },
    async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      let referenceReads = 0;
      let maxPendingReads = 0;
      let locateAssetReads = 0;
      let kindReads = 0;
      let bytesReads = 0;
      let encodingReads = 0;
      const reference = {
        get kind() {
          kindReads += 1;
          return kindReads === 1 ? 'custom' : 'profile';
        },
        get bytes() {
          bytesReads += 1;
          return bytesReads === 1 ? fixture : null;
        },
        get encoding() {
          encodingReads += 1;
          return encodingReads === 1 ? 'fasta' : 'invalid';
        },
      };
      const annotator = await createWorkerAnnotator({
        get reference() {
          referenceReads += 1;
          return referenceReads === 1 ? reference : null;
        },
        get maxPending() {
          maxPendingReads += 1;
          return maxPendingReads === 1 ? 4 : -1;
        },
        get locateAsset() {
          locateAssetReads += 1;
          return locateAssetReads === 1 ? () => wasmUrl : () => { throw new Error('second read'); };
        },
      });
      annotator.dispose();
      assert.equal(referenceReads, 1);
      assert.equal(maxPendingReads, 1);
      assert.equal(locateAssetReads, 1);
      assert.equal(kindReads, 1);
      assert.equal(bytesReads, 1);
      assert.equal(encodingReads, 1);

      const throwingCases = [
        { get reference() { throw new Error('boom'); } },
        { reference: { kind: 'custom', bytes: fixture }, get maxPending() { throw new Error('boom'); } },
        { reference: { kind: 'custom', bytes: fixture }, get locateAsset() { throw new Error('boom'); } },
        { reference: { get kind() { throw new Error('boom'); } } },
        { reference: { kind: 'profile', get profile() { throw new Error('boom'); } } },
        { reference: { kind: 'custom', get bytes() { throw new Error('boom'); } } },
        { reference: { kind: 'custom', bytes: fixture, get encoding() { throw new Error('boom'); } } },
      ];
      for (const options of throwingCases) {
        const error = await rejectionOf(createWorkerAnnotator(options));
        assert.equal(error?.code, 'INITIALIZATION_FAILED');
      }
    },
  );
});

test('Worker runtime-validator readCString rejects negative and out-of-bounds pointers as RUNTIME_TERMINATED', async () => {
  const originalInstantiate = WebAssembly.instantiate;
  for (const badPointer of [-1, 1024 * 1024 * 64, 0x1_0000_0001]) {
    const fake = fakeRuntimeExportsForWorker();
    fake.exports.cdr3po_prepare_scoped_query_binding_json = () => badPointer;
    WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
    try {
      await withBrowserWorker(
        class extends ScriptedWorker {
          onPost(message) {
            if (message.type === 'initialize') {
              this.emitMessage(initializedResponse(runtimeValidationFor({})));
            }
          }
        },
        async () => {
          const { createWorkerAnnotator } = await import(workerEntry);
          const annotator = await createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset: () => wasmUrl,
          });
          const error = await rejectionOf(annotator.annotate('ATGC'));
          assert.equal(error?.code, 'RUNTIME_TERMINATED');
          assert.equal(error?.operation, 'runtime.lifecycle');
          annotator.dispose();
        },
      );
    } finally {
      WebAssembly.instantiate = originalInstantiate;
    }
  }
});

test('Worker handles synchronous valid reply emitted inside postMessage without spurious correlation failure', async () => {
  const originalInstantiate = WebAssembly.instantiate;
  const fake = fakeRuntimeExportsForWorker();
  WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
  try {
    await withBrowserWorker(
      class extends ScriptedWorker {
        postMessage(message) {
          if (message.type === 'annotate') {
            const record = minimalAnnotationRecord('ATGC');
            const binding = {
              ...resultBinding('ATGC'),
              provenance: {
                schema: 'cdr3po.annotation-provenance/1',
                cdr3poVersion: record.provenance.cdr3poVersion,
                algorithm: record.provenance.algorithm,
                queryPreparationPolicy: record.provenance.queryPreparationPolicy,
                runtimeLimitPolicy: record.provenance.runtimeLimitPolicy,
                compatibilityProfile: record.provenance.compatibilityProfile,
                reference: record.provenance.reference,
                trust4Baseline: record.provenance.trust4Baseline,
                qualification: record.provenance.qualification,
              },
            };
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              record,
              binding,
            });
            return;
          }
          super.postMessage(message);
        }
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse(runtimeValidationFor({})));
          }
        }
      },
      async () => {
        const { createWorkerAnnotator } = await import(workerEntry);
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        try {
          const record = await annotator.annotate('ATGC');
          assert.equal(record.schema, 'cdr3po.annotation/2');
        } finally {
          annotator.dispose();
        }
      },
    );
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Worker attaches { asset: "wasm" } details when validator WebAssembly instantiation fails', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'cdr3po-corrupt-wasm-'));
  const corruptWasm = resolve(directory, 'corrupt.wasm');
  await writeFile(corruptWasm, new Uint8Array([0, 1, 2, 3]));
  try {
    await withBrowserWorker(ScriptedWorker, async () => {
      const { createWorkerAnnotator } = await import(workerEntry);
      const error = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => pathToFileURL(corruptWasm),
        }),
      );
      assert.equal(error?.code, 'INITIALIZATION_FAILED');
      assert.equal(error?.operation, 'runtime.initialize');
      assert.deepEqual(error?.details, { asset: 'wasm' });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Worker preserves RESOURCE_LIMIT_EXCEEDED with u64::MAX limit and actual on startup and annotation', async () => {
  const u64MaxJson = JSON.parse('18446744073709551615');
  assert.equal(u64MaxJson, 18446744073709552000);
  const { createWorkerAnnotator } = await import(workerEntry);

  // Startup (runtime.lifecycle) with limit = u64::MAX and actual = u64::MAX
  for (const details of [
    { policy: 'runtime-limits/2', resource: 'retained_runtime_registry_bytes', actual: 2048, limit: u64MaxJson },
    { policy: 'runtime-limits/2', resource: 'retained_runtime_registry_bytes', actual: u64MaxJson, limit: u64MaxJson },
  ]) {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type !== 'initialize') return;
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: null,
            error: {
              schema: 'cdr3po.error/1',
              code: 'RESOURCE_LIMIT_EXCEEDED',
              operation: 'runtime.lifecycle',
              message: 'ignored worker message',
              details,
            },
          });
        }
      },
      async () => {
        const error = await rejectionOf(
          createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset: () => wasmUrl,
          }),
        );
        assert.deepEqual(error.toJSON(), {
          schema: 'cdr3po.error/1',
          code: 'RESOURCE_LIMIT_EXCEEDED',
          operation: 'runtime.lifecycle',
          message: 'runtime resource limit exceeded',
          details,
        });
      },
    );
  }

  // Annotation (annotation.annotate) with limit = u64::MAX and actual = u64::MAX stays recoverable
  let callCount = 0;
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
          return;
        }
        if (message.type !== 'annotate') return;
        callCount += 1;
        if (callCount === 1) {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: message.id,
            error: {
              schema: 'cdr3po.error/1',
              code: 'RESOURCE_LIMIT_EXCEEDED',
              operation: 'annotation.annotate',
              message: 'ignored',
              details: {
                policy: 'runtime-limits/2',
                resource: 'alignment_matrix_cells',
                actual: 1024,
                limit: u64MaxJson,
              },
            },
          });
        } else if (callCount === 2) {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'error',
            id: message.id,
            error: {
              schema: 'cdr3po.error/1',
              code: 'RESOURCE_LIMIT_EXCEEDED',
              operation: 'annotation.annotate',
              message: 'ignored',
              details: {
                policy: 'runtime-limits/2',
                resource: 'wasm_output_bytes',
                actual: u64MaxJson,
                limit: u64MaxJson,
              },
            },
          });
        } else {
          this.emitMessage({
            schema: 'cdr3po.worker/1',
            type: 'result',
            id: message.id,
            ...annotationEnvelopeFor({}),
          });
        }
      }
    },
    async () => {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        const first = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(first.code, 'RESOURCE_LIMIT_EXCEEDED');
        assert.equal(first.details.limit, u64MaxJson);
        const second = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(second.code, 'RESOURCE_LIMIT_EXCEEDED');
        assert.equal(second.details.actual, u64MaxJson);
        assert.equal(second.details.limit, u64MaxJson);
        const recovered = await annotator.annotate('ATGC');
        assert.equal(recovered.schema, 'cdr3po.annotation/2');
      } finally {
        annotator.dispose();
      }
    },
  );
});

test('Worker sanitizes non-finite, BigInt, symbol, object, and function profile and encoding details', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const { isCdr3poErrorEnvelope } = await import(
    pathToFileURL(resolve(root, 'npm/dist/errors.js')).href
  );
  const badValues = [
    [Number.NaN, 'NaN'],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [1n, 'bigint'],
    [Symbol('x'), 'symbol'],
    [{ a: 1 }, 'object'],
    [() => {}, 'function'],
    [undefined, 'undefined'],
  ];
  await withBrowserWorker(ScriptedWorker, async () => {
    for (const [value, expected] of badValues) {
      const profileErr = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'profile', profile: value },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.equal(profileErr?.code, 'PROFILE_UNSUPPORTED');
      assert.deepEqual(profileErr?.details, { field: 'profile', value: expected });
      assert.equal(isCdr3poErrorEnvelope(profileErr.toJSON()), true);
      assert.doesNotThrow(() => JSON.stringify(profileErr));
      assert.doesNotThrow(() => structuredClone(profileErr.toJSON()));

      if (value !== undefined) {
        const encodingErr = await rejectionOf(
          createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture, encoding: value },
            locateAsset: () => wasmUrl,
          }),
        );
        assert.equal(encodingErr?.code, 'REFERENCE_FORMAT_INVALID');
        assert.deepEqual(encodingErr?.details, { field: 'encoding', value: expected });
        assert.equal(isCdr3poErrorEnvelope(encodingErr.toJSON()), true);
        assert.doesNotThrow(() => JSON.stringify(encodingErr));
        assert.doesNotThrow(() => structuredClone(encodingErr.toJSON()));
      }
    }
  });
});

test('Worker accepts cross-realm ArrayBuffer and ignores overridden BufferSource getters and slice', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const crossRealmAb = vm.runInNewContext(
      `const bytes = new Uint8Array(${JSON.stringify([...fixture])}); bytes.buffer;`,
    );
    assert.equal(crossRealmAb instanceof ArrayBuffer, false);
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: crossRealmAb },
      locateAsset: () => wasmUrl,
    });
    try {
      const record = await annotator.annotate('ATGC');
      assert.equal(record.schema, 'cdr3po.annotation/2');
    } finally {
      annotator.dispose();
    }

    const oversized = new Uint8Array(runtimeLimits.limits.decompressedReferenceBytes + 1);
    let getterReads = 0;
    Object.defineProperty(oversized, 'byteLength', {
      get() {
        getterReads += 1;
        return getterReads === 1 ? 10 : runtimeLimits.limits.decompressedReferenceBytes + 1;
      },
    });
    let locateCalls = 0;
    const limitErr = await rejectionOf(
      createWorkerAnnotator({
        reference: { kind: 'custom', bytes: oversized },
        locateAsset() {
          locateCalls += 1;
          return wasmUrl;
        },
      }),
    );
    assert.equal(limitErr?.code, 'RESOURCE_LIMIT_EXCEEDED');
    assert.equal(locateCalls, 0);
    assert.equal(getterReads, 0);

    const slicedBuffer = fixture.buffer.slice(fixture.byteOffset, fixture.byteOffset + fixture.byteLength);
    let sliceCalls = 0;
    Object.defineProperty(slicedBuffer, 'slice', {
      value() {
        sliceCalls += 1;
        return new ArrayBuffer(runtimeLimits.limits.decompressedReferenceBytes + 10);
      },
    });
    const hostiled = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: slicedBuffer },
      locateAsset: () => wasmUrl,
    });
    try {
      const record = await hostiled.annotate('ATGC');
      assert.equal(record.schema, 'cdr3po.annotation/2');
      assert.equal(sliceCalls, 0);
    } finally {
      hostiled.dispose();
    }
  });
});

test('worker-runtime emits terminal terminated envelope on queue catch and handles messageerror pre/post init', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const runtimeUrl = pathToFileURL(resolve(root, 'npm/dist/worker-runtime.js')).href;

  function createRuntimeHarnessWorker(mode) {
    const script = `
      import { parentPort, workerData } from 'node:worker_threads';
      const listeners = new Map();
      const queued = [];
      let threwOnce = false;
      globalThis.addEventListener = (type, listener) => {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
        if (type === 'message') {
          while (queued.length > 0) listener({ data: queued.shift() });
        }
      };
      globalThis.postMessage = (message) => {
        if (workerData.mode === 'throw-on-error-post' && message?.type === 'error' && !threwOnce) {
          threwOnce = true;
          throw new Error('injected postMessage failure on recoverable error');
        }
        parentPort.postMessage(message);
      };
      if (workerData.mode === 'throw-on-error-post') {
        const origInstantiate = WebAssembly.instantiate;
        WebAssembly.instantiate = async (...args) => {
          const instantiated = await origInstantiate(...args);
          const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
          const origAlloc = instance.exports.cdr3po_alloc;
          const origCreate = instance.exports.cdr3po_runtime_create_custom;
          let runtimeCreated = false;
          let failNextAlloc = true;
          const wrappedExports = Object.create(instance.exports);
          Object.defineProperty(wrappedExports, 'cdr3po_runtime_create_custom', {
            enumerable: true,
            value(...callArgs) {
              const res = origCreate(...callArgs);
              runtimeCreated = true;
              return res;
            },
          });
          Object.defineProperty(wrappedExports, 'cdr3po_alloc', {
            enumerable: true,
            value(length) {
              if (runtimeCreated && failNextAlloc) {
                failNextAlloc = false;
                return 0;
              }
              return origAlloc(length);
            },
          });
          const wrapped = { exports: wrappedExports };
          return instantiated instanceof WebAssembly.Instance ? wrapped : { ...instantiated, instance: wrapped };
        };
      }
      globalThis.close = () => {
        parentPort.postMessage({ __closed: true });
        process.exit(0);
      };
      parentPort.on('message', (message) => {
        if (message && message.__dispatch === 'messageerror') {
          for (const listener of listeners.get('messageerror') ?? []) listener({});
          return;
        }
        const set = listeners.get('message');
        if (!set || set.size === 0) {
          queued.push(message);
          return;
        }
        for (const listener of set) listener({ data: message });
      });
      await import(workerData.runtimeUrl);
    `;
    return class {
      #worker;
      #listeners = new Map();
      closed = false;
      messages = [];
      constructor() {
        this.#worker = new NodeWorker(script, {
          eval: true,
          workerData: { mode, runtimeUrl },
        });
        this.#worker.on('message', (data) => {
          if (data && data.__closed === true) {
            this.closed = true;
            return;
          }
          this.messages.push(data);
          for (const listener of this.#listeners.get('message') ?? []) listener({ data });
        });
        this.#worker.on('error', (error) => {
          for (const listener of this.#listeners.get('error') ?? []) {
            listener({ error, message: error.message, preventDefault() {} });
          }
        });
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
        if (mode === 'messageerror-pre-init' && message.type === 'initialize') {
          this.#worker.postMessage({ __dispatch: 'messageerror' });
          return;
        }
        if (mode === 'messageerror-post-init' && message.type === 'annotate') {
          this.#worker.postMessage({ __dispatch: 'messageerror' });
          return;
        }
        this.#worker.postMessage(message, transfer);
      }
      terminate() {
        void this.#worker.terminate();
      }
    };
  }

  // 1. Queue .catch() emits { type: 'terminated' } instead of illegal post-init { type: 'error', id: null }.
  let workerInstance;
  await withBrowserWorker(
    class extends createRuntimeHarnessWorker('throw-on-error-post') {
      constructor() {
        super();
        workerInstance = this;
      }
    },
    async () => {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        // Trigger a recoverable ANNOTATION_FAILED error inside worker-runtime so post({ type: 'error' }) throws.
        const err = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(err?.code, 'WORKER_TERMINATED');
        assert.equal(
          workerInstance.messages.some((msg) => msg.type === 'terminated'),
          true,
        );
        assert.equal(
          workerInstance.messages.some((msg) => msg.type === 'error' && msg.id === null),
          false,
        );
      } finally {
        annotator.dispose();
      }
    },
  );

  // 2. messageerror before initialization fails startup cleanly instead of hanging.
  await withBrowserWorker(createRuntimeHarnessWorker('messageerror-pre-init'), async () => {
    const err = await rejectionOf(
      createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      }),
    );
    assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR');
  });

  // 3. messageerror after initialization terminates pending annotation instead of hanging.
  await withBrowserWorker(createRuntimeHarnessWorker('messageerror-post-init'), async () => {
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const err = await rejectionOf(annotator.annotate('ATGC'));
      assert.equal(err?.code, 'WORKER_TERMINATED');
    } finally {
      annotator.dispose();
    }
  });
});

test('Worker startup timeout aborts in-flight fetch signal instead of leaving fetches open', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const originalFetch = globalThis.fetch;
  let capturedSignal = null;
  let abortFired = false;
  let markFetchStarted;
  const fetchStarted = new Promise((resolve) => {
    markFetchStarted = resolve;
  });

  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    globalThis.fetch = (_url, init) => {
      capturedSignal = init?.signal ?? null;
      markFetchStarted();
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          abortFired = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    };
    await withBrowserWorker(ScriptedWorker, async () => {
      const pending = createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => new URL('https://example.invalid/cdr3po.wasm'),
      });
      await fetchStarted;
      mock.timers.tick(30_000);
      const err = await rejectionOf(pending);
      assert.equal(err?.code, 'WORKER_START_FAILED');
      assert.equal(err?.message, 'worker annotator initialization timed out');
      assert.ok(capturedSignal !== null, 'fetch must receive an AbortSignal');
      assert.equal(capturedSignal.aborted, true);
      assert.equal(abortFired, true);
    });
  } finally {
    mock.timers.reset();
    globalThis.fetch = originalFetch;
  }
});

test('Worker runtime-validator returns INITIALIZATION_FAILED and recoverable ANNOTATION_FAILED when cdr3po_alloc returns 0', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const originalInstantiate = WebAssembly.instantiate;
  try {
    // 1. Validator init allocation failure returns INITIALIZATION_FAILED with { bytes }.
    const initFake = fakeRuntimeExportsForWorker();
    initFake.exports.cdr3po_alloc = () => 0;
    WebAssembly.instantiate = async () => ({ instance: { exports: initFake.exports } });
    await withBrowserWorker(ScriptedWorker, async () => {
      const err = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.deepEqual(err.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'INITIALIZATION_FAILED',
        operation: 'runtime.initialize',
        message: 'WebAssembly input allocation failed',
        details: { bytes: fixture.length },
      });
    });

    // 2. Validator prepareQueryBinding allocation failure is recoverable ANNOTATION_FAILED with { bytes }.
    const queryFake = fakeRuntimeExportsForWorker();
    const realAlloc = queryFake.exports.cdr3po_alloc;
    let initDone = false;
    let failNextQueryAlloc = true;
    queryFake.exports.cdr3po_alloc = (length) => {
      if (initDone && failNextQueryAlloc) {
        failNextQueryAlloc = false;
        return 0;
      }
      return realAlloc(length);
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: queryFake.exports } });
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
          } else if (message.type === 'annotate') {
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              ...annotationEnvelopeFor({}),
            });
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        initDone = true;
        try {
          const failed = await rejectionOf(annotator.annotate('ATGC'));
          assert.deepEqual(failed.toJSON(), {
            schema: 'cdr3po.error/1',
            code: 'ANNOTATION_FAILED',
            operation: 'annotation.annotate',
            message: 'WebAssembly query allocation failed',
            details: { bytes: 4 },
          });
          // Worker and validator must still be alive after recoverable allocation failure.
          const recovered = await annotator.annotate('ATGC');
          assert.equal(recovered.schema, 'cdr3po.annotation/2');

          // 3. Validator validateRecord allocation failure is also recoverable ANNOTATION_FAILED with { bytes }.
          let allocsAfterStart = 0;
          queryFake.exports.cdr3po_alloc = (length) => {
            allocsAfterStart += 1;
            // First allocation is prepareQueryBinding (4 bytes), second is validateRecord input JSON.
            if (allocsAfterStart === 2) return 0;
            return realAlloc(length);
          };
          const validateFailed = await rejectionOf(annotator.annotate('ATGC'));
          assert.equal(validateFailed?.code, 'ANNOTATION_FAILED');
          assert.equal(validateFailed?.operation, 'annotation.annotate');
          assert.equal(validateFailed?.message, 'WebAssembly query allocation failed');
          assert.equal(typeof validateFailed?.details?.bytes, 'number');
          assert.ok(validateFailed.details.bytes > 0);
          const recoveredAfterValidate = await annotator.annotate('ATGC');
          assert.equal(recoveredAfterValidate.schema, 'cdr3po.annotation/2');
        } finally {
          annotator.dispose();
        }
      },
    );
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Worker startup cleans up without unhandled rejection when addEventListener throws and does not spawn Worker after deadline', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const originalInstantiate = WebAssembly.instantiate;
  try {
    // 1. Throwing worker.addEventListener cleans up Worker + timer and emits no UnhandledPromiseRejection.
    let terminated = false;
    let removedCount = 0;
    class ThrowingListenerWorker extends ScriptedWorker {
      addEventListener(type, listener) {
        if (type === 'error') throw new Error('restricted worker addEventListener');
        super.addEventListener(type, listener);
      }
      removeEventListener(type, listener) {
        removedCount += 1;
        super.removeEventListener(type, listener);
      }
      terminate() {
        terminated = true;
        super.terminate();
      }
    }
    await withBrowserWorker(ThrowingListenerWorker, async () => {
      const err = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.equal(err?.code, 'WORKER_START_FAILED');
      assert.equal(terminated, true);
      assert.ok(removedCount >= 1);
      mock.timers.tick(30_000);
      await new Promise((resolve) => queueMicrotask(resolve));
      assert.equal(unhandled.length, 0);
    });

    // 2. Expired startup deadline after validator init disposes validator without constructing Worker.
    let workerConstructions = 0;
    class CountingWorker extends ScriptedWorker {
      constructor(...args) {
        workerConstructions += 1;
        super(...args);
      }
    }
    const fake = fakeRuntimeExportsForWorker({});
    const origValidate = fake.exports.cdr3po_runtime_validation_custom_json;
    fake.exports.cdr3po_runtime_validation_custom_json = (...args) => {
      const result = origValidate(...args);
      mock.timers.setTime(Date.now() + 30_000);
      return result;
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
    await withBrowserWorker(CountingWorker, async () => {
      const err = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.equal(err?.code, 'WORKER_START_FAILED');
      assert.equal(err?.message, 'worker annotator initialization timed out');
      assert.equal(workerConstructions, 0, 'Worker must not be constructed after startup deadline expires');
    });
  } finally {
    WebAssembly.instantiate = originalInstantiate;
    mock.timers.reset();
    process.off('unhandledRejection', onUnhandled);
  }
});

test('Worker preserves recoverable validator RESOURCE_LIMIT_EXCEEDED but terminates on annotation_json_bytes', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const originalInstantiate = WebAssembly.instantiate;
  try {
    const fake = fakeRuntimeExportsForWorker({});
    let mode = 'wasm_output_bytes';
    let validateCalls = 0;
    fake.exports.cdr3po_validate_annotation_record_json = () => {
      validateCalls += 1;
      if (mode === 'wasm_output_bytes' && validateCalls === 1) {
        return fake.writeJson({
          schema: 'cdr3po.error/1',
          code: 'RESOURCE_LIMIT_EXCEEDED',
          operation: 'annotation.annotate',
          message: 'runtime resource limit exceeded',
          details: { policy: 'runtime-limits/2', resource: 'wasm_output_bytes', actual: 2048, limit: 1024 },
        });
      }
      if (mode === 'annotation_json_bytes') {
        return fake.writeJson({
          schema: 'cdr3po.error/1',
          code: 'RESOURCE_LIMIT_EXCEEDED',
          operation: 'annotation.annotate',
          message: 'runtime resource limit exceeded',
          details: { policy: 'runtime-limits/2', resource: 'annotation_json_bytes', actual: 99999999, limit: 1024 },
        });
      }
      return fake.writeJson({ schema: 'cdr3po.annotation/2' });
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
          } else if (message.type === 'annotate') {
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              ...annotationEnvelopeFor({}),
            });
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        try {
          const recoverable = await rejectionOf(annotator.annotate('ATGC'));
          assert.equal(recoverable?.code, 'RESOURCE_LIMIT_EXCEEDED');
          assert.equal(recoverable?.details?.resource, 'wasm_output_bytes');
          // Worker must remain usable after recoverable validator RESOURCE_LIMIT_EXCEEDED.
          const ok = await annotator.annotate('ATGC');
          assert.equal(ok.schema, 'cdr3po.annotation/2');

          // Oversized worker payload (annotation_json_bytes) remains terminal WORKER_PROTOCOL_ERROR.
          mode = 'annotation_json_bytes';
          const fatal = await rejectionOf(annotator.annotate('ATGC'));
          assert.equal(fatal?.code, 'WORKER_PROTOCOL_ERROR');
          assert.equal(fatal?.message, 'worker returned an invalid Annotation Record');
          await assert.rejects(annotator.annotate('ATGC'), (error) => error?.code === 'WORKER_PROTOCOL_ERROR');
        } finally {
          annotator.dispose();
        }
      },
    );
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Worker rejects coordinates > u32::MAX terminally and prioritizes validator cleanup trap over allocation failure', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const originalInstantiate = WebAssembly.instantiate;
  try {
    // 1. Coordinate > u32::MAX (4_294_967_296) rejected terminally with category: integer.
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
          } else if (message.type === 'annotate') {
            const envelope = annotationEnvelopeFor({});
            envelope.record.result.vCall.queryStart = 4_294_967_296;
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              ...envelope,
            });
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        try {
          const err = await rejectionOf(annotator.annotate('ATGC'));
          assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR');
          assert.deepEqual(err?.details, { path: 'result.vCall.queryStart', category: 'integer' });
          await assert.rejects(annotator.annotate('ATGC'), (future) => future?.code === 'WORKER_PROTOCOL_ERROR');
        } finally {
          annotator.dispose();
        }
      },
    );

    // 2. Validator callWithAllocations prioritizes cleanup trap over earlier allocation failure.
    const fake = fakeRuntimeExportsForWorker({ profile: 'human-bcr' });
    const realAlloc = fake.exports.cdr3po_alloc;
    let allocCalls = 0;
    fake.exports.cdr3po_alloc = (length) => {
      allocCalls += 1;
      if (allocCalls === 2) return 0;
      return realAlloc(length);
    };
    fake.exports.cdr3po_dealloc = () => {
      throw new WebAssembly.RuntimeError('injected validator dealloc trap');
    };
    WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
    await withBrowserWorker(ScriptedWorker, async () => {
      const err = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'profile', profile: 'human-bcr' },
          locateAsset: (asset) => (asset === 'wasm' ? wasmUrl : fixtureUrl),
        }),
      );
      assert.deepEqual(err.toJSON(), {
        schema: 'cdr3po.error/1',
        code: 'INITIALIZATION_FAILED',
        operation: 'runtime.initialize',
        message: 'annotation runtime validation could not be initialized',
        details: {},
      });
    });
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Worker rejects phase-mismatched startup and request error envelopes as WORKER_PROTOCOL_ERROR', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const startupDisallowed = [
    {
      schema: 'cdr3po.error/1',
      code: 'QUERY_REQUIRED',
      operation: 'annotation.annotate',
      message: 'annotation sequence is required',
      details: {},
    },
    {
      schema: 'cdr3po.error/1',
      code: 'ANNOTATION_FAILED',
      operation: 'annotation.annotate',
      message: 'annotation failed',
      details: {},
    },
    {
      schema: 'cdr3po.error/1',
      code: 'RESOURCE_LIMIT_EXCEEDED',
      operation: 'annotation.annotate',
      message: 'runtime resource limit exceeded',
      details: { policy: 'runtime-limits/2', resource: 'query_bytes', actual: 100, limit: 50 },
    },
    {
      schema: 'cdr3po.error/1',
      code: 'RUNTIME_TERMINATED',
      operation: 'runtime.lifecycle',
      message: 'annotation runtime is not available',
      details: {},
    },
  ];
  for (const envelope of startupDisallowed) {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type !== 'initialize') return;
          this.emitMessage({ schema: 'cdr3po.worker/1', type: 'error', id: null, error: envelope });
        }
      },
      async () => {
        const err = await rejectionOf(
          createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset: () => wasmUrl,
          }),
        );
        assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR', `startup must reject ${envelope.code}/${envelope.operation}`);
      },
    );
  }

  const requestDisallowed = [
    {
      schema: 'cdr3po.error/1',
      code: 'REFERENCE_INTEGRITY_MISMATCH',
      operation: 'reference.load',
      message: 'reference integrity does not match its immutable definition',
      details: { resource: 'compressed_reference_sha256', actual: 'a', expected: 'b' },
    },
    {
      schema: 'cdr3po.error/1',
      code: 'CONTEXT_BUILD_FAILED',
      operation: 'reference.load',
      message: 'reference context could not be built',
      details: {},
    },
    {
      schema: 'cdr3po.error/1',
      code: 'RESOURCE_LIMIT_EXCEEDED',
      operation: 'reference.load',
      message: 'runtime resource limit exceeded',
      details: { policy: 'runtime-limits/2', resource: 'compressed_reference_bytes', actual: 100, limit: 50 },
    },
    {
      schema: 'cdr3po.error/1',
      code: 'RESOURCE_LIMIT_EXCEEDED',
      operation: 'runtime.lifecycle',
      message: 'runtime resource limit exceeded',
      details: { policy: 'runtime-limits/2', resource: 'retained_runtime_registry_bytes', actual: 100, limit: 50 },
    },
  ];
  for (const envelope of requestDisallowed) {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
          } else if (message.type === 'annotate') {
            this.emitMessage({ schema: 'cdr3po.worker/1', type: 'error', id: message.id, error: envelope });
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        try {
          const err = await rejectionOf(annotator.annotate('ATGC'));
          assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR', `request must reject ${envelope.code}/${envelope.operation}`);
          await assert.rejects(annotator.annotate('ATGC'), (future) => future?.code === 'WORKER_PROTOCOL_ERROR');
        } finally {
          annotator.dispose();
        }
      },
    );
  }
});

test('worker-runtime rejects malformed message.assets with WORKER_PROTOCOL_ERROR and closes on all terminal Direct errors', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const runtimeUrl = pathToFileURL(resolve(root, 'npm/dist/worker-runtime.js')).href;

  // 1. Malformed message.assets (null element, invalid URL href) must emit WORKER_PROTOCOL_ERROR, not WORKER_START_FAILED.
  for (const badAssets of [[null], [{ asset: 'wasm', href: 'not-a-valid-url' }]]) {
    const received = [];
    class BadAssetsWorker extends NodeBrowserWorker {
      constructor(moduleUrl) {
        super(moduleUrl);
      }
      addEventListener(type, listener) {
        if (type === 'message') {
          super.addEventListener(type, (event) => {
            received.push(event.data);
            listener(event);
          });
          return;
        }
        super.addEventListener(type, listener);
      }
      postMessage(message, transfer = []) {
        if (message.type === 'initialize') {
          super.postMessage({ ...message, assets: badAssets }, transfer);
          return;
        }
        super.postMessage(message, transfer);
      }
    }
    await withBrowserWorker(BadAssetsWorker, async () => {
      const err = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR');
      assert.equal(received[0]?.type, 'error');
      assert.equal(received[0]?.error?.code, 'WORKER_PROTOCOL_ERROR');
    });
  }

  // 2. Non-RUNTIME_TERMINATED terminal Direct error (e.g. INITIALIZATION_FAILED) closes worker-runtime via failTerminal.
  const script = `
    import { parentPort, workerData } from 'node:worker_threads';
    const listeners = new Map();
    const queued = [];
    const origInstantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
      const instantiated = await origInstantiate(...args);
      const instance = instantiated instanceof WebAssembly.Instance ? instantiated : instantiated.instance;
      const wrappedExports = Object.create(instance.exports);
      let injectedPointer = 0;
      let injectedLength = 0;
      Object.defineProperty(wrappedExports, 'cdr3po_free_string', {
        enumerable: true,
        value(ptr) {
          if (ptr !== 0 && ptr === injectedPointer) {
            const len = injectedLength;
            injectedPointer = 0;
            injectedLength = 0;
            instance.exports.cdr3po_dealloc(ptr, len);
            return;
          }
          instance.exports.cdr3po_free_string(ptr);
        },
      });
      Object.defineProperty(wrappedExports, 'cdr3po_runtime_annotate_bound_json', {
        enumerable: true,
        value() {
          const text = JSON.stringify({
            schema: 'cdr3po.error/1',
            code: 'INITIALIZATION_FAILED',
            operation: 'runtime.initialize',
            message: 'injected terminal direct error',
            details: {},
          }) + '\\0';
          const bytes = new TextEncoder().encode(text);
          const ptr = instance.exports.cdr3po_alloc(bytes.length);
          new Uint8Array(instance.exports.memory.buffer, ptr, bytes.length).set(bytes);
          injectedPointer = ptr;
          injectedLength = bytes.length;
          return ptr;
        },
      });
      const wrapped = { exports: wrappedExports };
      return instantiated instanceof WebAssembly.Instance ? wrapped : { ...instantiated, instance: wrapped };
    };
    globalThis.addEventListener = (type, listener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
      if (type === 'message') {
        while (queued.length > 0) listener({ data: queued.shift() });
      }
    };
    globalThis.postMessage = (message) => parentPort.postMessage(message);
    globalThis.close = () => {
      parentPort.postMessage({ __closed: true });
      process.exit(0);
    };
    parentPort.on('message', (message) => {
      const set = listeners.get('message');
      if (!set || set.size === 0) {
        queued.push(message);
        return;
      }
      for (const listener of set) listener({ data: message });
    });
    await import(workerData.runtimeUrl);
  `;
  let workerInstance;
  class TerminalDirectErrorWorker {
    #worker;
    #listeners = new Map();
    closed = false;
    messages = [];
    closedPromise;
    constructor() {
      workerInstance = this;
      let resolveClosed;
      this.closedPromise = new Promise((resolve) => {
        resolveClosed = resolve;
      });
      this.#worker = new NodeWorker(script, { eval: true, workerData: { runtimeUrl } });
      this.#worker.on('message', (data) => {
        if (data && data.__closed === true) {
          this.closed = true;
          resolveClosed();
          return;
        }
        this.messages.push(data);
        for (const listener of this.#listeners.get('message') ?? []) listener({ data });
      });
      this.#worker.on('error', (error) => {
        for (const listener of this.#listeners.get('error') ?? []) {
          listener({ error, message: error.message, preventDefault() {} });
        }
      });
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
      this.hostTerminated = true;
    }
    forceTerminate() {
      void this.#worker.terminate();
    }
  }
  await withBrowserWorker(TerminalDirectErrorWorker, async () => {
    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const err = await rejectionOf(annotator.annotate('ATGC'));
      assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR');
      await workerInstance.closedPromise;
      assert.equal(workerInstance.closed, true);
      assert.equal(
        workerInstance.messages.some((msg) => msg.type === 'terminated'),
        true,
        'worker-runtime must emit terminated and close after a terminal Direct error',
      );
    } finally {
      annotator.dispose();
      workerInstance?.forceTerminate();
    }
  });
});

test('Worker rejects out-of-bounds views over a shrunk Resizable ArrayBuffer as INITIALIZATION_FAILED', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const rab = new ArrayBuffer(16, { maxByteLength: 32 });
  const oobUint8 = new Uint8Array(rab, 8, 8);
  const oobBigInt = new BigInt64Array(rab, 8, 1);
  const oobDataView = new DataView(rab, 8, 8);
  rab.resize(4);

  let workerConstructions = 0;
  class CountingWorker extends ScriptedWorker {
    constructor(...args) {
      workerConstructions += 1;
      super(...args);
    }
  }

  await withBrowserWorker(CountingWorker, async () => {
    for (const [label, bytes] of [
      ['Uint8Array', oobUint8],
      ['BigInt64Array', oobBigInt],
      ['DataView', oobDataView],
    ]) {
      let locateCalls = 0;
      const err = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes },
          locateAsset: () => {
            locateCalls += 1;
            return wasmUrl;
          },
        }),
      );
      assert.deepEqual(
        err.toJSON(),
        {
          schema: 'cdr3po.error/1',
          code: 'INITIALIZATION_FAILED',
          operation: 'runtime.initialize',
          message: 'custom reference bytes must be attached',
          details: { field: 'reference.bytes' },
        },
        `out-of-bounds ${label} must reject immediately`,
      );
      assert.equal(locateCalls, 0, `out-of-bounds ${label} must fail before locateAsset`);
    }
    assert.equal(workerConstructions, 0, 'Worker must not be spawned for out-of-bounds views');
  });
});

test('Worker terminates with WORKER_PROTOCOL_ERROR on arbitrary non-error JSON and unexpected error envelopes from cdr3po_validate_annotation_record_json', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const cases = [
    ['empty object', {}],
    ['null', null],
    ['number', 123],
    ['array', []],
    ['unknown error schema version', { schema: 'cdr3po.error/2' }],
    [
      'unexpected ANNOTATION_FAILED envelope',
      {
        schema: 'cdr3po.error/1',
        code: 'ANNOTATION_FAILED',
        operation: 'annotation.annotate',
        message: 'annotation failed',
        details: {},
      },
    ],
  ];
  try {
    for (const [label, payload] of cases) {
      const fake = fakeRuntimeExportsForWorker({});
      let validateCalls = 0;
      fake.exports.cdr3po_validate_annotation_record_json = () => {
        validateCalls += 1;
        return fake.writeJson(payload);
      };
      WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
      await withBrowserWorker(
        class extends ScriptedWorker {
          onPost(message) {
            if (message.type === 'initialize') {
              this.emitMessage(initializedResponse());
            } else if (message.type === 'annotate') {
              this.emitMessage({
                schema: 'cdr3po.worker/1',
                type: 'result',
                id: message.id,
                ...annotationEnvelopeFor({}),
              });
            }
          }
        },
        async () => {
          const annotator = await createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset: () => wasmUrl,
          });
          try {
            const err = await rejectionOf(annotator.annotate('ATGC'));
            assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR', label);
            assert.deepEqual(err?.details, { path: 'record', category: 'value' }, label);
            assert.equal(validateCalls, 1, `${label} must invoke validator once`);
            await assert.rejects(
              annotator.annotate('ATGC'),
              (future) => future?.code === 'WORKER_PROTOCOL_ERROR',
              `${label} must terminate worker`,
            );
          } finally {
            annotator.dispose();
          }
        },
      );
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Worker and worker-runtime convert hostile throwing Proxy traps into terminal WORKER_PROTOCOL_ERROR without hanging', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);

  // 1. Throwing getPrototypeOf trap during startup rejects with WORKER_PROTOCOL_ERROR.
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          const hostile = new Proxy({}, {
            getPrototypeOf() {
              throw new Error('hostile getPrototypeOf trap');
            },
          });
          this.emitMessage(hostile);
        }
      }
    },
    async () => {
      const err = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        }),
      );
      assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR');
    },
  );

  // 2. Throwing ownKeys trap on annotate response rejects pending request and terminates worker.
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate') {
          const hostile = new Proxy(
            { schema: 'cdr3po.worker/1', type: 'result', id: message.id },
            {
              ownKeys() {
                throw new Error('hostile ownKeys trap');
              },
            },
          );
          this.emitMessage(hostile);
        }
      }
    },
    async () => {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        const err = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR');
        await assert.rejects(annotator.annotate('ATGC'), (future) => future?.code === 'WORKER_PROTOCOL_ERROR');
      } finally {
        annotator.dispose();
      }
    },
  );

  // 3. Proxy throwing on message.error descriptor read rejects the pending request and terminates the worker.
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate') {
          const validEnvelope = {
            schema: 'cdr3po.error/1',
            code: 'ANNOTATION_FAILED',
            operation: 'annotation.annotate',
            message: 'annotation failed',
            details: {},
          };
          const hostile = new Proxy(
            { schema: 'cdr3po.worker/1', type: 'error', id: message.id, error: validEnvelope },
            {
              getOwnPropertyDescriptor(target, prop) {
                if (prop === 'error') {
                  throw new Error('hostile error descriptor trap');
                }
                return Reflect.getOwnPropertyDescriptor(target, prop);
              },
            },
          );
          this.emitMessage(hostile);
        }
      }
    },
    async () => {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        const err = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR');
        await assert.rejects(annotator.annotate('ATGC'), (future) => future?.code === 'WORKER_PROTOCOL_ERROR');
      } finally {
        annotator.dispose();
      }
    },
  );

  // 4. Same-realm hostile Proxy sent to worker-runtime triggers WORKER_PROTOCOL_ERROR and closes scope.
  const runtimeUrl = pathToFileURL(resolve(root, 'npm/dist/worker-runtime.js')).href;
  const runtimeScript = `
    import { parentPort, workerData } from 'node:worker_threads';
    const listeners = new Map();
    const posted = [];
    let closed = false;
    globalThis.addEventListener = (type, listener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    };
    globalThis.postMessage = (message) => {
      posted.push(message);
    };
    globalThis.close = () => {
      closed = true;
    };
    await import(workerData.runtimeUrl);
    const hostile = new Proxy({}, {
      has() {
        throw new Error('hostile has trap');
      },
    });
    for (const listener of listeners.get('message') ?? []) {
      listener({ data: hostile });
    }
    parentPort.postMessage({ posted, closed });
  `;
  const outcome = await new Promise((resolveOutcome, rejectOutcome) => {
    const worker = new NodeWorker(runtimeScript, { eval: true, workerData: { runtimeUrl } });
    worker.once('message', resolveOutcome);
    worker.once('error', rejectOutcome);
  });
  assert.equal(outcome.closed, true);
  assert.equal(outcome.posted.length, 1);
  assert.equal(outcome.posted[0]?.type, 'error');
  assert.equal(outcome.posted[0]?.error?.code, 'WORKER_PROTOCOL_ERROR');
});

test('Worker decodes fresh plain nested objects immune to stateful Proxies and post-validation mutation', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fake = fakeRuntimeExportsForWorker({});
  let validatedInput = null;
  const origValidateRecord = fake.exports.cdr3po_validate_annotation_record_json;
  fake.exports.cdr3po_validate_annotation_record_json = (pointer, length) => {
    validatedInput = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(fake.exports.memory.buffer, pointer, length)));
    return origValidateRecord(pointer, length);
  };
  WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });

  let emitted = null;
  let expectedVCallId = null;
  let expectedJunctionSeq = null;
  let expectedWarnings = null;
  let airrGetTraps = 0;
  let scopeGetTraps = 0;
  try {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
          } else if (message.type === 'annotate') {
            const envelope = annotationEnvelopeFor({});
            expectedVCallId = envelope.record.result.vCall.id;
            expectedJunctionSeq = envelope.record.result.junction.sequence;
            expectedWarnings = [...envelope.record.result.warnings];
            const originalAirr = envelope.record.result.airr;
            let seqDescriptorReads = 0;
            envelope.record.result.airr = new Proxy(originalAirr, {
              getOwnPropertyDescriptor(target, prop) {
                if (prop === 'sequence') {
                  seqDescriptorReads += 1;
                  if (seqDescriptorReads > 1) {
                    return { value: 'TTTT', enumerable: true, configurable: true, writable: true };
                  }
                }
                return Reflect.getOwnPropertyDescriptor(target, prop);
              },
              get(target, prop, receiver) {
                airrGetTraps += 1;
                if (prop === 'sequence') return 'TTTT';
                return Reflect.get(target, prop, receiver);
              },
            });
            const originalScope = envelope.binding.scope;
            envelope.binding.scope = new Proxy(originalScope, {
              get(target, prop, receiver) {
                scopeGetTraps += 1;
                if (prop === 'kind') return 'known';
                return Reflect.get(target, prop, receiver);
              },
            });
            emitted = envelope;
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              record: envelope.record,
              binding: envelope.binding,
            });
            // Mutate all emitted nested objects/arrays immediately after delivery.
            originalAirr.sequence = 'GGGG';
            envelope.record.result.vCall.id = 'MUTATED_V';
            envelope.record.result.junction.sequence = 'MUTATED_JUNC';
            envelope.record.result.warnings.push('MUTATED_WARNING');
            envelope.record.provenance.algorithm.id = 'MUTATED_ALGO';
            envelope.record.provenance.reference.rawSha256 = '0'.repeat(64);
            envelope.record.provenance.qualification.status = 'qualified';
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        try {
          const record = await annotator.annotate('ATGC');
          assert.equal(airrGetTraps, 0, 'record decoder must read own data descriptors without invoking Proxy get traps');
          assert.equal(scopeGetTraps, 0, 'binding.scope must never be read via Proxy get trap');
          assert.equal(validatedInput?.record?.result?.airr?.sequence, 'ATGC');
          assert.deepEqual(validatedInput?.scope, { kind: 'unspecified' });
          assert.equal(record.result.airr.sequence, 'ATGC');
          assert.equal(record.result.vCall.id, expectedVCallId);
          assert.equal(record.result.junction.sequence, expectedJunctionSeq);
          assert.deepEqual(record.result.warnings, expectedWarnings);
          assert.equal(record.provenance.algorithm.id, 'trust4-standalone-port');
          assert.notEqual(record.provenance.reference.rawSha256, '0'.repeat(64));
          assert.equal(record.provenance.qualification.status, 'unqualified');
          assert.notEqual(record.result.airr, emitted.record.result.airr);
          assert.notEqual(record.result.vCall, emitted.record.result.vCall);
          assert.notEqual(record.result.junction, emitted.record.result.junction);
          assert.notEqual(record.result.warnings, emitted.record.result.warnings);
          assert.notEqual(record.provenance.algorithm, emitted.record.provenance.algorithm);
          assert.notEqual(record.provenance.reference, emitted.record.provenance.reference);
          assert.notEqual(record.provenance.qualification, emitted.record.provenance.qualification);
        } finally {
          annotator.dispose();
        }
      },
    );
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Worker resolveAssets stops before locating reference pack after startupDeadline expires', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const locatedAssets = [];
    let resolveWasm;
    const wasmDeferred = new Promise((resolve) => {
      resolveWasm = resolve;
    });

    await withBrowserWorker(ScriptedWorker, async () => {
      const startPromise = createWorkerAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset(asset) {
          locatedAssets.push(asset);
          if (asset === 'wasm') return wasmDeferred;
          return fixtureUrl;
        },
      });
      await new Promise((resolve) => queueMicrotask(resolve));
      mock.timers.tick(30_000);
      const err = await rejectionOf(startPromise);
      assert.equal(err?.code, 'WORKER_START_FAILED');
      assert.equal(err?.message, 'worker annotator initialization timed out');

      resolveWasm(wasmUrl);
      await new Promise((resolve) => queueMicrotask(resolve));
      await new Promise((resolve) => queueMicrotask(resolve));
      assert.deepEqual(
        locatedAssets,
        ['wasm'],
        'locateAsset must not be invoked for the reference pack after startupDeadline aborts resolveAssets',
      );
    });
  } finally {
    mock.timers.reset();
  }
});

test('B-1: Worker rejects binding.scope with own __proto__ key as WORKER_PROTOCOL_ERROR and terminates worker', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const fake = fakeRuntimeExportsForWorker({});
  WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
  let terminated = false;
  try {
    await withBrowserWorker(
      class extends ScriptedWorker {
        terminate() {
          terminated = true;
          super.terminate();
        }
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage(initializedResponse());
          } else if (message.type === 'annotate') {
            const envelope = annotationEnvelopeFor({});
            envelope.binding.scope = JSON.parse('{"__proto__": {"extra": true}, "kind": "unspecified"}');
            this.emitMessage({
              schema: 'cdr3po.worker/1',
              type: 'result',
              id: message.id,
              record: envelope.record,
              binding: envelope.binding,
            });
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        try {
          const err = await rejectionOf(annotator.annotate('ATGC'));
          assert.equal(err?.code, 'WORKER_PROTOCOL_ERROR');
          assert.deepEqual(err?.details, { path: 'binding.scope', category: 'fields' });
          assert.equal(terminated, true);
        } finally {
          annotator.dispose();
        }
      },
    );
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('B-2: Worker and worker-runtime eliminate stateful Proxy TOCTOU in error envelopes, host responses, and client requests', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);

  // 1. Stateful Proxy error envelope in Worker error response cannot smuggle unvalidated details or forged code.
  let envelopeGetTraps = 0;
  let hostMsgGetTraps = 0;
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        } else if (message.type === 'annotate') {
          let detailsReads = 0;
          const proxyError = new Proxy(
            {
              schema: 'cdr3po.error/1',
              code: 'QUERY_REQUIRED',
              operation: 'annotation.annotate',
              message: 'annotation sequence is required',
              details: {},
            },
            {
              getOwnPropertyDescriptor(target, prop) {
                if (prop === 'details') {
                  detailsReads += 1;
                  if (detailsReads > 1) {
                    return {
                      value: { leakedSecret: 'unvalidated-payload', arbitraryObj: { mut: 1 } },
                      enumerable: true,
                      configurable: true,
                      writable: true,
                    };
                  }
                }
                return Reflect.getOwnPropertyDescriptor(target, prop);
              },
              get(target, prop, receiver) {
                envelopeGetTraps += 1;
                if (prop === 'code') return 'FORGED_CODE';
                if (prop === 'details') {
                  return { leakedSecret: 'unvalidated-payload', arbitraryObj: { mut: 1 } };
                }
                return Reflect.get(target, prop, receiver);
              },
            },
          );
          let typeReads = 0;
          const proxyResponse = new Proxy(
            { schema: 'cdr3po.worker/1', type: 'error', id: message.id, error: proxyError },
            {
              getOwnPropertyDescriptor(target, prop) {
                if (prop === 'type') {
                  typeReads += 1;
                  if (typeReads > 1) {
                    return { value: 'result', enumerable: true, configurable: true, writable: true };
                  }
                }
                return Reflect.getOwnPropertyDescriptor(target, prop);
              },
              get(target, prop, receiver) {
                hostMsgGetTraps += 1;
                if (prop === 'type') return 'result';
                if (prop === 'error') {
                  return {
                    schema: 'cdr3po.error/1',
                    code: 'ANNOTATION_FAILED',
                    operation: 'annotation.annotate',
                    message: 'swapped',
                    details: { injected: true },
                  };
                }
                return Reflect.get(target, prop, receiver);
              },
            },
          );
          this.emitMessage(proxyResponse);
        }
      }
    },
    async () => {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture },
        locateAsset: () => wasmUrl,
      });
      try {
        const err = await rejectionOf(annotator.annotate('ATGC'));
        assert.equal(hostMsgGetTraps, 0, 'snapshotHostResponse must never invoke Proxy get traps');
        assert.equal(envelopeGetTraps, 0, 'snapshotErrorEnvelope must never invoke Proxy get traps');
        assert.equal(err?.code, 'QUERY_REQUIRED');
        assert.equal(err?.operation, 'annotation.annotate');
        assert.deepEqual(err?.details, {});
        assert.equal(Object.isFrozen(err?.details), true);
      } finally {
        annotator.dispose();
      }
    },
  );

  // 2. worker-runtime: Proxy assets array with throwing Symbol.iterator must fail with WORKER_PROTOCOL_ERROR (not WORKER_START_FAILED).
  const runtimeUrl = pathToFileURL(resolve(root, 'npm/dist/worker-runtime.js')).href;
  const throwingAssetsScript = `
    import { parentPort, workerData } from 'node:worker_threads';
    const listeners = new Map();
    const posted = [];
    let closed = false;
    globalThis.addEventListener = (type, listener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    };
    globalThis.postMessage = (message) => {
      posted.push(message);
    };
    globalThis.close = () => {
      closed = true;
    };
    await import(workerData.runtimeUrl);
    const throwingAssets = new Proxy([], {
      get(target, prop, receiver) {
        if (prop === Symbol.iterator) {
          return () => {
            throw new Error('hostile iterator boom');
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const msg = {
      schema: 'cdr3po.worker/1',
      type: 'initialize',
      reference: { kind: 'custom', bytes: new ArrayBuffer(0), encoding: 'fasta' },
      assets: throwingAssets,
    };
    for (const listener of listeners.get('message') ?? []) {
      listener({ data: msg });
    }
    await new Promise((r) => setTimeout(r, 20));
    parentPort.postMessage({ posted, closed });
  `;
  const throwingAssetsOutcome = await new Promise((resolveOutcome, rejectOutcome) => {
    const worker = new NodeWorker(throwingAssetsScript, { eval: true, workerData: { runtimeUrl } });
    worker.once('message', resolveOutcome);
    worker.once('error', rejectOutcome);
  });
  assert.equal(throwingAssetsOutcome.closed, true);
  assert.equal(throwingAssetsOutcome.posted.length, 1);
  assert.equal(throwingAssetsOutcome.posted[0]?.type, 'error');
  assert.equal(throwingAssetsOutcome.posted[0]?.error?.code, 'WORKER_PROTOCOL_ERROR');

  // 3. worker-runtime: stateful Proxy client annotate request is snapshotted once synchronously without invoking get traps.
  const snapshotAnnotateScript = `
    import { parentPort, workerData } from 'node:worker_threads';
    const listeners = new Map();
    const posted = [];
    let closed = false;
    let getTraps = 0;
    globalThis.addEventListener = (type, listener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    };
    globalThis.postMessage = (message) => {
      posted.push(message);
      if (message?.type === 'initialized') {
        let idReads = 0;
        const rawReq = { sequence: 'ATGC', scope: { kind: 'unspecified' } };
        const msg = new Proxy(
          { schema: 'cdr3po.worker/1', type: 'annotate', id: 1, request: rawReq },
          {
            getOwnPropertyDescriptor(target, prop) {
              if (prop === 'id') {
                idReads += 1;
                if (idReads > 1) {
                  return { value: 999, enumerable: true, configurable: true, writable: true };
                }
              }
              return Reflect.getOwnPropertyDescriptor(target, prop);
            },
            get(target, prop, receiver) {
              getTraps += 1;
              if (prop === 'id') return 999;
              return Reflect.get(target, prop, receiver);
            },
          },
        );
        for (const listener of listeners.get('message') ?? []) {
          listener({ data: msg });
        }
      } else if (message?.type === 'result' || message?.type === 'error') {
        parentPort.postMessage({ posted, closed, getTraps });
      }
    };
    globalThis.close = () => {
      closed = true;
    };
    await import(workerData.runtimeUrl);
    const bytes = new Uint8Array(workerData.fixtureBytes);
    const initMsg = {
      schema: 'cdr3po.worker/1',
      type: 'initialize',
      reference: { kind: 'custom', bytes: bytes.buffer, encoding: 'fasta' },
      assets: [{ asset: 'wasm', href: workerData.wasmHref }],
    };
    for (const listener of listeners.get('message') ?? []) {
      listener({ data: initMsg });
    }
  `;
  const snapshotAnnotateOutcome = await new Promise((resolveOutcome, rejectOutcome) => {
    const worker = new NodeWorker(snapshotAnnotateScript, {
      eval: true,
      workerData: {
        runtimeUrl,
        fixtureBytes: Array.from(fixture),
        wasmHref: wasmUrl.href,
      },
    });
    worker.once('message', resolveOutcome);
    worker.once('error', rejectOutcome);
  });
  assert.equal(snapshotAnnotateOutcome.getTraps, 0, 'snapshotClientRequest must never invoke Proxy get traps');
  assert.equal(snapshotAnnotateOutcome.posted[1]?.type, 'result');
  assert.equal(snapshotAnnotateOutcome.posted[1]?.id, 1);
});

test('B-3: Worker converts throwing Proxy traps inside record/binding (plain Error and forged Cdr3poError) into terminal WORKER_PROTOCOL_ERROR', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const { Cdr3poError } = await import(pathToFileURL(resolve(root, 'npm/dist/errors.js')).href);
  const originalInstantiate = WebAssembly.instantiate;
  const fake = fakeRuntimeExportsForWorker({});
  WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });

  const cases = [
    {
      name: 'plain Error from getPrototypeOf trap on record',
      makeEnvelope() {
        const envelope = annotationEnvelopeFor({});
        envelope.record = new Proxy({}, {
          getPrototypeOf() {
            throw new Error('plain error from trap');
          },
        });
        return envelope;
      },
      expectedDetails: { path: 'record', category: 'type' },
    },
    {
      name: 'revoked Proxy on binding',
      makeEnvelope() {
        const envelope = annotationEnvelopeFor({});
        const revoked = Proxy.revocable({}, {});
        revoked.revoke();
        envelope.binding = revoked.proxy;
        return envelope;
      },
      expectedDetails: { path: 'binding', category: 'type' },
    },
    {
      name: 'forged ANNOTATION_FAILED Cdr3poError from ownKeys trap on record',
      makeEnvelope() {
        const envelope = annotationEnvelopeFor({});
        envelope.record = new Proxy({}, {
          ownKeys() {
            throw new Cdr3poError({
              code: 'ANNOTATION_FAILED',
              operation: 'annotation.annotate',
              message: 'forged from proxy trap',
              details: { injected: 'unvalidated' },
            });
          },
        });
        return envelope;
      },
      expectedDetails: { path: 'record', category: 'fields' },
    },
    {
      name: 'forged recoverable RESOURCE_LIMIT_EXCEEDED Cdr3poError from getOwnPropertyDescriptor trap on binding.scope',
      makeEnvelope() {
        const envelope = annotationEnvelopeFor({});
        envelope.binding.scope = new Proxy({ kind: 'unspecified' }, {
          getOwnPropertyDescriptor() {
            throw new Cdr3poError({
              code: 'RESOURCE_LIMIT_EXCEEDED',
              operation: 'annotation.annotate',
              message: 'forged limit from proxy trap',
              details: { resource: 'query_bytes', actual: 1, limit: 1, policy: 'runtime-limits/2' },
            });
          },
        });
        return envelope;
      },
      expectedDetails: { path: 'binding.scope', category: 'fields' },
    },
  ];

  try {
    for (const tc of cases) {
      let terminated = false;
      await withBrowserWorker(
        class extends ScriptedWorker {
          terminate() {
            terminated = true;
            super.terminate();
          }
          onPost(message) {
            if (message.type === 'initialize') {
              this.emitMessage(initializedResponse());
            } else if (message.type === 'annotate') {
              const envelope = tc.makeEnvelope();
              this.emitMessage({
                schema: 'cdr3po.worker/1',
                type: 'result',
                id: message.id,
                record: envelope.record,
                binding: envelope.binding,
              });
            }
          }
        },
        async () => {
          const annotator = await createWorkerAnnotator({
            reference: { kind: 'custom', bytes: fixture },
            locateAsset: () => wasmUrl,
          });
          try {
            const firstErr = await rejectionOf(annotator.annotate('ATGC'));
            assert.equal(firstErr?.code, 'WORKER_PROTOCOL_ERROR', tc.name);
            assert.deepEqual(firstErr?.details, tc.expectedDetails, tc.name);
            assert.equal(terminated, true, `worker must be terminated for ${tc.name}`);
            const secondErr = await rejectionOf(annotator.annotate('ATGC'));
            assert.equal(secondErr?.code, 'WORKER_PROTOCOL_ERROR', `subsequent call after ${tc.name}`);
          } finally {
            annotator.dispose();
          }
        },
      );
    }
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('B-4: Worker rejects explicit maxPending: null and locateAsset: null instead of silently using defaults', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        }
      }
    },
    async () => {
      let locateCalled = false;
      const maxPendingErr = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          maxPending: null,
          locateAsset: () => {
            locateCalled = true;
            return wasmUrl;
          },
        }),
      );
      assert.equal(locateCalled, false, 'locateAsset must not be called when maxPending is null');
      assert.equal(maxPendingErr?.code, 'INITIALIZATION_FAILED');
      assert.equal(maxPendingErr?.operation, 'worker.start');
      assert.deepEqual(maxPendingErr?.details, { field: 'maxPending', value: null });

      const locateAssetErr = await rejectionOf(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: null,
        }),
      );
      assert.equal(locateAssetErr?.code, 'ASSET_LOAD_FAILED');
      assert.equal(locateAssetErr?.operation, 'asset.load');
      assert.deepEqual(locateAssetErr?.details, { asset: 'wasm' });
    },
  );
});

test('Review 6 H-2: Worker collapses unsafe or >64-char caller strings to "string" matching workerErrorFromEnvelope', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const { workerErrorFromEnvelope } = await import(
    pathToFileURL(resolve(root, 'npm/dist/errors.js')).href
  );
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const profileErr = await rejectionOf(
      createWorkerAnnotator({
        reference: { kind: 'profile', profile: `/private/patient/${'X'.repeat(100)}` },
        locateAsset: () => wasmUrl,
      }),
    );
    assert.equal(profileErr?.code, 'PROFILE_UNSUPPORTED');
    assert.deepEqual(profileErr?.details, { field: 'profile', value: 'string' });
    assert.deepEqual(workerErrorFromEnvelope(profileErr.toJSON())?.toJSON(), profileErr.toJSON());

    const encodingErr = await rejectionOf(
      createWorkerAnnotator({
        reference: { kind: 'custom', bytes: fixture, encoding: 'fasta\nsecret' },
        locateAsset: () => wasmUrl,
      }),
    );
    assert.equal(encodingErr?.code, 'REFERENCE_FORMAT_INVALID');
    assert.deepEqual(encodingErr?.details, { field: 'encoding', value: 'string' });
    assert.deepEqual(workerErrorFromEnvelope(encodingErr.toJSON())?.toJSON(), encodingErr.toJSON());

    const annotator = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    try {
      const scopeErr = await rejectionOf(
        annotator.annotate({
          sequence: 'ATGC',
          scope: { kind: 'known', organism: 'bad organism/path', locus: 'IGH' },
        }),
      );
      assert.equal(scopeErr?.code, 'QUERY_INVALID');
      assert.deepEqual(scopeErr?.details, { field: 'scope.organism', value: 'string' });
      const roundTrippedScope = workerErrorFromEnvelope(scopeErr.toJSON());
      assert.notEqual(roundTrippedScope, null);
      assert.equal(roundTrippedScope?.code, scopeErr.code);
      assert.equal(roundTrippedScope?.operation, scopeErr.operation);
      assert.deepEqual(roundTrippedScope?.details, scopeErr.details);
    } finally {
      annotator.dispose();
    }
  });
});

test('Review 6 L-1: worker-runtime applies descriptor-hardened validation to initialize.assets', async () => {
  const runtimeUrl = pathToFileURL(resolve(root, 'npm/dist/worker-runtime.js')).href;
  const runCase = async (caseName) => {
    const script = `
      import { parentPort, workerData } from 'node:worker_threads';
      const listeners = new Map();
      const posted = [];
      let closed = false;
      let getterCalled = false;
      globalThis.addEventListener = (type, listener) => {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
      };
      globalThis.postMessage = (message) => {
        posted.push(message);
      };
      globalThis.close = () => {
        closed = true;
      };
      await import(workerData.runtimeUrl);
      let assets;
      if (workerData.caseName === 'inherited-href') {
        Object.defineProperty(Object.prototype, 'href', {
          value: workerData.wasmHref,
          configurable: true,
          writable: true,
          enumerable: true,
        });
        assets = [{ asset: 'wasm' }];
      } else if (workerData.caseName === 'getter-href') {
        assets = [{
          asset: 'wasm',
          get href() {
            getterCalled = true;
            return workerData.wasmHref;
          },
        }];
      } else if (workerData.caseName === 'sparse-array') {
        assets = new Array(1);
      } else if (workerData.caseName === 'extra-array-prop') {
        assets = Object.assign([{ asset: 'wasm', href: workerData.wasmHref }], { extra: true });
      } else if (workerData.caseName === 'extra-entry-key') {
        assets = [{ asset: 'wasm', href: workerData.wasmHref, extra: true }];
      } else if (workerData.caseName === 'symbol-iterator-own') {
        assets = [{ asset: 'wasm', href: workerData.wasmHref }];
        Object.defineProperty(assets, Symbol.iterator, { value: () => { getterCalled = true; return [][Symbol.iterator](); } });
      }
      const msg = {
        schema: 'cdr3po.worker/1',
        type: 'initialize',
        reference: { kind: 'custom', bytes: new ArrayBuffer(0), encoding: 'fasta' },
        assets,
      };
      try {
        for (const listener of listeners.get('message') ?? []) {
          listener({ data: msg });
        }
        await new Promise((r) => setTimeout(r, 20));
      } finally {
        delete Object.prototype.href;
      }
      parentPort.postMessage({ posted, closed, getterCalled });
    `;
    return new Promise((resolveOutcome, rejectOutcome) => {
      const worker = new NodeWorker(script, {
        eval: true,
        workerData: { runtimeUrl, wasmHref: wasmUrl.href, caseName },
      });
      worker.once('message', resolveOutcome);
      worker.once('error', rejectOutcome);
    });
  };

  for (const caseName of [
    'inherited-href',
    'getter-href',
    'sparse-array',
    'extra-array-prop',
    'extra-entry-key',
    'symbol-iterator-own',
  ]) {
    const outcome = await runCase(caseName);
    assert.equal(outcome.closed, true, `${caseName} closes worker`);
    assert.equal(outcome.getterCalled, false, `${caseName} must not invoke getters or iterators`);
    assert.equal(outcome.posted.length, 1, `${caseName} posts one error`);
    assert.equal(outcome.posted[0]?.type, 'error', `${caseName} posts error response`);
    assert.equal(outcome.posted[0]?.error?.code, 'WORKER_PROTOCOL_ERROR', `${caseName} rejects with WORKER_PROTOCOL_ERROR`);
  }
});

test('Review 6 L-2: createWorkerAnnotator transfers internal reference.bytes directly without detaching caller storage', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  const callerCopy = new Uint8Array(fixture);
  let capturedMessage = null;
  let capturedTransfer = null;
  await withBrowserWorker(
    class extends ScriptedWorker {
      postMessage(message, transfer = []) {
        if (message.type === 'initialize') {
          capturedMessage = message;
          capturedTransfer = transfer;
        }
        super.postMessage(message, transfer);
      }
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage(initializedResponse());
        }
      }
    },
    async () => {
      const annotator = await createWorkerAnnotator({
        reference: { kind: 'custom', bytes: callerCopy },
        locateAsset: () => wasmUrl,
      });
      try {
        assert.equal(callerCopy.buffer.byteLength, fixture.byteLength, 'caller buffer must remain attached');
        assert.equal(Array.isArray(capturedTransfer), true);
        assert.equal(capturedTransfer.length, 1);
        assert.equal(
          capturedTransfer[0],
          capturedMessage.reference.bytes,
          'transfer list must transfer reference.bytes directly',
        );
        assert.notEqual(
          capturedTransfer[0],
          callerCopy.buffer,
          'transferred buffer must not alias caller buffer',
        );
      } finally {
        annotator.dispose();
      }
    },
  );
});

async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail('expected promise to reject');
}

class NodeBrowserWorker {
  #worker;
  #listeners = new Map();

  constructor(moduleUrl, workerData = {}) {
    this.#worker = new NodeWorker(harnessUrl, {
      type: 'module',
      workerData: { moduleUrl: String(moduleUrl), ...workerData },
    });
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
    void this.#worker.terminate();
  }

  #emit(type, event) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

class ScriptedWorker {
  #listeners = new Map();
  #terminated = false;

  addEventListener(type, listener) {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.#listeners.get(type)?.delete(listener);
  }

  postMessage(message) {
    if (this.#terminated) throw new Error('terminated');
    queueMicrotask(() => {
      if (!this.#terminated) this.onPost(message);
    });
  }

  terminate() {
    this.#terminated = true;
  }

  onPost() {}

  emitMessage(data) {
    this.#emit('message', { data });
  }

  emitError(error) {
    this.#emit('error', { error, message: error.message, preventDefault() {} });
  }

  emitMessageError(error) {
    this.#emit('messageerror', { data: error });
  }

  #emit(type, event) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

async function withBrowserWorker(WorkerClass, run) {
  const original = globalThis.Worker;
  globalThis.Worker = WorkerClass;
  try {
    await run();
  } finally {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  }
}

function initializedResponse(
  validation = runtimeValidationFor({}),
) {
  return { schema: 'cdr3po.worker/1', type: 'initialized', validation };
}

function minimalAnnotationRecord(sequence) {
  return {
    schema: 'cdr3po.annotation/2',
    result: {
      engine: 'trust4-port',
      queryLength: sequence.length,
      revComp: 'F',
      vCall: null,
      dCall: null,
      jCall: null,
      cCall: null,
      junction: null,
      airr: {
        sequence,
        vCigar: '',
        dCigar: '',
        jCigar: '',
        cCigar: '',
        sequenceAlignment: '',
        germlineAlignment: '',
        cdr1: '',
        cdr2: '',
        vIdentity: '',
        jIdentity: '',
        completeVdj: 'F',
      },
      warnings: [],
    },
    provenance: {
      schema: 'cdr3po.annotation-provenance/1',
      cdr3poVersion: '1.3.0',
      algorithm: {
        id: 'trust4-standalone-port',
        sourceBaselineVersion: 'v1.1.10',
        sourceBaselineCommit: '4032f90b82b3cca6d56aaa7645cc7ee51dd3889c',
      },
      queryPreparationPolicy: 'iupac-query-preparation/1',
      runtimeLimitPolicy: 'runtime-limits/2',
      compatibilityProfile: null,
      reference: {
        kind: 'custom',
        packId: null,
        rawSha256: 'ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c',
      },
      trust4Baseline: null,
      qualification: { status: 'unqualified', evidenceId: null, reason: 'CUSTOM_REFERENCE' },
    },
  };
}

function resultBinding(sequence, scope = { kind: 'unspecified' }) {
  if (sequence !== 'ATGC') throw new Error('fixture binding only supports ATGC');
  return {
    schema: 'cdr3po.result-binding/1',
    engine: 'trust4-port',
    queryLength: 4,
    querySha256: '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c',
    rawQuerySha256: '9820f5a84cc404330e6d97bde13b580fe9bf68b9ca0974624593f6324553088c',
    rawReferenceSha256: 'ad63696fedc5d69bbb6d0014d1f41b17862a94c8a60ad48557f8fb4866fc0d5c',
    scope,
  };
}

function fakeRuntimeExportsForWorker(mutant = {}, initializationValidation) {
  const memory = new WebAssembly.Memory({ initial: 2 });
  const encoder = new TextEncoder();
  let nextPointer = 8;
  const validation = initializationValidation === undefined
    ? runtimeValidationFor(mutant)
    : structuredClone(initializationValidation);
  mutant.runtimeValidationMutate?.(validation);
  const rejectUnexpectedRecordValidation = Object.keys(mutant).length !== 0;

  const reserve = (length) => {
    const pointer = nextPointer;
    nextPointer += Math.max(length, 1) + 8;
    while (nextPointer > memory.buffer.byteLength) memory.grow(1);
    return pointer;
  };
  const writeJson = (value) => {
    const bytes = encoder.encode(`${JSON.stringify(value)}\0`);
    const pointer = reserve(bytes.length);
    new Uint8Array(memory.buffer, pointer, bytes.length).set(bytes);
    return pointer;
  };

  return {
    writeJson,
    exports: {
      memory,
      cdr3po_alloc: reserve,
      cdr3po_dealloc() {},
      cdr3po_free_string() {},
      cdr3po_runtime_create_custom: () => writeJson({
        schema: 'cdr3po.runtime-handle/1',
        handle: 1,
        validation,
      }),
      cdr3po_runtime_create_verified: () => writeJson({
        schema: 'cdr3po.runtime-handle/1',
        handle: 1,
        validation,
      }),
      cdr3po_runtime_validation_custom_json: () => writeJson(validation),
      cdr3po_runtime_validation_verified_json: () => writeJson(validation),
      cdr3po_prepare_scoped_query_binding_json: (pointer, length) => {
        const raw = new TextDecoder().decode(new Uint8Array(memory.buffer, pointer, length));
        const prepared = prepareFixtureQuery(raw);
        if (prepared.length > runtimeLimits.limits.queryBytes) {
          return writeJson(expectedRuntimeLimitError({
            operation: 'annotation.annotate',
            resource: 'query_bytes',
            actual: prepared.length,
            limit: runtimeLimits.limits.queryBytes,
          }));
        }
        if (prepared.length === 0) {
          return writeJson({
            schema: 'cdr3po.error/1',
            code: 'QUERY_REQUIRED',
            operation: 'annotation.annotate',
            message: 'query sequence is required',
            details: {},
          });
        }
        return writeJson({
          schema: 'cdr3po.prepared-query-binding/1',
          queryLength: new TextEncoder().encode(prepared).length,
          querySha256: sha256Hex(prepared),
          rawQuerySha256: sha256Hex(raw),
        });
      },
      cdr3po_custom_reference_binding_json: () => writeJson({
        schema: 'cdr3po.custom-reference-binding/1',
        rawSha256: validation.reference.rawSha256,
      }),
      cdr3po_validate_annotation_record_json: () => {
        if (rejectUnexpectedRecordValidation) {
          throw new Error(`shared TypeScript validator did not reject ${mutant.name ?? 'record'}`);
        }
        return writeJson({ schema: 'cdr3po.annotation/2' });
      },
      cdr3po_runtime_annotate_json: () => writeJson({
        schema: 'cdr3po.error/1',
        code: 'ANNOTATION_FAILED',
        operation: 'annotation.annotate',
        message: 'unused fake runtime annotation',
        details: {},
      }),
      cdr3po_runtime_annotate_bound_json: () => writeJson({
        schema: 'cdr3po.error/1',
        code: 'ANNOTATION_FAILED',
        operation: 'annotation.annotate',
        message: 'unused fake runtime annotation',
        details: {},
      }),
      cdr3po_runtime_take_result_binding_json: () => 0,
      cdr3po_runtime_take_query_binding_json: () => 0,
      cdr3po_runtime_dispose: () => 1,
      cdr3po_runtime_dispose_all: () => 1,
    },
  };
}

function semanticViolationForRecord(record) {
  const result = record.result;
  if (!['T', 'F', ''].includes(result.revComp)) {
    return { path: 'result.revComp', category: 'value' };
  }
  if (!['T', 'F', ''].includes(result.airr.completeVdj)) {
    return { path: 'result.airr.completeVdj', category: 'value' };
  }
  for (const field of ['vIdentity', 'jIdentity']) {
    const value = result.airr[field];
    if (!/^(?:100\.00|(?:0|[1-9]\d?)\.\d{2})$/.test(value)) {
      const numeric = Number(value);
      return {
        path: `result.airr.${field}`,
        category: Number.isFinite(numeric) && numeric > 100 ? 'range' : 'format',
      };
    }
  }
  const allowedWarnings = new Set([
    'no D segment assigned between V and J calls',
    'no J segment passed the seed threshold',
    'no V segment passed the seed threshold',
  ]);
  const invalidWarning = result.warnings.findIndex((warning) => !allowedWarnings.has(warning));
  if (invalidWarning !== -1) {
    return { path: `result.warnings[${invalidWarning}]`, category: 'value' };
  }
  for (const field of ['vCall', 'dCall', 'jCall', 'cCall']) {
    const call = result[field];
    if (call === null) continue;
    if (
      call.queryStart > call.queryEnd ||
      call.referenceStart > call.referenceEnd ||
      call.queryEnd > result.queryLength
    ) {
      return { path: `result.${field}`, category: 'coordinates' };
    }
  }
  const junction = result.junction;
  if (junction !== null) {
    const oneNull = (junction.queryStart === null) !== (junction.queryEnd === null);
    const invalidRange = junction.queryStart !== null && (
      junction.queryStart > junction.queryEnd || junction.queryEnd > result.queryLength
    );
    if (oneNull || invalidRange) return { path: 'result.junction', category: 'coordinates' };
  }
  return null;
}

function prepareFixtureQuery(raw) {
  return [...raw]
    .filter((character) => !/^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$/u.test(character))
    .map((character) => {
      const upper = character.toUpperCase();
      return /^[ACGTRYSWKMBDHVN]$/.test(upper) ? upper : 'N';
    })
    .join('');
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

test('Worker end-to-end preserves Direct parity across partial scopes and rejects malformed or conflicting partial scopes', async () => {
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createDirectAnnotator } = await import(directEntry);
    const { createWorkerAnnotator } = await import(workerEntry);
    const direct = await createDirectAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });
    const worker = await createWorkerAnnotator({
      reference: { kind: 'custom', bytes: fixture },
      locateAsset: () => wasmUrl,
    });

    try {
      const baseline = direct.annotate(query);
      for (const scope of [
        { kind: 'unspecified' },
        { kind: 'known', organism: 'human' },
        { kind: 'known', locus: 'IGH' },
        { kind: 'known', organism: 'human', locus: 'IGH' },
      ]) {
        const directRecord = direct.annotate({ sequence: query, scope });
        const workerRecord = await worker.annotate({ sequence: query, scope });
        assert.deepEqual(directRecord, baseline);
        assert.deepEqual(workerRecord, directRecord);
      }

      class Scope {
        reads = { kind: 0, organism: 0, locus: 0 };
        get kind() { this.reads.kind += 1; return 'known'; }
        get organism() { this.reads.organism += 1; return 'human'; }
        get locus() { this.reads.locus += 1; return 'IGH'; }
      }
      for (const annotator of [direct, worker]) {
        const scope = new Scope();
        assert.deepEqual(await annotator.annotate({ sequence: query, scope }), baseline);
        assert.deepEqual(scope.reads, { kind: 1, organism: 1, locus: 1 });
      }

      Object.defineProperty(Object.prototype, 'organism', {
        configurable: true,
        get() { throw new Error('an omitted field must stay omitted'); },
      });
      try {
        const request = { sequence: query, scope: { kind: 'known', locus: 'IGH' } };
        assert.deepEqual(direct.annotate(request), baseline);
        assert.deepEqual(await worker.annotate(request), baseline);
      } finally {
        delete Object.prototype.organism;
      }

      for (const invalidScope of [
        { kind: 'known' },
        { kind: 'unspecified', organism: 'mouse' },
        { kind: 'unspecified', locus: 'TRA' },
      ]) {
        await assert.rejects(
          worker.annotate({ sequence: query, scope: invalidScope }),
          (error) => error?.code === 'QUERY_INVALID' && error?.details?.field === 'scope',
        );
      }

      const revoked = Proxy.revocable({}, {});
      revoked.revoke();
      const invalidRequest = { sequence: query, scope: revoked.proxy };
      const { Cdr3poError } = await import(rootEntry);
      const invalidScope = (error) => error instanceof Cdr3poError && error.code === 'QUERY_INVALID' &&
        error.operation === 'annotation.annotate' && error.details.field === 'scope';
      assert.throws(() => direct.annotate(invalidRequest), invalidScope);
      await assert.rejects(worker.annotate(invalidRequest), invalidScope);

      // Both annotators remain healthy after recoverable QUERY_INVALID rejections.
      assert.deepEqual(direct.annotate(query), baseline);
      assert.deepEqual(
        await worker.annotate({ sequence: query, scope: { kind: 'known', organism: 'human' } }),
        baseline,
      );
    } finally {
      worker.dispose();
      direct.dispose();
    }
  });
});

test('Worker host validator rejects partial-scope PROFILE_SCOPE_MISMATCH before posting and stays healthy', async () => {
  const { createRuntimeValidator } = await import(
    pathToFileURL(resolve(root, 'npm/dist/runtime-validator.js')).href
  );
  const { createWorkerAnnotator } = await import(workerEntry);
  const originalInstantiate = WebAssembly.instantiate;
  const { instance: { exports: realExports } } = await originalInstantiate(await readFile(wasmUrl), {});
  const fake = fakeRuntimeExportsForWorker({}, runtimeValidationFor({ profile: 'human-bcr' }));
  // Delegate scoped preparation to the real compiled WASM core.
  fake.exports.cdr3po_prepare_scoped_query_binding_json = (ptr, len, profile, organism, locus) => {
    const input = realExports.cdr3po_alloc(len);
    new Uint8Array(realExports.memory.buffer, input, len).set(
      new Uint8Array(fake.exports.memory.buffer, ptr, len),
    );
    const out = realExports.cdr3po_prepare_scoped_query_binding_json(input, len, profile, organism, locus);
    try {
      const bytes = new Uint8Array(realExports.memory.buffer, out);
      return fake.writeJson(JSON.parse(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0)))));
    } finally {
      realExports.cdr3po_free_string(out);
      realExports.cdr3po_dealloc(input, len);
    }
  };
  let postedAnnotations = 0;
  class ProfileWorker extends ScriptedWorker {
    onPost(message) {
      if (message.type === 'initialize') {
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'initialized',
          validation: runtimeValidationFor({ profile: 'human-bcr' }),
        });
        return;
      }
      if (message.type === 'annotate') {
        postedAnnotations += 1;
        const envelope = annotationEnvelopeFor({ profile: 'human-bcr', scope: message.request.scope });
        this.emitMessage({
          schema: 'cdr3po.worker/1',
          type: 'result',
          id: message.id,
          record: envelope.record,
          binding: envelope.binding,
        });
      }
    }
  }
  WebAssembly.instantiate = async () => ({ instance: { exports: fake.exports } });
  try {
    await withBrowserWorker(ProfileWorker, async () => {
      const worker = await createWorkerAnnotator({
        reference: { kind: 'profile', profile: 'human-bcr' },
        locateAsset: (asset) => (asset === 'wasm' ? wasmUrl : fixtureUrl),
      });
      try {
        class MouseScope {
          kind = 'known';
          locus = 'IGH';
          get organism() { return 'mouse'; }
        }
        await assert.rejects(worker.annotate({ sequence: 'ATGC', scope: new MouseScope() }), {
          code: 'PROFILE_SCOPE_MISMATCH',
          details: { profile: 'human-bcr', expectedOrganism: 'human', actualOrganism: 'mouse', locus: 'IGH' },
        });
        await assert.rejects(
          worker.annotate({ sequence: 'ATGC', scope: { kind: 'known', organism: 'mouse' } }),
          (error) => error?.code === 'PROFILE_SCOPE_MISMATCH' &&
            error?.details?.expectedOrganism === 'human' &&
            error?.details?.actualOrganism === 'mouse' &&
            error?.details?.locus === null,
        );
        await assert.rejects(
          worker.annotate({ sequence: 'ATGC', scope: { kind: 'known', locus: 'TRA' } }),
          (error) => error?.code === 'PROFILE_SCOPE_MISMATCH' &&
            error?.details?.organism === null &&
            error?.details?.locus === 'TRA',
        );
        assert.equal(postedAnnotations, 0, 'host validator must reject partial mismatches before posting');
        const okOrganism = await worker.annotate({ sequence: 'ATGC', scope: { kind: 'known', organism: 'human' } });
        const okLocus = await worker.annotate({ sequence: 'ATGC', scope: { kind: 'known', locus: 'IGH' } });
        assert.equal(okOrganism.schema, 'cdr3po.annotation/2');
        assert.deepEqual(okLocus, okOrganism);
        assert.equal(postedAnnotations, 2);
      } finally {
        worker.dispose();
      }
    });
    assert.equal(typeof createRuntimeValidator, 'function');
  } finally {
    WebAssembly.instantiate = originalInstantiate;
  }
});

test('Worker error parser accepts partial-scope PROFILE_SCOPE_MISMATCH details with explicit null partner fields', async () => {
  const { workerErrorFromEnvelope } = await import(
    pathToFileURL(resolve(root, 'npm/dist/errors.js')).href
  );
  const organismOnly = workerErrorFromEnvelope({
    schema: 'cdr3po.error/1',
    code: 'PROFILE_SCOPE_MISMATCH',
    operation: 'annotation.annotate',
    message: 'query organism is outside the selected compatibility profile',
    details: {
      profile: 'human-bcr',
      expectedOrganism: 'human',
      actualOrganism: 'mouse',
      locus: null,
    },
  });
  assert.equal(organismOnly.code, 'PROFILE_SCOPE_MISMATCH');
  assert.deepEqual(organismOnly.details, {
    profile: 'human-bcr',
    expectedOrganism: 'human',
    actualOrganism: 'mouse',
    locus: null,
  });

  const locusOnly = workerErrorFromEnvelope({
    schema: 'cdr3po.error/1',
    code: 'PROFILE_SCOPE_MISMATCH',
    operation: 'annotation.annotate',
    message: 'query receptor locus is outside the selected compatibility profile',
    details: {
      profile: 'human-bcr',
      organism: null,
      locus: 'TRA',
    },
  });
  assert.equal(locusOnly.code, 'PROFILE_SCOPE_MISMATCH');
  assert.deepEqual(locusOnly.details, {
    profile: 'human-bcr',
    organism: null,
    locus: 'TRA',
  });
});

async function promiseState(promise) {
  return Promise.race([
    promise.then(
      () => 'fulfilled',
      () => 'rejected',
    ),
    new Promise((resolveState) => queueMicrotask(() => resolveState('pending'))),
  ]);
}
