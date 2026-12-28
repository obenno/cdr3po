import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { FINAL_PACKAGE, inspectCandidateTarball } from './binding.mjs';
import { decodeUtf8 } from '../candidate/subprocess.mjs';

export function verifyNpmConsumerLock(lockInput, binding, projectRootInput) {
  const projectRoot = path.resolve(projectRootInput);
  const { bytes, value: lock } = parsedLockInput(lockInput, 'npm consumer lock', JSON.parse);
  const packageJson = readConsumerPackageJson(projectRoot);
  const candidateEntry = lock.packages?.[`node_modules/${binding.candidate.package}`];
  assert.deepEqual(
    Object.keys(lock).sort(),
    ['lockfileVersion', 'name', 'packages', 'requires', 'version'],
    'npm consumer lock keys drift',
  );
  assert.equal(lock.lockfileVersion, 3, 'npm consumer lockfile version drift');
  assert.equal(lock.requires, true, 'npm consumer lock requires flag drift');
  assert.equal(lock.name, packageJson.name, 'npm consumer lock project name drift');
  assert.equal(lock.version, packageJson.version, 'npm consumer lock project version drift');
  assert.deepEqual(
    Object.keys(lock.packages ?? {}).sort(),
    ['', `node_modules/${binding.candidate.package}`].sort(),
    'npm consumer lock package set drift',
  );
  assert.deepEqual(
    lock.packages[''],
    {
      dependencies: { [binding.candidate.package]: `file:${binding.candidate.path}` },
      name: packageJson.name,
      version: packageJson.version,
    },
    'npm consumer lock workspace drift',
  );
  assert.deepEqual(
    candidateEntry,
    {
      engines: binding.packageJson.engines,
      integrity: binding.candidate.integrity,
      license: binding.packageJson.license,
      resolved: `file:${relativeSpecifier(projectRoot, binding.candidate.path)}`,
      version: binding.candidate.version,
    },
    'npm consumer lock candidate binding drift',
  );
  return lockBinding('npm', bytes, binding);
}

export function parseBunConsumerLock(lockInput) {
  const bytes = Buffer.isBuffer(lockInput) || lockInput instanceof Uint8Array
    ? Buffer.from(lockInput)
    : Buffer.from(String(lockInput));
  return JSON.parse(stripJsonCommentsAndTrailingCommas(decodeUtf8(bytes, 'Bun consumer lock')));
}

export function verifyBunConsumerLock(lockInput, binding, projectRootInput) {
  const projectRoot = path.resolve(projectRootInput);
  const { bytes, value: lock } = parsedLockInput(
    lockInput,
    'Bun consumer lock',
    (text) => JSON.parse(stripJsonCommentsAndTrailingCommas(text)),
  );
  const packageJson = readConsumerPackageJson(projectRoot);
  assert.deepEqual(
    Object.keys(lock).sort(),
    ['configVersion', 'lockfileVersion', 'packages', 'workspaces'],
    'Bun consumer lock keys drift',
  );
  assert.equal(lock.configVersion, 1, 'Bun consumer config version drift');
  assert.equal(lock.lockfileVersion, 2, 'Bun consumer lockfile version drift');
  assert.deepEqual(Object.keys(lock.workspaces ?? {}), [''], 'Bun consumer workspace set drift');
  assert.deepEqual(
    lock.workspaces[''],
    {
      dependencies: { [binding.candidate.package]: `file:${binding.candidate.path}` },
      name: packageJson.name,
    },
    'Bun consumer lock workspace drift',
  );
  assert.deepEqual(
    Object.keys(lock.packages ?? {}),
    [binding.candidate.package],
    'Bun consumer lock package set drift',
  );
  const candidateEntry = lock.packages[binding.candidate.package];
  assert.ok(Array.isArray(candidateEntry), 'Bun consumer lock candidate entry is malformed');
  assert.equal(candidateEntry.length, 3, 'Bun consumer lock candidate entry width drift');
  assert.equal(
    candidateEntry[0],
    `${binding.candidate.package}@${binding.candidate.path}`,
    'Bun consumer lock candidate resolution drift',
  );
  assert.deepEqual(candidateEntry[1], {}, 'Bun consumer lock candidate metadata drift');
  assert.equal(
    candidateEntry[2],
    binding.candidate.integrity,
    'Bun consumer lock candidate integrity drift',
  );
  return lockBinding('bun', bytes, binding);
}

