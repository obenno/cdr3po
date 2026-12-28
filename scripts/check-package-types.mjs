import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distRoot = resolve(root, 'npm/dist');
const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const execFileAsync = promisify(execFile);

const publicDeclarationQueue = [];
for (const [subpath, descriptor] of Object.entries(packageJson.exports)) {
  assert.equal(typeof descriptor.import, 'string', `${subpath} must expose ESM`);
  assert.equal(typeof descriptor.types, 'string', `${subpath} must expose declarations`);
  await stat(resolve(root, descriptor.import));
  await stat(resolve(root, descriptor.types));
  publicDeclarationQueue.push(resolve(root, descriptor.types));
}

const scannedPublicDeclarations = new Set();
while (publicDeclarationQueue.length > 0) {
  const declarationPath = publicDeclarationQueue.shift();
  if (scannedPublicDeclarations.has(declarationPath)) continue;
  scannedPublicDeclarations.add(declarationPath);
  const relPath = relative(distRoot, declarationPath);
  assert.ok(
    relPath !== '' && relPath !== '..' && !relPath.startsWith(`..${sep}`) && !isAbsolute(relPath),
    `public declaration escapes npm/dist: ${declarationPath}`,
  );
  const declaration = await readFile(declarationPath, 'utf8');
  assert.ok(declaration.length > 0, `${relPath} must not be empty`);
  assert.doesNotMatch(
    declaration,
    /\bBufferSource\b/,
    `${relPath} must use ES2022 ArrayBuffer | ArrayBufferView instead of DOM-only BufferSource`,
  );
  assert.doesNotMatch(
    declaration,
    /['"]\.\/assets\.js['"]/,
    `${relPath} must not import internal ./assets.js declarations`,
  );
  assert.doesNotMatch(
    declaration,
    /Uint8Array<ArrayBuffer>/,
    `${relPath} must not emit TS 5.7+ Uint8Array<ArrayBuffer> syntax`,
  );
  assert.doesNotMatch(
    declaration,
    /\bAbortSignal\b/,
    `${relPath} must not emit DOM-only AbortSignal declarations`,
  );
  for (const match of declaration.matchAll(/\b(?:import|export)\b[^'"]*?\bfrom\s+['"](\.[^'"]+)['"]/gu)) {
    const specifier = match[1];
    const targetPath = resolve(
      dirname(declarationPath),
      specifier.endsWith('.js') ? `${specifier.slice(0, -3)}.d.ts` : specifier,
    );
    publicDeclarationQueue.push(targetPath);
  }
}
for (const expectedPublic of ['index.d.ts', 'direct.d.ts', 'worker.d.ts', 'contracts.d.ts']) {
  assert.ok(
    scannedPublicDeclarations.has(resolve(distRoot, expectedPublic)),
    `expected public declaration scan to include ${expectedPublic}`,
  );
}

const { stdout: packStdout } = await execFileAsync(
  'npm',
  ['pack', '--dry-run', '--json', '--ignore-scripts'],
  { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
);
const packReports = JSON.parse(packStdout);
assert.equal(packReports.length, 1, 'npm pack must report exactly one package');
const packedPaths = packReports[0].files.map(({ path }) => path);
assert.ok(packedPaths.length > 0, 'npm pack must report packed files');

const consumer = await mkdtemp(resolve(tmpdir(), 'cdr3po-types-'));
try {
  const installedPackage = resolve(consumer, 'node_modules/@axonflux/cdr3po-wasm');
  for (const relPath of packedPaths) {
    const destination = resolve(installedPackage, relPath);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(resolve(root, relPath), destination);
  }
  await writeFile(
    resolve(consumer, 'package.json'),
    `${JSON.stringify({ name: 'cdr3po-types-consumer', private: true, type: 'module' }, null, 2)}\n`,
    'utf8',
  );
  await writeFile(
    resolve(consumer, 'public-consumer.ts'),
    `import {
  CDR3PO_ERROR_CODES,
  COMPARED_FIELDS,
  COMPATIBILITY_PROFILES,
  Cdr3poError,
  PACKAGE_METADATA,
  PACKAGE_NAME,
  REFERENCE_PACKS,
  RUNTIME_LIMITS,
  type AnnotationRecord,
  type Organism,
  type ReceptorLocus,
} from '@axonflux/cdr3po-wasm';
// @ts-expect-error qualification provenance is no longer part of the SDK
import type { QualificationProvenance } from '@axonflux/cdr3po-wasm';
// @ts-expect-error caller query scope is no longer part of the SDK
import type { QueryScopeEvidence } from '@axonflux/cdr3po-wasm';
import {
  Cdr3poError as DirectCdr3poError,
  createDirectAnnotator,
  isCdr3poError as directIsCdr3poError,
  type AnnotationRecord as DirectAnnotationRecord,
  type CreateDirectAnnotatorOptions,
  type DirectAnnotator,
} from '@axonflux/cdr3po-wasm/direct';
import {
  Cdr3poError as WorkerCdr3poError,
  createWorkerAnnotator,
  isCdr3poError as workerIsCdr3poError,
  type AnnotationRecord as WorkerAnnotationRecord,
  type CreateWorkerAnnotatorOptions,
  type WorkerAnnotator,
} from '@axonflux/cdr3po-wasm/worker';

const options: CreateDirectAnnotatorOptions = {
  reference: { kind: 'custom', bytes: new Uint8Array([62, 120, 10, 65, 10]) },
};
const arrayBufferOptions: CreateDirectAnnotatorOptions = {
  reference: { kind: 'custom', bytes: new ArrayBuffer(8) },
};
const promise: Promise<DirectAnnotator> = createDirectAnnotator(options);
const promiseFromAb: Promise<DirectAnnotator> = createDirectAnnotator(arrayBufferOptions);
const workerOptions: CreateWorkerAnnotatorOptions = { ...options, maxPending: 64 };
const workerPromise: Promise<WorkerAnnotator> = createWorkerAnnotator(workerOptions);
const profileSchema: 'cdr3po.compatibility-profile/2' = COMPATIBILITY_PROFILES[0].schema;
const profileOrganism: Organism = COMPATIBILITY_PROFILES[0].organism;
const profileLocus: ReceptorLocus = COMPATIBILITY_PROFILES[0].loci[0];
// @ts-expect-error profiles no longer report qualification state
COMPATIBILITY_PROFILES[0].qualificationState;
// @ts-expect-error profiles no longer report evidence IDs
COMPATIBILITY_PROFILES[0].qualificationEvidenceId;
function checkRecord(record: AnnotationRecord) {
  const schema: 'cdr3po.annotation/3' = record.schema;
  const provenanceSchema: 'cdr3po.annotation-provenance/2' = record.provenance.schema;
  // @ts-expect-error annotations no longer report qualification
  record.provenance.qualification;
  // @ts-expect-error annotations no longer report caller organism
  record.provenance.organism;
  // @ts-expect-error annotations no longer report caller locus
  record.provenance.locus;
  console.log(schema, provenanceSchema, profileSchema, profileOrganism, profileLocus);
}
// @ts-expect-error public error metadata is readonly
CDR3PO_ERROR_CODES.push('QUERY_REQUIRED');
// @ts-expect-error compared fields are readonly
COMPARED_FIELDS[0] = 'mutated';
// @ts-expect-error profile arrays are readonly
COMPATIBILITY_PROFILES.splice(0, 1);
// @ts-expect-error nested profile metadata is readonly
COMPATIBILITY_PROFILES[0].trust4Baseline.commit = 'mutated';
// @ts-expect-error reference descriptors are readonly
REFERENCE_PACKS[0].asset = 'mutated';
// @ts-expect-error runtime limit descriptors are readonly
RUNTIME_LIMITS.queryBytes = 0;
// @ts-expect-error package metadata is readonly
PACKAGE_METADATA.version = '9.9.9';
promise.then((annotator) => {
  const record: AnnotationRecord = annotator.annotate('ATGC');
  const directRecord: DirectAnnotationRecord = record;
  checkRecord(directRecord);
  annotator.annotate({ sequence: 'ATGC' });
  // @ts-expect-error caller scope is no longer accepted on AnnotationRequest
  annotator.annotate({ sequence: 'ATGC', scope: { kind: 'unspecified' } });
  console.log(
    PACKAGE_NAME,
    directRecord.schema,
    Cdr3poError.name,
    DirectCdr3poError.name,
    directIsCdr3poError(new DirectCdr3poError({ code: 'QUERY_REQUIRED', operation: 'annotation.annotate', message: 'fixture', details: {} })),
  );
  annotator.dispose();
});
promiseFromAb.then((annotator) => {
  annotator.dispose();
});
workerPromise.then(async (annotator) => {
  const record: WorkerAnnotationRecord = await annotator.annotate('ATGC');
  checkRecord(record);
  await annotator.annotate({ sequence: 'ATGC' });
  // @ts-expect-error caller scope is no longer accepted on AnnotationRequest
  await annotator.annotate({ sequence: 'ATGC', scope: { kind: 'known', organism: 'human' } });
  console.log(
    record.schema,
    WorkerCdr3poError.name,
    workerIsCdr3poError(new WorkerCdr3poError({ code: 'QUERY_REQUIRED', operation: 'annotation.annotate', message: 'fixture', details: {} })),
  );
  annotator.dispose();
});
`,
    'utf8',
  );
  await writeFile(
    resolve(consumer, 'internal-consumer.ts'),
    `import { INTERNAL_REFERENCE_MANIFEST } from ${JSON.stringify(
      resolve(root, 'npm/dist/metadata.js'),
    )};

// @ts-expect-error Direct's internal manifest projection is deeply readonly
INTERNAL_REFERENCE_MANIFEST.packs[0].componentRights[0].status = 'mutated';
console.log(INTERNAL_REFERENCE_MANIFEST.schema);
`,
    'utf8',
  );

  for (const [moduleKind, moduleResolution] of [
    ['ES2022', 'Bundler'],
    ['NodeNext', 'NodeNext'],
  ]) {
    await execFileAsync(
      'tsc',
      [
        '--noEmit',
        '--strict',
        '--target',
        'ES2022',
        '--module',
        moduleKind,
        '--moduleResolution',
        moduleResolution,
        '--lib',
        'ES2022,DOM',
        resolve(consumer, 'public-consumer.ts'),
      ],
      { cwd: consumer },
    );
  }

  await execFileAsync(
    'tsc',
    [
      '--noEmit',
      '--strict',
      '--target',
      'ES2022',
      '--module',
      'ES2022',
      '--moduleResolution',
      'Bundler',
      '--lib',
      'ES2022,DOM',
      resolve(consumer, 'internal-consumer.ts'),
    ],
    { cwd: root },
  );
} finally {
  await rm(consumer, { recursive: true, force: true });
}

console.log('package declarations match exported ESM entry points');
