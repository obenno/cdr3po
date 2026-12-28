import assert from 'node:assert/strict';
import { lstat, readFile, readdir } from 'node:fs/promises';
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
  const distMeta = await lstat(distRoot);
  assert.ok(!distMeta.isSymbolicLink() && distMeta.isDirectory(), 'browser dist root must be a directory');
  const installedMeta = await lstat(installedRoot);
  assert.ok(!installedMeta.isSymbolicLink() && installedMeta.isDirectory(), 'installed package root must be a directory');
  const installedNpmMeta = await lstat(resolve(installedRoot, 'npm'));
  assert.ok(!installedNpmMeta.isSymbolicLink() && installedNpmMeta.isDirectory(), 'installed package npm root must be a directory');
  const installedDistRoot = resolve(installedRoot, 'npm/dist');
  const installedDistMeta = await lstat(installedDistRoot);
  assert.ok(!installedDistMeta.isSymbolicLink() && installedDistMeta.isDirectory(), 'installed package dist root must be a directory');

  const installedDistFiles = await listFiles(installedDistRoot);
  const vendorDistFiles = await listFiles(resolve(distRoot, 'vendor/cdr3po/npm/dist'));
  assert.deepEqual(
    vendorDistFiles,
    installedDistFiles,
    'browser build vendor/cdr3po/npm/dist inventory mismatch',
  );
  for (const installedPath of installedDistFiles) {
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
  const uncommentedHtml = indexHtml.replace(/<!--[\s\S]*?-->/gu, '');
  const scriptTags = [
    ...uncommentedHtml.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script>/giu),
  ];
  const importMapMatches = scriptTags.filter((match) =>
    /(?:^|\s)type\s*=\s*(?:"importmap"|'importmap'|importmap(?=\s|\/|$))/iu.test(match[1]),
  );
  assert.equal(importMapMatches.length, 1, 'browser build must retain an import map');
  let importMap;
  try {
    importMap = JSON.parse(importMapMatches[0][2]);
  } catch {
    assert.fail('browser import map must be valid JSON');
  }
  assert.ok(
    importMap &&
      typeof importMap === 'object' &&
      !Array.isArray(importMap) &&
      importMap.imports &&
      typeof importMap.imports === 'object' &&
      !Array.isArray(importMap.imports),
    'browser import map must define an imports object',
  );
  assert.deepEqual(
    Object.keys(importMap),
    ['imports'],
    'browser import map contains unexpected top-level keys',
  );
  const expectedImports = Object.freeze({
    '@axonflux/cdr3po-wasm': './vendor/cdr3po/npm/dist/index.js',
    '@axonflux/cdr3po-wasm/direct': './vendor/cdr3po/npm/dist/direct.js',
    '@axonflux/cdr3po-wasm/worker': './vendor/cdr3po/npm/dist/worker.js',
  });
  for (const [specifier, expectedPath] of Object.entries(expectedImports)) {
    const mapped = importMap.imports[specifier];
    assert.ok(typeof mapped === 'string', `browser import map misses ${specifier}`);
    assert.equal(
      mapped,
      expectedPath,
      `browser import map entry for ${specifier} must map to ${expectedPath}`,
    );
  }
  assert.deepEqual(
    Object.keys(importMap.imports).sort(),
    Object.keys(expectedImports).sort(),
    'browser import map contains unexpected entries',
  );
  assert.ok(
    scriptTags.some((match) =>
      /(?:^|\s)type\s*=\s*(?:"module"|'module'|module(?=\s|\/|$))/iu.test(match[1]),
    ),
    'browser build must retain an ESM entry point',
  );

  const textualFiles = (await listFiles(distRoot)).filter((path) =>
    ['.html', '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.css', '.json', '.txt', '.md', '.svg', '.map'].includes(
      extname(path).toLowerCase(),
    ),
  );
  const externalUrls = [];
  const sourceImports = [];
  for (const path of textualFiles) {
    const text = await readFile(resolve(distRoot, path), 'utf8');
    for (const match of text.matchAll(/(?:https?|wss?|ftp):(?:\/\/|\\\/\\\/)[^\s"'<>`)]+/giu)) {
      externalUrls.push({ path, url: match[0] });
    }
    for (const match of text.matchAll(
      /(?:["'`]|(?:href|src|action)\s*=\s*|url\(\s*)(\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d+)?(?:\/[^\s"'<>`)]*)?)/giu,
    )) {
      externalUrls.push({ path, url: match[1] });
    }
    for (const match of text.matchAll(/(?:from\s*|import\s*\(\s*|import\s*)["'`]([^"'`]+)["'`]/gu)) {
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