export function verifyInstalledInventory(installedRootInput, binding, { recordedRoot } = {}) {
  const installedRoot = path.resolve(installedRootInput);
  const metadata = fs.lstatSync(installedRoot);
  assert.equal(metadata.isSymbolicLink(), false, 'installed package root must not be a symlink');
  assert.ok(metadata.isDirectory(), 'installed package root must be a directory');
  const scopeRoot = path.dirname(installedRoot);
  if (path.basename(scopeRoot).startsWith('@')) {
    assert.equal(
      fs.lstatSync(scopeRoot).isSymbolicLink(),
      false,
      'installed package scope directory must not be a symlink',
    );
  }
  const actualPaths = listRegularFiles(installedRoot);
  assert.deepEqual(actualPaths, binding.inventory.paths, 'installed package inventory drift');
  const files = {};
  for (const relative of actualPaths) {
    const absolute = path.join(installedRoot, relative);
    const bytes = fs.readFileSync(absolute);
    const sha256 = digest(bytes);
    assert.equal(bytes.length, binding.inventory.bytes[relative], `installed package size drift: ${relative}`);
    assert.equal(sha256, binding.inventory.sha256[relative], `installed package digest drift: ${relative}`);
    files[relative] = { bytes: bytes.length, sha256 };
  }
  return Object.freeze({
    schema: 'cdr3po.installed-package-inventory/1',
    status: 'passed',
    package: binding.candidate.package,
    version: binding.candidate.version,
    candidateSha256: binding.candidate.sha256,
    root: recordedRoot === undefined ? installedRoot : path.resolve(recordedRoot),
    paths: Object.freeze(actualPaths),
    files: Object.freeze(files),
  });
}

export async function verifyInstalledRuntimeExports(
  installedRootInput,
  binding,
  { runImportAudit } = {},
) {
  const installedRoot = path.resolve(installedRootInput);
  const exports = [];
  for (const [subpath, descriptor] of Object.entries(binding.packageJson.exports)) {
    assert.ok(
      descriptor && typeof descriptor === 'object' && !Array.isArray(descriptor),
      `${subpath} export descriptor is malformed`,
    );
    assert.deepEqual(Object.keys(descriptor).sort(), ['import', 'types'], `${subpath} export keys drift`);
    const runtimePath = candidateExportPath(descriptor.import, subpath, 'runtime');
    const typesPath = candidateExportPath(descriptor.types, subpath, 'declarations');
    const runtimeFile = path.join(installedRoot, runtimePath);
    const typesFile = path.join(installedRoot, typesPath);
    assert.ok(fs.statSync(runtimeFile).isFile(), `${subpath} runtime export is missing`);
    assert.ok(fs.statSync(typesFile).isFile(), `${subpath} declaration export is missing`);
    const importAudit = runImportAudit === undefined
      ? await importRuntimeExportAudit(runtimeFile)
      : await runImportAudit({ runtimeFile, subpath });
    assert.deepEqual(
      importAudit.sideEffects,
      { instantiations: 0, fetches: 0, workers: 0 },
      `${subpath} import caused initialization side effects`,
    );
    const runtimeExports = [...importAudit.runtimeExports].sort();
    const declaration = decodeUtf8(fs.readFileSync(typesFile), `${subpath} installed declaration`);
    const declarationExports = publicDeclarationExports(declaration);
    const declaredValueExports = publicDeclarationValueExports(declaration);
    assert.ok(runtimeExports.length > 0, `${subpath} runtime export is empty`);
    assertDeclarationExports(declaration, runtimeExports, subpath);
    assert.ok(declarationExports.length > 0, `${subpath} declaration export is empty`);
    assert.deepEqual(
      runtimeExports,
      declaredValueExports,
      `${subpath} runtime/declaration value export set drift`,
    );
    exports.push({
      subpath,
      runtimePath,
      typesPath,
      runtimeExports,
      declarationExports,
      importSideEffects: Object.freeze({ ...importAudit.sideEffects }),
    });
  }
  assert.deepEqual(exports.map(({ subpath }) => subpath), ['.', './direct', './worker'], 'public exports drift');
  return Object.freeze({
    schema: 'cdr3po.installed-export-audit/1',
    status: 'passed',
    candidateSha256: binding.candidate.sha256,
    exports: Object.freeze(exports),
  });
}

