import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const encoder = new TextEncoder();

export async function strictFastaCases(root) {
  const matrix = JSON.parse(
    await readFile(resolve(root, 'tests/fixtures/strict_fasta_malformed.json'), 'utf8'),
  );
  if (matrix.schema !== 'cdr3po.strict-fasta-malformed/1' || !Array.isArray(matrix.cases)) {
    throw new Error('strict FASTA matrix has an unsupported schema');
  }
  return matrix.cases.map((scenario) => ({
    id: scenario.id,
    splitApplicable: scenario.splitApplicable !== false,
    bytes: materialize(scenario.input),
    expected: scenario.expected,
  }));
}

function materialize(input) {
  if (input.kind === 'literal-hex') return Uint8Array.from(Buffer.from(input.hex, 'hex'));
  if (input.kind === 'literal-utf8') return encoder.encode(input.text);
  if (input.kind === 'repeated-byte') return new Uint8Array(input.length).fill(input.byte);
  if (input.kind !== 'generated') throw new Error(`unknown strict FASTA input kind ${input.kind}`);

  if (input.generator === 'header-bytes') return headerBytes(input.value);
  if (input.generator === 'record-bases') {
    return encoder.encode(`>IGHV-a*01\n${'A'.repeat(input.value)}\n`);
  }
  if (input.generator === 'record-count') {
    return encoder.encode(
      Array.from({ length: input.value }, (_, index) => `>IGHV-matrix-${index}*01\nA\n`).join(''),
    );
  }
  if (input.generator === 'total-bases') return totalBases(input.value);
  throw new Error(`unknown strict FASTA generator ${input.generator}`);
}

function headerBytes(length) {
  const prefix = 'IGHV';
  const suffix = '*01';
  return encoder.encode(`>${prefix}${'A'.repeat(length - prefix.length - suffix.length)}${suffix}\nA\n`);
}

function totalBases(total) {
  const records = [];
  let remaining = total;
  let index = 0;
  while (remaining > 0) {
    const count = Math.min(remaining, 4_096);
    records.push(`>IGHV-total-${index}*01\n${'A'.repeat(count)}\n`);
    remaining -= count;
    index += 1;
  }
  return encoder.encode(records.join(''));
}
