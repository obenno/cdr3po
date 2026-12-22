import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { annotationEnvelopeFor, runtimeValidationFor } from './support/annotation_record_mutants.mjs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  expectedRuntimeLimitError,
  materializeRuntimeLimitCase,
  runtimeLimitDeclaredLength,
  runtimeLimitCase,
  runtimeLimitFixture,
} from './support/runtime_limit_cases.mjs';
import {
  emptyAfterQueryPreparation,
  expandedQueryPreparationSuccessCases,
  queryLimitCases,
} from './support/query_preparation_cases.mjs';

const root = resolve(import.meta.dirname, '..');
const wasmPath = resolve(root, 'target/wasm32-unknown-unknown/release/cdr3po.wasm');
const referencePath = resolve(root, 'tests/fixtures/trust4_port_toy.fa');
const query =
  'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';
const runtimeLimits = await runtimeLimitFixture(root);

test('compiled retained ABI stays bounded across repeated success and failure cleanup', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);

  for (const name of [
    'memory',
    'cdr3po_alloc',
    'cdr3po_dealloc',
    'cdr3po_free_string',
    'cdr3po_runtime_create_custom',
    'cdr3po_runtime_annotate_json',
    'cdr3po_runtime_annotate_bound_json',
    'cdr3po_runtime_take_result_binding_json',
    'cdr3po_runtime_dispose',
    'cdr3po_runtime_dispose_all',
    'cdr3po_runtime_live_count',
  ]) {
    assert.ok(name in exports, `WASM export ${name} is required`);
  }

  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  assert.equal(created.schema, 'cdr3po.runtime-handle/1');
  assert.equal(created.validation.schema, 'cdr3po.runtime-validation/3');
  assert.match(created.validation.reference.rawSha256, /^[0-9a-f]{64}$/);
  assert.equal(exports.cdr3po_runtime_live_count(), 1);
  const { handle } = created;

  const warm = callJson(exports, new TextEncoder().encode(query), ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(handle, pointer, length, 0, 0),
  );
  assert.equal(warm.schema, 'cdr3po.annotation/2');
  const stablePages = exports.memory.buffer.byteLength / 65_536;

  for (let index = 0; index < 2_000; index += 1) {
    const bytes =
      index % 3 === 0
        ? new Uint8Array([0xff])
        : index % 3 === 1
          ? new Uint8Array(0)
          : new TextEncoder().encode(query);
    const result = callJson(exports, bytes, ({ pointer, length }) =>
      exports.cdr3po_runtime_annotate_json(handle, pointer, length, 0, 0),
    );
    if (index % 3 === 0) assert.equal(result.code, 'QUERY_INVALID');
    else if (index % 3 === 1) assert.equal(result.code, 'QUERY_REQUIRED');
    else assert.equal(result.schema, 'cdr3po.annotation/2');
  }

  assert.equal(
    exports.memory.buffer.byteLength / 65_536,
    stablePages,
    'bounded repeated calls must not monotonically grow linear memory',
  );
  assert.equal(exports.cdr3po_runtime_dispose(handle), 1);
  assert.equal(exports.cdr3po_runtime_dispose(handle), 0);
  assert.equal(exports.cdr3po_runtime_live_count(), 0);

  const terminated = callJson(exports, new TextEncoder().encode(query), ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(handle, pointer, length, 0, 0),
  );
  assert.equal(terminated.code, 'RUNTIME_TERMINATED');
});

test('compiled retained ABI does not rebind disposed handles and can clean all contexts', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);

  const create = () =>
    callJson(exports, reference, ({ pointer, length }) =>
      exports.cdr3po_runtime_create_custom(pointer, length, 0),
    ).handle;

  const first = create();
  assert.equal(exports.cdr3po_runtime_dispose(first), 1);
  const second = create();
  const third = create();
  assert.notEqual(second, first);
  assert.notEqual(third, first);
  assert.notEqual(third, second);

  const stale = callJson(exports, new TextEncoder().encode(query), ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(first, pointer, length, 0, 0),
  );
  assert.equal(stale.code, 'RUNTIME_TERMINATED');
  assert.equal(exports.cdr3po_runtime_live_count(), 2);
  assert.equal(exports.cdr3po_runtime_dispose_all(), 2);
  assert.equal(exports.cdr3po_runtime_live_count(), 0);
  assert.equal(exports.cdr3po_runtime_dispose_all(), 0);

  const afterCleanup = create();
  assert.notEqual(afterCleanup, first);
  assert.notEqual(afterCleanup, second);
  assert.notEqual(afterCleanup, third);
  assert.equal(exports.cdr3po_runtime_dispose(afterCleanup), 1);
});