async function importRuntimeExportAudit(runtimeFile) {
  const sideEffects = installImportSideEffectGuards();
  let module;
  try {
    module = await import(`${pathToFileURL(runtimeFile).href}?distribution=${Date.now()}-${crypto.randomUUID()}`);
  } finally {
    sideEffects.restore();
  }
  return Object.freeze({
    runtimeExports: Object.freeze(Object.keys(module).sort()),
    sideEffects: Object.freeze({ ...sideEffects.counts }),
  });
}

function installImportSideEffectGuards() {
  const originalInstantiate = WebAssembly.instantiate;
  const originalInstantiateStreaming = WebAssembly.instantiateStreaming;
  const originalCompile = WebAssembly.compile;
  const originalCompileStreaming = WebAssembly.compileStreaming;
  const originalModule = WebAssembly.Module;
  const originalInstance = WebAssembly.Instance;
  const originalFetch = globalThis.fetch;
  const originalWorker = globalThis.Worker;
  const counts = { instantiations: 0, fetches: 0, workers: 0 };
  WebAssembly.instantiate = async () => {
    counts.instantiations += 1;
    throw new Error('module import instantiated WebAssembly');
  };
  WebAssembly.instantiateStreaming = async () => {
    counts.instantiations += 1;
    throw new Error('module import instantiated WebAssembly');
  };
  WebAssembly.compile = async () => {
    counts.instantiations += 1;
    throw new Error('module import compiled WebAssembly');
  };
  WebAssembly.compileStreaming = async () => {
    counts.instantiations += 1;
    throw new Error('module import compiled WebAssembly');
  };
  WebAssembly.Module = function GuardedWebAssemblyModule() {
    counts.instantiations += 1;
    throw new Error('module import constructed a WebAssembly.Module');
  };
  WebAssembly.Instance = function GuardedWebAssemblyInstance() {
    counts.instantiations += 1;
    throw new Error('module import constructed a WebAssembly.Instance');
  };
  globalThis.fetch = async () => {
    counts.fetches += 1;
    throw new Error('module import fetched an asset');
  };
  globalThis.Worker = class {
    constructor() {
      counts.workers += 1;
      throw new Error('module import created a Worker');
    }
  };
  return Object.freeze({
    counts,
    restore() {
      WebAssembly.instantiate = originalInstantiate;
      if (originalInstantiateStreaming === undefined) delete WebAssembly.instantiateStreaming;
      else WebAssembly.instantiateStreaming = originalInstantiateStreaming;
      WebAssembly.compile = originalCompile;
      if (originalCompileStreaming === undefined) delete WebAssembly.compileStreaming;
      else WebAssembly.compileStreaming = originalCompileStreaming;
      WebAssembly.Module = originalModule;
      WebAssembly.Instance = originalInstance;
      if (originalFetch === undefined) delete globalThis.fetch;
      else globalThis.fetch = originalFetch;
      if (originalWorker === undefined) delete globalThis.Worker;
      else globalThis.Worker = originalWorker;
    },
  });
}

export function verifyInstalledProfileEvidence(profiles, runtime) {
  const organisms = ['human', 'mouse'];
  assert.ok(Array.isArray(profiles) && profiles.length === organisms.length, `${runtime} profile count drift`);
  for (const [index, organism] of organisms.entries()) {
    const { recordSha256, ...evidence } = profiles[index] ?? {};
    assert.match(recordSha256 ?? '', /^[0-9a-f]{64}$/u, `${runtime} ${organism} record digest drift`);
    assert.deepEqual(evidence, {
      profile: `${organism}-bcr`,
      pack: `${organism}-bcr@1`,
      revision: 5,
      directWorkerParity: true,
    }, `${runtime} ${organism} profile provenance drift`);
  }
}

