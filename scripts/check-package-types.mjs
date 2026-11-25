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

for (const name of ['index', 'direct']) {
  const declaration = await readFile(resolve(root, `npm/dist/${name}.d.ts`), 'utf8');
  assert.ok(declaration.length > 0, `${name}.d.ts must not be empty`);
}

const consumer = await mkdtemp(resolve(tmpdir(), 'cdr3po-types-'));
try {
  await writeFile(
    resolve(consumer, 'consumer.ts'),
    `import { Cdr3poError, PACKAGE_NAME, type AnnotationRecord } from ${JSON.stringify(
      resolve(root, 'npm/dist/index.js'),
    )};
import {
  createDirectAnnotator,
  type CreateDirectAnnotatorOptions,
  type DirectAnnotator,
} from ${JSON.stringify(resolve(root, 'npm/dist/direct.js'))};

const options: CreateDirectAnnotatorOptions = {
  reference: { kind: 'custom', bytes: new Uint8Array([62, 120, 10, 65, 10]) },
};
const promise: Promise<DirectAnnotator> = createDirectAnnotator(options);
promise.then((annotator) => {
  const record: AnnotationRecord = annotator.annotate('ATGC');
  console.log(PACKAGE_NAME, record.schema, Cdr3poError.name);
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
