import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Worker as NodeWorker } from 'node:worker_threads';
import { resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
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

const root = resolve(import.meta.dirname, '..');
const directEntry = pathToFileURL(resolve(root, 'npm/dist/direct.js')).href;
const workerEntry = pathToFileURL(resolve(root, 'npm/dist/worker.js')).href;
const wasmUrl = pathToFileURL(resolve(root, 'npm/dist/cdr3po.wasm'));
const fixture = await readFile(resolve(root, 'tests/fixtures/trust4_port_toy.fa'));
const harnessUrl = pathToFileURL(resolve(root, 'tests/worker-thread-browser-harness.mjs'));
const query =
  'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';
const runtimeLimits = await runtimeLimitFixture(root);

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
    const module = await import(`${workerEntry}?worker-import-inert=${Date.now()}`);
    assert.equal(typeof module.createWorkerAnnotator, 'function');
    assert.equal(constructions, 0);
  } finally {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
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
          this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
          this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
  await withBrowserWorker(NodeBrowserWorker, async () => {
    const { createWorkerAnnotator } = await import(workerEntry);
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 65_537]) {
      await assert.rejects(
        createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
          maxPending: value,
        }),
        (error) =>
          error?.code === 'INITIALIZATION_FAILED' &&
          error?.operation === 'worker.start' &&
          error?.details?.field === 'maxPending' &&
          (Number.isNaN(value)
            ? Number.isNaN(error?.details?.value)
            : error?.details?.value === value),
      );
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
        this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
      assert.equal(CountingAnnotationWorker.annotationPosts, 1);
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
        this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
        this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
      const exact = `${'\u3000'.repeat(1_364)}ATGC`;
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
        this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
      const query = '\ud800'.repeat(1_667);
      const actual = new TextEncoder().encode(query).byteLength;
      assert.equal(actual, 5_001);
      await assert.rejects(
        annotator.annotate(query),
        (error) =>
          assert.deepEqual(error?.toJSON(), {
            schema: 'cdr3po.error/1',
            code: 'RESOURCE_LIMIT_EXCEEDED',
            operation: 'annotation.annotate',
            message: 'runtime resource limit exceeded',
            details: {
              policy: 'runtime-limits/1',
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
      const record = await annotator.annotate(`${' '.repeat(1_025)}ATGC`);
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
        this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
        if (message.type === 'initialize') this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
        });
      },
      expected: 'WORKER_PROTOCOL_ERROR',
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
            this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
          annotator.annotate(query),
          (error) => error?.code === scenario.expected,
          scenario.name,
        );
        await assert.rejects(
          annotator.annotate(query),
          (error) => error?.code === scenario.expected,
          `${scenario.name} future work`,
        );
        annotator.dispose();
      },
    );
  }
});

test('worker preserves the trapped request error and retires the worker for pending and future work', async () => {
  await withBrowserWorker(
    class extends ScriptedWorker {
      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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

test('worker rejects out-of-order, duplicate, and unknown reply ids without hanging callers', async () => {
  const { createWorkerAnnotator } = await import(workerEntry);
  for (const scenario of ['out-of-order', 'duplicate', 'unknown']) {
    await withBrowserWorker(
      class extends ScriptedWorker {
        onPost(message) {
          if (message.type === 'initialize') {
            this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
            return;
          }
          if (message.type !== 'annotate') return;
          const record = {
            schema: 'cdr3po.annotation/2',
            trusted: String(message.request?.sequence ?? message.request),
          };
          if (scenario === 'out-of-order') {
            if (message.id === 1) this.first = { message, record };
            else this.emitMessage({ schema: 'cdr3po.worker/1', type: 'result', id: message.id, record });
          } else if (scenario === 'duplicate') {
            this.emitMessage({ schema: 'cdr3po.worker/1', type: 'result', id: message.id, record });
            if (message.id === 1) {
              this.emitMessage({ schema: 'cdr3po.worker/1', type: 'result', id: message.id, record });
            }
          } else {
            this.emitMessage({ schema: 'cdr3po.worker/1', type: 'result', id: 999, record });
          }
        }
      },
      async () => {
        const annotator = await createWorkerAnnotator({
          reference: { kind: 'custom', bytes: fixture },
          locateAsset: () => wasmUrl,
        });
        const promises =
          scenario === 'duplicate'
            ? [annotator.annotate('ATGC'), annotator.annotate('ATGCA')]
            : [annotator.annotate('ATGC'), annotator.annotate('ATGCA')];
        const settled = await Promise.allSettled(promises);
        assert.ok(
          settled.some(
            (result) => result.status === 'rejected' && result.reason?.code === 'WORKER_PROTOCOL_ERROR',
          ),
          `${scenario} must reject affected work`,
        );
        await assert.rejects(
          annotator.annotate('ATGC'),
          (error) => error?.code === 'WORKER_PROTOCOL_ERROR',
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
          });
          return;
        }
        super.postMessage(message);
      }

      onPost(message) {
        if (message.type === 'initialize') {
          this.emitMessage({ schema: 'cdr3po.worker/1', type: 'initialized' });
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
      );
      await assert.rejects(
        annotator.annotate('ATGC'),
        (error) => error?.code === 'WORKER_PROTOCOL_ERROR',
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

  constructor(moduleUrl) {
    this.#worker = new NodeWorker(harnessUrl, {
      type: 'module',
      workerData: { moduleUrl: String(moduleUrl) },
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

async function promiseState(promise) {
  return Promise.race([
    promise.then(
      () => 'fulfilled',
      () => 'rejected',
    ),
    new Promise((resolveState) => queueMicrotask(() => resolveState('pending'))),
  ]);
}
