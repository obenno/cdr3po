import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { identityForBytes } from '../controlled-files.mjs';
import { decodeUtf8 } from './subprocess.mjs';

export const COMMITTED_PACK_INVENTORY = 'qualification/reference-packs/axonflux-wasm-package-inventory.json';
export const SDK_PACKAGE = '@axonflux/cdr3po-wasm';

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
  const trimmedEnd = text.trimEnd();
  const terminal = extractTerminalJsonArray(trimmedEnd);
  assert.ok(
    terminal !== undefined,
    'npm pack stdout must contain exactly one terminal JSON array',
  );
  const { start, value: parsed } = terminal;
  const preamble = trimmedEnd.slice(0, start);
  assert.equal(
    containsJsonArray(preamble),
    false,
    'npm pack stdout must contain exactly one terminal JSON array',
  );
  assert.equal(parsed.length, 1, 'npm pack JSON must contain exactly one package record');
  assert.ok(
    parsed[0] !== null && typeof parsed[0] === 'object' && !Array.isArray(parsed[0]),
    'npm pack JSON must contain exactly one package record',
  );
  return parsed;
}

function extractTerminalJsonArray(text) {
  if (!text.endsWith(']')) return undefined;
  let depth = 0;
  let inString = false;
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const character = text[index];
    if (character === '"') {
      let backslashes = 0;
      for (let probe = index - 1; probe >= 0 && text[probe] === '\\'; probe -= 1) {
        backslashes += 1;
      }
      if (backslashes % 2 === 0) inString = !inString;
      continue;
    }
    if (inString) continue;
    if (character === ']' || character === '}') depth += 1;
    else if (character === '[' || character === '{') {
      depth -= 1;
      if (depth < 0) return undefined;
      if (depth === 0) {
        if (character !== '[') return undefined;
        try {
          const value = JSON.parse(text.slice(index));
          return Array.isArray(value) ? { start: index, value } : undefined;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

function containsJsonArray(text) {
  if (!text.includes(']') || !text.includes('[')) return false;
  const stack = [];
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (character === '\n' || character === '\r') {
        inString = false;
        escaped = false;
      } else if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      if (stack.length > 0) inString = true;
    } else if (character === '[') {
      stack.push({ start: index, poisoned: false });
    } else if (character === ']') {
      if (stack.length === 0) continue;
      const entry = stack.pop();
      if (!entry.poisoned) {
        try {
          const parsed = JSON.parse(text.slice(entry.start, index + 1));
          if (Array.isArray(parsed)) return true;
        } catch {
          if (stack.length > 0) stack[stack.length - 1].poisoned = true;
        }
      } else if (stack.length > 0) {
        stack[stack.length - 1].poisoned = true;
      }
    }
  }
  return false;
}