export function installedTypeConsumerSource() {
  return `import {
  type AirrFields,
  type AlgorithmProvenance,
  type AnnotationEngine,
  type AnnotationProvenance,
  CDR3PO_ERROR_CODES,
  COMPARED_FIELDS,
  COMPATIBILITY_PROFILES,
  type CompatibilityProfileDescriptor,
  type CompatibilityProfileProvenance,
  Cdr3poError,
  type Cdr3poErrorCode,
  type Cdr3poErrorEnvelope,
  type Cdr3poOperation,
  PACKAGE_METADATA,
  PACKAGE_NAME,
  PUBLICATION_STATUS,
  type QualificationCorpusFileDescriptor,
  REFERENCE_PACKS,
  RESEARCH_ONLY,
  type ReferencePackDescriptor,
  type ReferencePackId,
  type ReferenceProvenance,
  type ReceptorLocus,
  RUNTIME_LIMITS,
  type AnnotationRequest,
  type AnnotationRecord,
  type AnnotationResult,
  type GeneCall,
  type Junction,
  type Organism,
  type ProfileId,
  type Trust4BaselineProvenance,
  USE_LIMITATION,
  VERSION,
  isCdr3poError,
} from "${FINAL_PACKAGE}";
import {
  type AnnotationRecord as DirectAnnotationRecord,
  type AnnotationRequest as DirectAnnotationRequest,
  type AssetId,
  type AssetLocation,
  Cdr3poError as DirectCdr3poError,
  type Cdr3poErrorCode as DirectCdr3poErrorCode,
  type Cdr3poErrorEnvelope as DirectCdr3poErrorEnvelope,
  type Cdr3poOperation as DirectCdr3poOperation,
  type CustomReferenceSource,
  createDirectAnnotator,
  type CreateDirectAnnotatorOptions,
  type DirectAnnotator,
  type DirectReferenceSource,
  isCdr3poError as directIsCdr3poError,
  type LocateAsset,
  type ProfileId as DirectProfileId,
  type ProfileReferenceSource,
  type ReferenceEncoding,
} from "${FINAL_PACKAGE}/direct";
import {
  type AnnotationRecord as WorkerAnnotationRecord,
  type AnnotationRequest as WorkerAnnotationRequest,
  type AssetId as WorkerAssetId,
  type AssetLocation as WorkerAssetLocation,
  Cdr3poError as WorkerCdr3poError,
  type Cdr3poErrorCode as WorkerCdr3poErrorCode,
  type Cdr3poErrorEnvelope as WorkerCdr3poErrorEnvelope,
  type Cdr3poOperation as WorkerCdr3poOperation,
  type CustomReferenceSource as WorkerCustomReferenceSource,
  createWorkerAnnotator,
  type CreateWorkerAnnotatorOptions,
  type DirectReferenceSource as WorkerDirectReferenceSource,
  isCdr3poError as workerIsCdr3poError,
  type LocateAsset as WorkerLocateAsset,
  type ProfileId as WorkerProfileId,
  type ProfileReferenceSource as WorkerProfileReferenceSource,
  type ReferenceEncoding as WorkerReferenceEncoding,
  type WorkerAnnotator,
} from "${FINAL_PACKAGE}/worker";

const options: CreateDirectAnnotatorOptions = {
  reference: { kind: "custom", bytes: new Uint8Array([62, 120, 10, 65, 10]) },
};
const direct: Promise<DirectAnnotator> = createDirectAnnotator(options);
const workerOptions: CreateWorkerAnnotatorOptions = { ...options, maxPending: 64 };
const worker: Promise<WorkerAnnotator> = createWorkerAnnotator(workerOptions);
const allPublicTypes: [
  AirrFields,
  AlgorithmProvenance,
  AnnotationEngine,
  AnnotationProvenance,
  CompatibilityProfileDescriptor,
  CompatibilityProfileProvenance,
  Cdr3poErrorCode,
  Cdr3poErrorEnvelope,
  Cdr3poOperation,
  QualificationCorpusFileDescriptor,
  ReferencePackDescriptor,
  ReferencePackId,
  ReferenceProvenance,
  ReceptorLocus,
  AnnotationRequest,
  AnnotationRecord,
  AnnotationResult,
  GeneCall,
  Junction,
  Organism,
  ProfileId,
  Trust4BaselineProvenance,
  AssetId,
  AssetLocation,
  CustomReferenceSource,
  DirectReferenceSource,
  LocateAsset,
  ProfileReferenceSource,
  ReferenceEncoding,
  DirectAnnotationRecord,
  DirectAnnotationRequest,
  DirectCdr3poErrorCode,
  DirectCdr3poErrorEnvelope,
  DirectCdr3poOperation,
  DirectProfileId,
  WorkerAnnotationRecord,
  WorkerAnnotationRequest,
  WorkerAssetId,
  WorkerAssetLocation,
  WorkerCdr3poErrorCode,
  WorkerCdr3poErrorEnvelope,
  WorkerCdr3poOperation,
  WorkerCustomReferenceSource,
  WorkerDirectReferenceSource,
  WorkerLocateAsset,
  WorkerProfileId,
  WorkerProfileReferenceSource,
  WorkerReferenceEncoding,
] | undefined = undefined;
// @ts-expect-error public error codes are readonly
CDR3PO_ERROR_CODES.push("QUERY_REQUIRED");
// @ts-expect-error compared fields are readonly
COMPARED_FIELDS[0] = "mutated";
// @ts-expect-error profiles are deeply readonly
COMPATIBILITY_PROFILES[0].trust4Baseline.commit = "mutated";
// @ts-expect-error reference descriptors are readonly
REFERENCE_PACKS[0].asset = "mutated";
// @ts-expect-error runtime limits are readonly
RUNTIME_LIMITS.queryBytes = 0;
// @ts-expect-error package metadata is readonly
PACKAGE_METADATA.version = "9.9.9";
direct.then((annotator) => {
  const record: AnnotationRecord = annotator.annotate("ATGC");
  const schema: "cdr3po.annotation/3" = record.schema;
  const provenanceSchema: "cdr3po.annotation-provenance/2" = record.provenance.schema;
  const profileSchema: "cdr3po.compatibility-profile/2" = COMPATIBILITY_PROFILES[0].schema;
  const profileOrganism: Organism = COMPATIBILITY_PROFILES[0].organism;
  const profileLocus: ReceptorLocus = COMPATIBILITY_PROFILES[0].loci[0];
  // @ts-expect-error qualification belongs to release evidence
  record.provenance.qualification;
  // @ts-expect-error annotations do not carry caller organism
  record.provenance.organism;
  // @ts-expect-error annotations do not carry caller locus
  record.provenance.locus;
  // @ts-expect-error profiles do not carry a qualification state
  COMPATIBILITY_PROFILES[0].qualificationState;
  // @ts-expect-error profiles do not carry a qualification evidence ID
  COMPATIBILITY_PROFILES[0].qualificationEvidenceId;
  console.log(
    PACKAGE_NAME,
    VERSION,
    PUBLICATION_STATUS,
    RESEARCH_ONLY,
    USE_LIMITATION,
    schema, provenanceSchema, profileSchema, profileOrganism, profileLocus,
    Cdr3poError.name,
    DirectCdr3poError.name,
    WorkerCdr3poError.name,
    isCdr3poError(new Cdr3poError({ code: "QUERY_REQUIRED", operation: "annotation.annotate", message: "fixture", details: {} })),
    directIsCdr3poError(new DirectCdr3poError({ code: "QUERY_REQUIRED", operation: "annotation.annotate", message: "fixture", details: {} })),
    workerIsCdr3poError(new WorkerCdr3poError({ code: "QUERY_REQUIRED", operation: "annotation.annotate", message: "fixture", details: {} })),
    allPublicTypes,
  );
  annotator.dispose();
});
worker.then(async (annotator) => {
  const record: AnnotationRecord = await annotator.annotate("ATGC");
  console.log(record.schema);
  annotator.dispose();
});
`;
}

