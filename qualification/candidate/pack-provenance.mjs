import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { identityForBytes } from '../controlled-files.mjs';
import { decodeUtf8 } from './subprocess.mjs';

export const COMMITTED_PACK_INVENTORY = 'qualification/reference-packs/package-inventory.json';

export function browserChromeIdentity(identity) {
  const match = /^(Google Chrome \d+(?:\.\d+){3})\s+(\/\S+)$/u.exec(identity);
  assert.ok(match, 'candidate Chrome identity must include an absolute executable path');
  assert.ok(isAbsolute(match[2]), 'candidate Chrome executable path must be absolute');
  return Object.freeze({ version: match[1], path: match[2] });
}

export function candidatePackStageIdentity(stageReceipt, contractSha256) {
  const { package: packageIdentity, source, files, paths, stagingPaths } = stageReceipt;
  const identity = {
    schema: 'cdr3po.candidate-pack-stage-identity/2',
    package: packageIdentity,
    source: { commit: source.commit, tree: source.tree },
    contractSha256,
    stage: { files, paths, stagingPaths },
  };
  return Object.freeze({ ...identity, ...identityForBytes(Buffer.from(canonicalPackJson(identity))) });
}

export function canonicalPackJson(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
}

export function parseActualPackOutput(stdout) {
  const text = decodeUtf8(stdout, 'npm pack stdout');
  let parsed;
  let packRecordArrays = 0;
  let terminalArrays = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '[') continue;
    let value;
    try {
      value = parseJsonValue(text, index);
    } catch {
      continue;
    }
    if (!Array.isArray(value.value)) continue;
    const isTerminal = text.slice(value.end).trim().length === 0;
    if (isTerminal) {
      terminalArrays += 1;
      parsed = value.value;
    }
    if (isTerminal || isPackRecordArray(value.value)) {
      packRecordArrays += 1;
    }
    index = value.end - 1;
  }
  assert.ok(
    packRecordArrays === 1 && terminalArrays === 1,
    'npm pack stdout must contain exactly one terminal JSON array',
  );
  assert.equal(parsed.length, 1, 'npm pack JSON must contain exactly one package record');
  return parsed;
}

function isPackRecordArray(array) {
  return array.some(
    (item) =>
      item !== null &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      ('filename' in item ||
        'shasum' in item ||
        'integrity' in item ||
        'entryCount' in item ||
        'name' in item),
  );
}

function parseJsonValue(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '[' || character === '{') depth += 1;
    else if (character === ']' || character === '}') {
      depth -= 1;
      if (depth === 0) {
        const end = index + 1;
        return { end, value: JSON.parse(text.slice(start, end)) };
      }
    }
  }
  throw new Error('incomplete JSON value');
}