test('compiled retained ABI survives deterministic allocation failure', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);

  assert.equal(exports.cdr3po_alloc(0), 0);
  assert.equal(exports.cdr3po_alloc(0xffff_ffff), 0);

  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  assert.equal(created.schema, 'cdr3po.runtime-handle/1');
  assert.equal(
    callJson(exports, new TextEncoder().encode('ATGC'), ({ pointer, length }) =>
      exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
    ).schema,
    'cdr3po.annotation/2',
  );
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('compiled retained ABI rejects oversized declared lengths before dereference', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);

  const referenceErrorPointer = exports.cdr3po_runtime_create_custom(
    0xffff_ffff,
    runtimeLimits.limits.decompressedReferenceBytes + 1,
    0,
  );
  assert.notEqual(referenceErrorPointer, 0);
  try {
    const referenceError = JSON.parse(readCString(exports.memory, referenceErrorPointer));
    assert.equal(referenceError.code, 'RESOURCE_LIMIT_EXCEEDED');
    assert.equal(referenceError.operation, 'reference.load');
    assert.equal(referenceError.details.resource, 'decompressed_reference_bytes');
  } finally {
    exports.cdr3po_free_string(referenceErrorPointer);
  }

  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const queryTransport = runtimeLimitCase(runtimeLimits, 'query-transport-bytes-over-limit');
  const justOverPointer = exports.cdr3po_runtime_annotate_json(
    created.handle,
    0xffff_ffff,
    runtimeLimits.limits.queryTransportBytes + 1,
    0,
    0,
  );
  assert.notEqual(justOverPointer, 0);
  try {
    const justOverError = JSON.parse(readCString(exports.memory, justOverPointer));
    assert.deepEqual(
      justOverError,
      expectedRuntimeLimitError({
        ...queryTransport,
        actual: runtimeLimits.limits.queryTransportBytes + 1,
      }),
    );
  } finally {
    exports.cdr3po_free_string(justOverPointer);
  }

  const queryErrorPointer = exports.cdr3po_runtime_annotate_json(
    created.handle,
    0xffff_ffff,
    runtimeLimitDeclaredLength(queryTransport),
    0,
    0,
  );
  assert.notEqual(queryErrorPointer, 0);
  try {
    const queryError = JSON.parse(readCString(exports.memory, queryErrorPointer));
    assert.deepEqual(queryError, expectedRuntimeLimitError(queryTransport));
  } finally {
    exports.cdr3po_free_string(queryErrorPointer);
  }
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('compiled retained ABI applies the query limit after whitespace preparation', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);
  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const query = new TextEncoder().encode(`${' '.repeat(1_025)}ATGC`);
  const result = callJson(exports, query, ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
  );

  assert.equal(result.schema, 'cdr3po.annotation/2');
  assert.equal(result.result.queryLength, 4);
  assert.equal(result.result.airr.sequence, 'ATGC');
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('compiled retained ABI preserves the IUPAC query policy', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);
  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const rawQuery = new TextEncoder().encode(' acgtryswkmbdhvn-5\u0085é\n');
  const result = callJson(exports, rawQuery, ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
  );

  assert.equal(result.schema, 'cdr3po.annotation/2');
  assert.equal(result.result.airr.sequence, 'ACGTRYSWKMBDHVNNNNN');
  assert.equal(result.provenance.queryPreparationPolicy, 'iupac-query-preparation/1');
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('compiled retained ABI applies the shared query preparation matrix repeatedly', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);
  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const encoder = new TextEncoder();

  for (const caseData of expandedQueryPreparationSuccessCases) {
    for (let run = 0; run < 2; run += 1) {
      const result = callJson(exports, encoder.encode(caseData.raw), ({ pointer, length }) =>
        exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
      );
      assert.equal(result.result.airr.sequence, caseData.prepared, caseData.id);
    }
  }

  const error = callJson(exports, encoder.encode(emptyAfterQueryPreparation), ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
  );
  assert.equal(error.code, 'QUERY_REQUIRED');
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('compiled retained ABI shared matrix matches complete records and typed errors', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);
  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const encoder = new TextEncoder();

  for (const caseData of expandedQueryPreparationSuccessCases) {
    const expected = callJson(exports, encoder.encode(caseData.prepared), ({ pointer, length }) =>
      exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
    );
    for (let run = 0; run < 2; run += 1) {
      const actual = callJson(exports, encoder.encode(caseData.raw), ({ pointer, length }) =>
        exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
      );
      assert.deepEqual(actual, expected, `${caseData.id} run ${run}`);
    }
  }

  const expectedError = callJson(exports, new Uint8Array(0), ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
  );
  for (let run = 0; run < 2; run += 1) {
    const actualError = callJson(exports, encoder.encode(emptyAfterQueryPreparation), ({ pointer, length }) =>
      exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
    );
    assert.deepEqual(actualError, expectedError, `formatting-only run ${run}`);
  }
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('compiled retained ABI applies every shared query limit case by ID', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);
  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const encoder = new TextEncoder();

  try {
    for (const caseData of queryLimitCases(runtimeLimits.limits)) {
      const actual = callJson(exports, encoder.encode(caseData.raw), ({ pointer, length }) =>
        exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
      );
      if (caseData.expected.kind === 'success') {
        const expected = callJson(exports, encoder.encode(caseData.expected.prepared), ({ pointer, length }) =>
          exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
        );
        assert.deepEqual(actual, expected, caseData.id);
      } else {
        assert.deepEqual(
          actual,
          expectedRuntimeLimitError({
            operation: 'annotation.annotate',
            ...caseData.expected,
          }),
          caseData.id,
        );
      }
    }
  } finally {
    assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
  }
});

