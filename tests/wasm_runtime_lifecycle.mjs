import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');
const wasmPath = resolve(root, 'target/wasm32-unknown-unknown/release/cdr3po.wasm');
const referencePath = resolve(root, 'tests/fixtures/trust4_port_toy.fa');
const query =
  'ATGGCTACTGGATCTGGCTTCAGTGGTGGTACCACTTGTAACCGGGACGTTTTTGGGGCCAAGGGACCACGGTCACCGTCTCCTCAG';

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