export function assertInstalledTypeConsumerCoverage(source, declarations) {
  assert.ok(typeof source === 'string' && source.length > 0, 'installed type consumer source is missing');
  assert.deepEqual(
    Object.keys(declarations).sort(),
    ['.', './direct', './worker'],
    'installed type consumer declaration set drift',
  );
  const specifiers = {
    '.': FINAL_PACKAGE,
    './direct': `${FINAL_PACKAGE}/direct`,
    './worker': `${FINAL_PACKAGE}/worker`,
  };
  const coverage = [];
  for (const [subpath, declaration] of Object.entries(declarations)) {
    assert.ok(typeof declaration === 'string' && declaration.length > 0, `${subpath} declarations are missing`);
    const declarationExports = publicDeclarationExports(declaration);
    const importedExports = consumerImportNames(source, specifiers[subpath]);
    const missing = declarationExports.filter((name) => !importedExports.includes(name));
    assert.deepEqual(
      missing,
      [],
      `${subpath} strict consumer does not import every public declaration export`,
    );
    coverage.push(Object.freeze({ subpath, specifier: specifiers[subpath], exports: declarationExports }));
  }
  return Object.freeze({
    schema: 'cdr3po.installed-type-consumer-coverage/1',
    status: 'passed',
    imports: Object.freeze(coverage),
  });
}