test('compiled retained ABI accepts the exact raw query transport boundary', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);
  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const exact = new TextEncoder().encode(
    `${' '.repeat(runtimeLimits.limits.queryTransportBytes - query.length)}${query}`,
  );
  assert.equal(exact.byteLength, runtimeLimits.limits.queryTransportBytes);

  const result = callJson(exports, exact, ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
  );
  assert.equal(result.schema, 'cdr3po.annotation/2');
  assert.equal(result.result.airr.sequence, query);
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('compiled retained ABI uses the generated runtime limit fixture', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;

  for (const id of [
    'decompressed-reference-bytes-over-limit',
    'reference-records-over-limit',
    'header-bytes-over-limit',
    'reference-record-bases-over-limit',
    'total-reference-bases-over-limit',
  ]) {
    const scenario = runtimeLimitCase(runtimeLimits, id);
    const result = callJson(exports, materializeRuntimeLimitCase(scenario), ({ pointer, length }) =>
      exports.cdr3po_runtime_create_custom(pointer, length, 0),
    );
    assert.deepEqual(result, expectedRuntimeLimitError(scenario), id);
  }

  const reference = await readFile(referencePath);
  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const queryScenario = runtimeLimitCase(runtimeLimits, 'query-bytes-over-limit');
  const result = callJson(
    exports,
    materializeRuntimeLimitCase(queryScenario),
    ({ pointer, length }) =>
      exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 0, 0),
  );
  assert.deepEqual(result, expectedRuntimeLimitError(queryScenario));
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('repeated construction and disposal do not retain per-handle linear memory', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);
  const create = () =>
    callJson(exports, reference, ({ pointer, length }) =>
      exports.cdr3po_runtime_create_custom(pointer, length, 0),
    ).handle;

  const warm = create();
  assert.equal(exports.cdr3po_runtime_dispose(warm), 1);
  const stablePages = exports.memory.buffer.byteLength / 65_536;

  for (let index = 0; index < 500; index += 1) {
    const handle = create();
    assert.equal(exports.cdr3po_runtime_dispose(handle), 1);
  }

  assert.equal(exports.cdr3po_runtime_live_count(), 0);
  assert.equal(
    exports.memory.buffer.byteLength / 65_536,
    stablePages,
    'disposed handle history must not retain one allocation per construction',
  );
});

test('compiled retained ABI reports the actual invalid profile wire value', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const result = callJsonPair(
    exports,
    new TextEncoder().encode('not-a-pack'),
    new TextEncoder().encode('{}'),
    (pack, manifest) =>
      exports.cdr3po_runtime_create_verified(
        pack.pointer,
        pack.length,
        manifest.pointer,
        manifest.length,
        99,
      ),
  );
  assert.equal(result.code, 'PROFILE_UNSUPPORTED');
  assert.equal(result.operation, 'reference.load');
  assert.deepEqual(result.details, { field: 'profile', value: 99 });
  assert.equal(exports.cdr3po_runtime_live_count(), 0);
});

test('compiled retained ABI reports actual values for every invalid enum wire', async () => {
  const { instance } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const exports = instance.exports;
  const reference = await readFile(referencePath);

  const invalidEncoding = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 99),
  );
  assert.equal(invalidEncoding.code, 'REFERENCE_FORMAT_INVALID');
  assert.equal(invalidEncoding.operation, 'reference.load');
  assert.deepEqual(invalidEncoding.details, { field: 'encoding', value: 99 });

  const created = callJson(exports, reference, ({ pointer, length }) =>
    exports.cdr3po_runtime_create_custom(pointer, length, 0),
  );
  const query = new TextEncoder().encode('ATGC');
  const invalidOrganism = callJson(exports, query, ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 99, 1),
  );
  assert.equal(invalidOrganism.code, 'QUERY_INVALID');
  assert.equal(invalidOrganism.operation, 'annotation.annotate');
  assert.deepEqual(invalidOrganism.details, { field: 'scope.organism', value: 99 });

  const invalidLocus = callJson(exports, query, ({ pointer, length }) =>
    exports.cdr3po_runtime_annotate_json(created.handle, pointer, length, 1, 99),
  );
  assert.equal(invalidLocus.code, 'QUERY_INVALID');
  assert.equal(invalidLocus.operation, 'annotation.annotate');
  assert.deepEqual(invalidLocus.details, { field: 'scope.locus', value: 99 });
  assert.equal(exports.cdr3po_runtime_dispose(created.handle), 1);
});

