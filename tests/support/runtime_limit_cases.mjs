import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const encoder = new TextEncoder();

export async function runtimeLimitFixture(root) {
  const fixture = JSON.parse(
    await readFile(resolve(root, 'tests/fixtures/runtime_limits_v1.json'), 'utf8'),
  );
  if (fixture.schema !== 'cdr3po.runtime-limit-fixture/1' || fixture.policy !== 'runtime-limits/1') {
    throw new Error('runtime limit fixture has an unsupported schema or policy');
  }
  return fixture;
}

export function runtimeLimitCase(fixture, id) {
  const scenario = fixture.cases.find((candidate) => candidate.id === id);
  if (scenario === undefined) throw new Error(`runtime limit fixture is missing ${id}`);
  return scenario;
}

export function materializeRuntimeLimitCase(scenario) {
  const input = scenario.input;
  if (input.kind === 'repeated-byte') return new Uint8Array(input.length).fill(input.byte);
  if (input.kind === 'gzip-repeated-byte') {
    throw new Error('gzip runtime limit payloads are materialized by Rust tests only');
  }
  if (input.kind !== 'generated') {
    throw new Error(`runtime limit case ${scenario.id} has no byte payload`);
  }
  if (input.generator === 'reference-records') return referenceRecords(input.value);
  if (input.generator === 'header-bytes') return headerBytes(input.value);
  if (input.generator === 'reference-record-bases') return referenceRecordBases(input.value);
  if (input.generator === 'total-reference-bases') return totalReferenceBases(input.value);
  throw new Error(`unknown runtime limit generator ${input.generator}`);
}

export function runtimeLimitCount(scenario) {
  if (scenario.input.kind !== 'count') {
    throw new Error(`runtime limit case ${scenario.id} is not a count`);
  }
  return scenario.input.value;
}

export function runtimeLimitDeclaredLength(scenario) {
  if (scenario.input.kind !== 'declared-length') {
    throw new Error(`runtime limit case ${scenario.id} is not a declared length`);
  }
  return scenario.input.value;
}

export function expectedRuntimeLimitError(scenario) {
  return {
    schema: 'cdr3po.error/1',
    code: 'RESOURCE_LIMIT_EXCEEDED',
    operation: scenario.operation,
    message: 'runtime resource limit exceeded',
    details: {
      policy: 'runtime-limits/1',
      resource: scenario.resource,
      actual: scenario.actual,
      limit: scenario.limit,
    },
  };
}

function headerBytes(length) {
  const prefix = 'IGHV';
  const suffix = '*01';
  return encoder.encode(`>${prefix}${'A'.repeat(length - prefix.length - suffix.length)}${suffix}\nA\n`);
}

function referenceRecordBases(length) {
  return encoder.encode(`>IGHV-a*01\n${'A'.repeat(length)}\n`);
}

function referenceRecords(count) {
  return encoder.encode(
    Array.from({ length: count }, (_, index) => `>IGHV-limit-${index}*01\nA\n`).join(''),
  );
}

function totalReferenceBases(total) {
  const records = [];
  let remaining = total;
  let index = 0;
  while (remaining > 0) {
    const length = Math.min(remaining, 4_096);
    records.push(`>IGHV-total-limit-${index}*01\n${'A'.repeat(length)}\n`);
    remaining -= length;
    index += 1;
  }
  return encoder.encode(records.join(''));
}
