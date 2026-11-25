import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const execFileAsync = promisify(execFile);

for (const [subpath, descriptor] of Object.entries(packageJson.exports)) {
  assert.equal(typeof descriptor.import, 'string', `${subpath} must expose ESM`);
  assert.equal(typeof descriptor.types, 'string', `${subpath} must expose declarations`);
  await stat(resolve(root, descriptor.import));
  await stat(resolve(root, descriptor.types));
}

for (const name of ['index', 'direct', 'worker']) {
  const declaration = await readFile(resolve(root, `npm/dist/${name}.d.ts`), 'utf8');
  assert.ok(declaration.length > 0, `${name}.d.ts must not be empty`);
}

const consumer = await mkdtemp(resolve(tmpdir(), 'cdr3po-types-'));
try {
  await writeFile(
    resolve(consumer, 'consumer.ts'),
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
} from ${JSON.stringify(
      resolve(root, 'npm/dist/index.js'),
    )};
import {
  createDirectAnnotator,
  type CreateDirectAnnotatorOptions,
  type DirectAnnotator,
} from ${JSON.stringify(resolve(root, 'npm/dist/direct.js'))};
import {
  createWorkerAnnotator,
  type CreateWorkerAnnotatorOptions,
  type WorkerAnnotator,
} from ${JSON.stringify(resolve(root, 'npm/dist/worker.js'))};
import { INTERNAL_REFERENCE_MANIFEST } from ${JSON.stringify(
      resolve(root, 'npm/dist/metadata.js'),
    )};

const options: CreateDirectAnnotatorOptions = {
  reference: { kind: 'custom', bytes: new Uint8Array([62, 120, 10, 65, 10]) },
};
const promise: Promise<DirectAnnotator> = createDirectAnnotator(options);
const workerOptions: CreateWorkerAnnotatorOptions = { ...options, maxPending: 64 };
const workerPromise: Promise<WorkerAnnotator> = createWorkerAnnotator(workerOptions);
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
// @ts-expect-error Direct's internal manifest projection is deeply readonly
INTERNAL_REFERENCE_MANIFEST.packs[0].componentRights[0].status = 'mutated';
promise.then((annotator) => {
  const record: AnnotationRecord = annotator.annotate('ATGC');
  console.log(PACKAGE_NAME, record.schema, Cdr3poError.name);
  annotator.dispose();
});
workerPromise.then(async (annotator) => {
  const record: AnnotationRecord = await annotator.annotate('ATGC');
  console.log(record.schema);
  annotator.dispose();
});
`,
    'utf8',
  );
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
      resolve(consumer, 'consumer.ts'),
    ],
    { cwd: root },
  );
} finally {
  await rm(consumer, { recursive: true, force: true });
}

console.log('package declarations match exported ESM entry points');
