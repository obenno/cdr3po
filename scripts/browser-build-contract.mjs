import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sha256File } from './browser-validation-lib.mjs';

const exactRelocatedCopies = Object.freeze([
  ['npm/dist/cdr3po.wasm', 'assets/cdr3po/cdr3po.wasm'],
  ['references/human-bcr@1.fa.gz', 'assets/cdr3po/references/human-bcr@1.fa.gz'],
  ['references/mouse-bcr@1.fa.gz', 'assets/cdr3po/references/mouse-bcr@1.fa.gz'],
]);

export async function verifyBrowserBuild({ distRoot: distRootInput, installedRoot: installedRootInput }) {
  const distRoot = resolve(distRootInput);
  const installedRoot = resolve(installedRootInput);
  assert.ok((await stat(distRoot)).isDirectory(), 'browser dist root must exist');
  assert.ok((await stat(installedRoot)).isDirectory(), 'installed package root must exist');

  for (const installedPath of await listFiles(resolve(installedRoot, 'npm/dist'))) {
    await assertExactCopy(
      installedRoot,
      distRoot,
      `npm/dist/${installedPath}`,
      `vendor/cdr3po/npm/dist/${installedPath}`,
    );
  }
  for (const installedPath of [
    'references/human-bcr@1.fa.gz',
    'references/mouse-bcr@1.fa.gz',
  ]) {
    await assertExactCopy(installedRoot, distRoot, installedPath, `vendor/cdr3po/${installedPath}`);
  }
  for (const [installedPath, distPath] of exactRelocatedCopies) {
    await assertExactCopy(installedRoot, distRoot, installedPath, distPath);
  }

  const indexHtml = await readFile(resolve(distRoot, 'index.html'), 'utf8');
  for (const [specifier, path] of [
    ['@obenno/cdr3po', 'vendor/cdr3po/npm/dist/index.js'],
    ['@obenno/cdr3po/direct', 'vendor/cdr3po/npm/dist/direct.js'],
    ['@obenno/cdr3po/worker', 'vendor/cdr3po/npm/dist/worker.js'],
  ]) {
    assert.ok(indexHtml.includes(JSON.stringify(specifier)), `browser import map misses ${specifier}`);
    assert.ok(indexHtml.includes(path), `browser import map misses ${path}`);
  }
  assert.ok(indexHtml.includes('type="importmap"'), 'browser build must retain an import map');
  assert.ok(indexHtml.includes('type="module"'), 'browser build must retain an ESM entry point');

  const textualFiles = (await listFiles(distRoot)).filter((path) =>
    ['.html', '.js', '.mjs', '.cjs', '.css', '.json', '.txt', '.md', '.svg', '.map'].includes(
      extname(path).toLowerCase(),
    ),
  );
  const externalUrls = [];
  const sourceImports = [];
  for (const path of textualFiles) {
    const text = await readFile(resolve(distRoot, path), 'utf8');
    for (const match of text.matchAll(/https?:\/\/[^\s"'<>`)]+/gu)) {
      externalUrls.push({ path, url: match[0] });
    }
    for (const match of text.matchAll(/(?:from\s*|import\s*\(|import\s*)["']([^"']+)["']/gu)) {
      if (match[1].includes('/npm/src/') || match[1].startsWith('npm/src/')) {
        sourceImports.push({ path, specifier: match[1] });
      }
    }
  }
  assert.equal(
    externalUrls.length,
    0,
    `browser build contains an external URL: ${JSON.stringify(externalUrls)}`,
  );
  assert.equal(
    sourceImports.length,
    0,
    `browser build contains a package-source import: ${JSON.stringify(sourceImports)}`,
  );

  return Object.freeze({
    externalUrls: Object.freeze(externalUrls),
    assetDigests: Object.freeze({
      wasm: await sha256File(resolve(distRoot, 'assets/cdr3po/cdr3po.wasm')),
      human: await sha256File(resolve(distRoot, 'assets/cdr3po/references/human-bcr@1.fa.gz')),
      mouse: await sha256File(resolve(distRoot, 'assets/cdr3po/references/mouse-bcr@1.fa.gz')),
    }),
  });
}

async function assertExactCopy(installedRoot, distRoot, installedPath, distPath) {
  const [installedDigest, distDigest] = await Promise.all([
    sha256File(resolve(installedRoot, installedPath)),
    sha256File(resolve(distRoot, distPath)),
  ]);
  assert.equal(distDigest, installedDigest, `browser build asset drift: ${distPath}`);
}

async function listFiles(root) {
  const files = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'));
      else assert.fail(`browser build contains unsupported entry: ${path}`);
    }
  }
  await visit(root);
  return files.sort();
}

async function main() {
  const [distRoot, installedRoot] = process.argv.slice(2);
  assert.ok(distRoot && installedRoot, 'usage: browser-build-contract DIST_ROOT INSTALLED_PACKAGE_ROOT');
  console.log(JSON.stringify(await verifyBrowserBuild({ distRoot, installedRoot }), null, 2));
}

const invoked = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) await main();