test('compiled validator enforces runtime-validation/3, pending qualification, and partial scopes', async () => {
  const { instance: { exports } } = await WebAssembly.instantiate(await readFile(wasmPath), {});
  const profile = 'human-bcr';
  const scope = { kind: 'known', organism: 'human', locus: 'IGK' };
  const { record } = annotationEnvelopeFor({ profile, scope });
  const sequence = 'ATGN';
  const digest = createHash('sha256').update(sequence).digest('hex');
  record.result.airr.sequence = sequence;
  record.result.airr.sequenceAlignment = sequence;
  record.result.junction = null;
  const input = {
    record, scope, runtimeValidation: runtimeValidationFor({ profile }),
    preparedQueryBinding: {
      schema: 'cdr3po.prepared-query-binding/1', queryLength: 4, querySha256: digest, rawQuerySha256: digest,
    },
  };
  const validate = () => callJson(exports, Buffer.from(JSON.stringify(input)), ({ pointer, length }) =>
    exports.cdr3po_validate_annotation_record_json(pointer, length));
  for (const validScope of [
    { kind: 'unspecified' },
    { kind: 'known', organism: 'human' },
    { kind: 'known', locus: 'IGH' },
    { kind: 'known', organism: 'human', locus: 'IGK' },
  ]) {
    input.scope = validScope;
    assert.equal(validate().schema, 'cdr3po.annotation/2');
  }
  input.scope = { kind: 'known' };
  assert.equal(validate().details.path, 'binding.scope');
  input.scope = { kind: 'known', organism: 'mouse' };
  assert.equal(validate().details.path, 'binding.scope');
  input.scope = { kind: 'known', locus: 'TRA' };
  assert.equal(validate().details.path, 'binding.scope');
  input.scope = { kind: 'known', organism: 'human', locus: 'IGH' };
  record.provenance.qualification = { status: 'unqualified', evidenceId: null, reason: 'OUTSIDE_QUALIFIED_SCOPE' };
  assert.equal(validate().details.path, 'provenance.qualification.reason');
  record.provenance.qualification = { status: 'unqualified', evidenceId: null, reason: 'PROFILE_NOT_QUALIFIED' };
  input.runtimeValidation.schema = 'cdr3po.runtime-validation/1';
  assert.equal(validate().details.path, 'runtime.validation.schema');
  input.runtimeValidation.schema = 'cdr3po.runtime-validation/2';
  assert.equal(validate().details.path, 'runtime.validation.schema');
});

function callJson(exports, bytes, invoke) {
  const allocation = allocate(exports, bytes);
  let resultPointer = 0;
  try {
    resultPointer = invoke(allocation);
    assert.notEqual(resultPointer, 0, 'ABI call must return owned JSON');
    return JSON.parse(readCString(exports.memory, resultPointer));
  } finally {
    if (resultPointer !== 0) exports.cdr3po_free_string(resultPointer);
    if (allocation.pointer !== 0) {
      exports.cdr3po_dealloc(allocation.pointer, allocation.length);
    }
  }
}

function callJsonPair(exports, firstBytes, secondBytes, invoke) {
  const first = allocate(exports, firstBytes);
  const second = allocate(exports, secondBytes);
  let resultPointer = 0;
  try {
    resultPointer = invoke(first, second);
    assert.notEqual(resultPointer, 0, 'ABI call must return owned JSON');
    return JSON.parse(readCString(exports.memory, resultPointer));
  } finally {
    if (resultPointer !== 0) exports.cdr3po_free_string(resultPointer);
    if (second.pointer !== 0) exports.cdr3po_dealloc(second.pointer, second.length);
    if (first.pointer !== 0) exports.cdr3po_dealloc(first.pointer, first.length);
  }
}

function allocate(exports, bytes) {
  if (bytes.length === 0) return { pointer: 0, length: 0 };
  const pointer = exports.cdr3po_alloc(bytes.length);
  assert.notEqual(pointer, 0, 'WASM allocation must succeed');
  new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
  return { pointer, length: bytes.length };
}

function readCString(memory, pointer) {
  const bytes = new Uint8Array(memory.buffer);
  let end = pointer;
  while (end < bytes.length && bytes[end] !== 0) end += 1;
  assert.ok(end < bytes.length, 'ABI JSON must be NUL-terminated');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(pointer, end));
}