export function publicDeclarationExports(declaration) {
  return publicDeclarationExportBreakdown(declaration).all;
}

export function publicDeclarationValueExports(declaration) {
  return publicDeclarationExportBreakdown(declaration).values;
}

function publicDeclarationExportBreakdown(declaration) {
  const cleaned = stripDeclarationComments(declaration);
  const localTypes = new Set();
  const localValues = new Set();
  for (const match of cleaned.matchAll(/\b(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)/gu)) {
    localTypes.add(match[1]);
  }
  for (const match of cleaned.matchAll(
    /\b(?:declare\s+)?(?:const|let|var|function|(?:abstract\s+)?class|enum|namespace)\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    localValues.add(match[1]);
  }
  const all = new Set();
  const values = new Set();
  for (const match of cleaned.matchAll(
    /\bexport\s+(?:declare\s+)?(?:const|let|var|function|(?:abstract\s+)?class|enum|namespace)\s+([A-Za-z_$][\w$]*)/gu,
  )) {
    all.add(match[1]);
    values.add(match[1]);
  }
  for (const match of cleaned.matchAll(/\bexport\s+(?:declare\s+)?(?:interface|type)\s+([A-Za-z_$][\w$]*)/gu)) {
    all.add(match[1]);
  }
  for (const match of cleaned.matchAll(/\bexport\s+default\s+(?:declare\s+)?(interface|type)?\b/gu)) {
    all.add('default');
    if (!match[1]) values.add('default');
  }
  for (const block of cleaned.matchAll(/\bexport\s*(type\s*)?\{([^}]*)\}(?:\s*from\s*["'][^"']+["'])?/gu)) {
    const blockIsTypeOnly = Boolean(block[1]);
    const isReexport = /\bfrom\s*["']/u.test(block[0]);
    for (const part of block[2].split(',')) {
      const trimmed = part.trim();
      if (trimmed === '') continue;
      const itemIsTypeOnly = blockIsTypeOnly || /^type\s+/u.test(trimmed);
      const value = trimmed.replace(/^type\s+/u, '');
      const match = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u.exec(value);
      if (!match) continue;
      const localName = match[1];
      const exportedName = match[2] ?? localName;
      all.add(exportedName);
      if (!itemIsTypeOnly) {
        const isLocalTypeOnly = !isReexport && localTypes.has(localName) && !localValues.has(localName);
        if (!isLocalTypeOnly) values.add(exportedName);
      }
    }
  }
  return Object.freeze({
    all: Object.freeze([...all].sort()),
    values: Object.freeze([...values].sort()),
  });
}

function stripDeclarationComments(text) {
  let output = '';
  let quote;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const next = text[index + 1];
    if (lineComment) {
      if (character === '\n' || character === '\r') {
        lineComment = false;
        output += character;
      }
      continue;
    }
    if (blockComment) {
      if (character === '*' && next === '/') {
        blockComment = false;
        index += 1;
        output += ' ';
      } else if (character === '\n' || character === '\r') {
        output += character;
      }
      continue;
    }
    if (quote !== undefined) {
      output += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      output += character;
      continue;
    }
    if (character === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (character === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    output += character;
  }
  return output;
}

export function deriveCandidateInventory(candidatePath) {
  const inventory = inspectCandidateTarball(fs.readFileSync(candidatePath));
  return Object.freeze({
    paths: inventory.paths,
    sha256: Object.freeze(
      Object.fromEntries(inventory.paths.map((relative) => [relative, inventory.files[relative].sha256])),
    ),
  });
}

function lockBinding(runtime, bytes, binding) {
  return Object.freeze({
    schema: 'cdr3po.consumer-lock-binding/1',
    status: 'passed',
    runtime,
    candidateSha256: binding.candidate.sha256,
    candidateIntegrity: binding.candidate.integrity,
    bytes: bytes.length,
    sha256: digest(bytes),
  });
}

function parsedLockInput(lockInput, label, parse) {
  if (Buffer.isBuffer(lockInput) || lockInput instanceof Uint8Array) {
    const bytes = Buffer.from(lockInput);
    return { bytes, value: parse(decodeUtf8(bytes, label)) };
  }
  if (typeof lockInput === 'string') {
    const bytes = Buffer.from(lockInput);
    return { bytes, value: parse(lockInput) };
  }
  assert.ok(lockInput && typeof lockInput === 'object' && !Array.isArray(lockInput), `${label} is malformed`);
  const bytes = Buffer.from(`${JSON.stringify(lockInput, null, 2)}\n`);
  return { bytes, value: lockInput };
}

function readConsumerPackageJson(projectRoot) {
  const file = path.join(projectRoot, 'package.json');
  const bytes = fs.readFileSync(file);
  return JSON.parse(decodeUtf8(bytes, 'consumer package.json'));
}

function stripJsonCommentsAndTrailingCommas(text) {
  return stripJsonTrailingCommas(stripJsonComments(text));
}

function stripJsonComments(text) {
  let output = '';
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const next = text[index + 1];
    if (lineComment) {
      if (character === '\n' || character === '\r') {
        lineComment = false;
        output += character;
      }
      continue;
    }
    if (blockComment) {
      if (character === '*' && next === '/') {
        blockComment = false;
        index += 1;
      } else if (character === '\n' || character === '\r') {
        output += character;
      }
      continue;
    }
    if (inString) {
      output += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      output += character;
      continue;
    }
    if (character === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (character === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    output += character;
  }
  assert.equal(inString, false, 'Bun consumer lock contains an unterminated string');
  assert.equal(blockComment, false, 'Bun consumer lock contains an unterminated comment');
  return output;
}

function stripJsonTrailingCommas(text) {
  let output = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      output += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      output += character;
      continue;
    }
    if (character === ',') {
      let lookahead = index + 1;
      while (/\s/u.test(text[lookahead] ?? '')) lookahead += 1;
      if (text[lookahead] === '}' || text[lookahead] === ']') continue;
    }
    output += character;
  }
  return output;
}

function candidateExportPath(value, subpath, label) {
  assert.ok(typeof value === 'string' && value.startsWith('./'), `${subpath} ${label} export is invalid`);
  const relative = value.slice(2);
  assert.ok(
    relative.length > 0 &&
      !path.isAbsolute(relative) &&
      !relative.includes('\\') &&
      relative.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
    `${subpath} ${label} export is unsafe`,
  );
  return relative;
}

function assertDeclarationExports(declaration, runtimeExports, subpath) {
  const names = new Set(publicDeclarationExports(declaration));
  for (const name of runtimeExports) {
    assert.ok(names.has(name), `${subpath} declaration does not expose runtime export ${name}`);
  }
}

function consumerImportNames(source, specifier) {
  const suffix = `from ${JSON.stringify(specifier)};`;
  const end = source.indexOf(suffix);
  assert.ok(end >= 0, `strict consumer import is missing: ${specifier}`);
  const start = source.lastIndexOf('import {', end);
  assert.ok(start >= 0, `strict consumer import block is malformed: ${specifier}`);
  const body = source.slice(start + 'import {'.length, end).replace(/\}\s*$/u, '');
  const names = body.split(',').filter((entry) => entry.trim() !== '').map((entry) => {
    const value = entry.trim().replace(/^type\s+/u, '');
    assert.match(value, /^[A-Za-z_$][\w$]*(?:\s+as\s+[A-Za-z_$][\w$]*)?$/u, `strict consumer import is malformed: ${value}`);
    return /\s+as\s+/u.test(value) ? value.split(/\s+as\s+/u)[0] : value;
  });
  return Object.freeze([...new Set(names)].sort());
}

function listRegularFiles(root) {
  const files = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      assert.ok(!entry.isSymbolicLink(), `installed package contains a symlink: ${absolute}`);
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile()) files.push(path.relative(root, absolute).split(path.sep).join('/'));
      else assert.fail(`installed package contains an unsupported entry: ${absolute}`);
    }
  }
  visit(root);
  return files.sort();
}

function digest(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function relativeSpecifier(projectRoot, candidatePath) {
  const relative = path.relative(projectRoot, path.resolve(candidatePath)).split(path.sep).join('/');
  return relative.startsWith('.') ? relative : `./${relative}`;
}
