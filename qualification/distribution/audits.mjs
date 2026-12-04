import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  decodeUtf8,
  FINAL_PACKAGE,
  FINAL_VERSION,
  PUBLICATION_STATUS,
  inspectCandidateTarball,
} from './binding.mjs';
import { descriptorPath, identityForBytes, openDirectoryPath, openRegularFilePath, readBoundedFileDescriptor } from '../controlled-files.mjs';

const PROHIBITED_PATH =
  /(^|\/)(?:\.git|\.github|node_modules|coverage|target|qualification|corpus|oracle|downloads?|source-download|rights-research|legal-research|research-capture|private|cache|tmp|temp)(?:\/|$)/iu;
const PROHIBITED_EXTENSION = /\.(?:map|csv|tsv|fastq|fq|airr|log|pem|key|p12|pfx|env)(?:\.gz)?$/iu;
const PROHIBITED_FILENAME = /(?:query\.fa|stderr|comparator|one-query|credential|secret|token|history)/iu;
const SOURCE_MAP_REFERENCE = /(?:sourceMappingURL\s*=|data:application\/json|data:text\/javascript)/iu;
const NESTED_ARCHIVE = /\.(?:tgz|tar|zip|7z|rar|gz|bz2|xz)$/iu;

const PROHIBITED_COMMAND_PATTERNS = Object.freeze([
  /\bnpm\s+(?:publish|stage\s+publish|dist-tag)\b/iu,
  /\b(?:git\s+push|git\s+lfs\s+push|gh\s+release|gh\s+(?:issue|pr)\s+.*(?:attach|upload))\b/iu,
  /\b(?:docker|podman|oras|skopeo|helm)\s+(?:push|publish)\b/iu,
  /\b(?:aws\s+s3|gsutil|rclone|scp|sftp|rsync)\b/iu,
  /\b(?:vercel|netlify|wrangler|firebase|surge)\s+(?:deploy|publish)\b/iu,
  /\b(?:curl|wget)\b[^\n]*(?:--upload-file|-T\s|--data-binary\s*@)/iu,
  /\bnpm\s+pack\b(?![^\n]*--dry-run)/iu,
]);

const NETWORK_BOOTSTRAP_COMMAND_PATTERNS = Object.freeze([
  /\bnpm\s+(?:ci|install|i|add)\b/iu,
  /\bbun\s+(?:install|add)\b/iu,
  /\b(?:npx|bunx)\b/iu,
]);

const NPM_CLI_BASENAMES = new Set(['npm', 'npm-cli.js', 'npm-cli.cjs']);
const REQUIRED_DIGEST_CATEGORIES = [
  'references', 'corpus', 'oracle-inputs', 'oracle-outputs', 'upstream-downloads', 'rights-captures',
];
const APPROVED_REFERENCE_PATHS = new Set([
  'references/human-bcr@1.fa.gz', 'references/mouse-bcr@1.fa.gz',
]);

export function auditCandidateLeaks({ candidatePath, controlledDigestIndexPath, controlledDigestIndex } = {}) {
  const candidate = fs.readFileSync(candidatePath);
  const inventory = inspectCandidateTarball(candidate);
  const digestIndexRecord = controlledDigestIndex ?? (controlledDigestIndexPath
    ? readControlledDigestIndex(controlledDigestIndexPath)
    : null);
  const digestIndex = prepareDigestScan(digestIndexRecord?.value ?? { entries: [] });
  const matches = [];
  let scannedBytes = 0;
  for (const relative of inventory.paths) {
    const bytes = inventory.contents.get(relative);
    scannedBytes += bytes.length;
    if (PROHIBITED_PATH.test(relative)) matches.push({ path: relative, rule: 'prohibited-path' });
    if (PROHIBITED_EXTENSION.test(relative)) matches.push({ path: relative, rule: 'prohibited-extension' });
    if (PROHIBITED_FILENAME.test(relative)) matches.push({ path: relative, rule: 'prohibited-filename' });
    if (NESTED_ARCHIVE.test(relative) && !relative.endsWith('.fa.gz')) {
      matches.push({ path: relative, rule: 'nested-archive' });
    }
    if (isTextCandidate(relative, bytes)) {
      const text = decodeUtf8(bytes, `candidate text file ${relative}`);
      if (SOURCE_MAP_REFERENCE.test(text)) matches.push({ path: relative, rule: 'source-map-or-data-url' });
      if (unexpectedEncodedPayload(text)) matches.push({ path: relative, rule: 'unexpected-encoded-payload' });
      if (/\b(?:BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/u.test(text)) {
        matches.push({ path: relative, rule: 'credential-pattern' });
      }
    }
    scanControlledDigests(digestIndex, bytes, sha256(bytes), relative, matches, { packageFile: true });
  }
  assert.deepEqual(matches, [], `candidate leak audit found ${matches.length} prohibited match(es)`);
  return Object.freeze({
    schema: 'cdr3po.package-leak-audit/1',
    status: 'passed',
    candidateSha256: sha256(candidate),
    filesScanned: inventory.paths.length,
    bytesScanned: scannedBytes,
    controlledDigestIndex: digestIndexRecord?.identity ?? null,
    rules: Object.freeze([
      'prohibited-path',
      'prohibited-extension',
      'prohibited-filename',
      'nested-archive',
      'source-map-or-data-url',
      'unexpected-encoded-payload',
      'credential-pattern',
      'controlled-exact-digest',
      'controlled-chunk-digest',
    ]),
    matches: Object.freeze([]),
  });
}

export function auditGeneratedEvidence({
  root,
  controlledDigestIndexPath,
  controlledDigestIndex,
  excludedPaths = [],
  excludedFiles = [],
} = {}) {
  const evidenceRoot = path.resolve(root);
  const digestIndexRecord = controlledDigestIndex ?? (controlledDigestIndexPath
    ? readControlledDigestIndex(controlledDigestIndexPath)
    : null);
  const digestIndex = prepareDigestScan(digestIndexRecord?.value ?? { entries: [] });
  const excluded = new Set(excludedPaths.map((entry) => path.resolve(entry)));
  const excludedFileSet = new Set(excludedFiles.map((entry) => path.resolve(entry)));
  const files = [];
  const matches = [];
  let scannedBytes = 0;
  const rootFd = openDirectoryPath(evidenceRoot);
  try {
    visitEvidence(rootFd, evidenceRoot, excluded, excludedFileSet, (file, bytes) => {
      const relative = path.relative(evidenceRoot, file).split(path.sep).join('/');
      scannedBytes += bytes.length;
      const fileSha256 = sha256(bytes);
      files.push({ path: relative, bytes: bytes.length, sha256: fileSha256 });
      if (isTextCandidate(relative, bytes)) {
        const text = decodeUtf8(bytes, `generated evidence text file ${relative}`);
        if (/\b(?:BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/u.test(text)) {
          matches.push({ path: relative, rule: 'credential-pattern' });
        }
      }
      scanControlledDigests(digestIndex, bytes, fileSha256, relative, matches, { packageFile: false });
    });
    assert.equal(fs.readlinkSync(descriptorPath(rootFd)), evidenceRoot, 'generated evidence root changed during audit');
  } finally {
    fs.closeSync(rootFd);
  }
  assert.ok(matches.length === 0, `generated evidence leak audit found ${matches.length} prohibited match(es)`);
  files.sort((left, right) => left.path.localeCompare(right.path));
  return Object.freeze({
    schema: 'cdr3po.generated-evidence-leak-audit/1',
    status: 'passed',
    root: evidenceRoot,
    filesScanned: files.length,
    bytesScanned: scannedBytes,
    aggregateSha256: sha256(Buffer.from(files.map((entry) => `${entry.path}\0${entry.bytes}\0${entry.sha256}\n`).join(''))),
    controlledDigestIndex: digestIndexRecord?.identity ?? null,
    excludedPaths: Object.freeze([...excluded].sort()),
    excludedFiles: Object.freeze([...excludedFileSet].sort()),
    rules: Object.freeze([
      'credential-pattern',
      'controlled-exact-digest',
      'controlled-chunk-digest',
    ]),
    matches: Object.freeze([]),
  });
}

export function auditMetadataAndRights(binding, cargoManifestPath) {
  const { packageJson, manifest, inventory } = binding;
  assert.ok(
    typeof cargoManifestPath === 'string' && cargoManifestPath.length > 0,
    'Cargo manifest path is required',
  );
  const cargoManifest = parseCargoPackageManifest(cargoManifestPath);
  assert.equal(cargoManifest.name, 'cdr3po', 'Cargo package name drift');
  assert.equal(cargoManifest.version, FINAL_VERSION, 'Cargo package version drift');
  assert.equal(packageJson.name, FINAL_PACKAGE, 'package metadata name drift');
  assert.equal(packageJson.version, FINAL_VERSION, 'package metadata version drift');
  assert.equal(manifest.package?.version, FINAL_VERSION, 'manifest package version drift');
  assert.equal(manifest.packageVersion, FINAL_VERSION, 'manifest packageVersion drift');
  assert.equal(manifest.publication?.status, PUBLICATION_STATUS, 'manifest publication status drift');
  assert.equal(manifest.publication?.researchOnly, true, 'manifest research-only status drift');
  const metadataBytes = inventory.contents.get('npm/dist/metadata.js');
  const metadataSource = metadataBytes === undefined
    ? undefined
    : decodeUtf8(metadataBytes, 'packed runtime metadata module');
  assert.ok(metadataSource, 'runtime metadata module is missing');
  assert.match(metadataSource, /VERSION\s*=\s*["']1\.0\.0["']/u, 'runtime metadata version drift');
  assert.ok(metadataSource.includes(PUBLICATION_STATUS), 'runtime metadata publication status drift');
  assert.ok(metadataSource.includes('iupac-query-preparation/1'), 'runtime metadata query policy drift');
  assert.ok(metadataSource.includes('runtime-limits/1'), 'runtime metadata limit policy drift');
  assert.ok(manifest.packs?.length === 2, 'manifest pack count drift');
  const componentRights = Object.fromEntries(
    manifest.packs.flatMap((pack) =>
      (pack.componentRights ?? []).map((entry) => [`${pack.id}:${entry.component}`, entry.status]),
    ),
  );
  assert.equal(
    componentRights['human-bcr@1:imgt-derived-vdj'],
    'APPROVED_FOR_PUBLIC_NPM',
  );
  assert.equal(
    componentRights['mouse-bcr@1:imgt-derived-vdj'],
    'APPROVED_FOR_PUBLIC_NPM',
  );
  assert.equal(
    componentRights['human-bcr@1:human-coordinate-derived-c'],
    'APPROVED_FOR_PUBLIC_NPM',
  );
  assert.equal(componentRights['mouse-bcr@1:mouse-c'], 'APPROVED_FOR_PUBLIC_NPM');
  for (const pack of manifest.packs) {
    assert.deepEqual(pack.rightsEvidenceIds, ['trust4-npm-rights-review-2026-12-03'], `${pack.id} accepted rights evidence mismatch`);
    assert.equal(pack.rightsDecision, 'APPROVED_FOR_PUBLIC_NPM', `${pack.id} rights decision drift`);
    assert.equal(pack.researchOnly, true, `${pack.id} research-only status drift`);
  }
  const exportChecks = Object.entries(packageJson.exports ?? {}).map(([subpath, descriptor]) => {
    assert.ok(typeof descriptor.import === 'string', `${subpath} ESM export is missing`);
    assert.ok(typeof descriptor.types === 'string', `${subpath} declaration export is missing`);
    const runtime = descriptor.import.replace(/^\.\//u, '');
    const types = descriptor.types.replace(/^\.\//u, '');
    assert.ok(inventory.paths.includes(runtime), `${subpath} runtime export is absent from the candidate`);
    assert.ok(inventory.paths.includes(types), `${subpath} declaration export is absent from the candidate`);
    assertNoSourceTreeBypass(inventory.contents.get(runtime), runtime);
    assertNoSourceTreeBypass(inventory.contents.get(types), types);
    return { subpath, runtime, types };
  });
  assert.deepEqual(
    exportChecks.map(({ subpath }) => subpath),
    ['.', './direct', './worker'],
    'public export map drift',
  );
  const requiredClauses = {
    'README.md': [/research(?: use)?[ -]only/iu, /not validated for clinical diagnosis or treatment/iu],
    'NOTICE': [
      /research(?: use)?[ -]only/iu,
      /not validated for clinical diagnosis or treatment/iu,
      /no (?:sponsorship, affiliation, or )?endorsement/iu,
      /modification/iu,
      /requested IMGT and IMGT\/GENE-DB citations/iu,
      /GRCh38\/GENCODE\/INSDC\/NCBI provenance/iu,
      /TRUST4/iu,
    ],
    'LICENSES.md': [
      /research-only/iu,
      /not validated for clinical diagnosis or treatment/iu,
      /requested IMGT and IMGT\/GENE-DB citations/iu,
      /modification notice/iu,
      /no-endorsement wording/iu,
      /TRUST4/iu,
    ],
  };
  const clauses = {};
  for (const [relative, patterns] of Object.entries(requiredClauses)) {
    assert.ok(inventory.contents.has(relative), `required rights document is missing: ${relative}`);
    const text = decodeUtf8(inventory.contents.get(relative), `packed rights document ${relative}`)
      .replace(/\s+/gu, ' ');
    clauses[relative] = patterns.map((pattern) => {
      assert.match(text, pattern, `${relative} is missing required rights language`);
      return pattern.source;
    });
  }
  return Object.freeze({
    schema: 'cdr3po.metadata-rights-audit/1',
    status: 'passed',
    cargo: Object.freeze({
      manifest: Object.freeze({ path: path.resolve(cargoManifestPath), ...measurement(cargoManifestPath) }),
      name: cargoManifest.name,
      version: cargoManifest.version,
    }),
    package: { name: packageJson.name, version: packageJson.version },
    exports: Object.freeze(exportChecks),
    manifestSha256: inventory.files['references/manifest.json'].sha256,
    componentRights: Object.freeze(componentRights),
    acceptedPackRightsEvidence: true,
    publicationStatus: PUBLICATION_STATUS,
    policies: Object.freeze({
      queryPreparation: 'iupac-query-preparation/1',
      runtimeLimits: 'runtime-limits/1',
    }),
    clauses: Object.freeze(clauses),
  });
}

function parseCargoPackageManifest(file) {
  const bytes = fs.readFileSync(file);
  const text = decodeUtf8(bytes, 'Cargo manifest');
  let section;
  const values = {};
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = stripTomlComment(rawLine).trim();
    if (line === '') continue;
    const sectionMatch = /^\[([^\]]+)\]$/u.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      continue;
    }
    if (section !== 'package') continue;
    const assignment = /^(name|version)\s*=\s*(["'])([^"']+)\2$/u.exec(line);
    if (assignment) values[assignment[1]] = assignment[3];
  }
  assert.ok(typeof values.name === 'string', 'Cargo package name is missing');
  assert.ok(typeof values.version === 'string', 'Cargo package version is missing');
  return Object.freeze(values);
}

function stripTomlComment(line) {
  let inString;
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (inString !== undefined) {
      if (inString === '"' && escaped) escaped = false;
      else if (inString === '"' && character === '\\') escaped = true;
      else if (character === inString) inString = undefined;
      continue;
    }
    if (character === '"' || character === "'") inString = character;
    else if (character === '#') return line.slice(0, index);
  }
  return line;
}

export function auditNoUpload(
  commandManifest,
  {
    browserRequests = [],
    networkBootstrapAuthorization = null,
    configurationFiles = [],
  } = {},
) {
  assert.equal(commandManifest?.schema, 'cdr3po.distribution-command-manifest/1', 'command manifest schema drift');
  assert.deepEqual(
    Object.keys(commandManifest).sort(),
    ['commands', 'schema'].sort(),
    'command manifest keys drift',
  );
  assert.ok(Array.isArray(commandManifest.commands), 'command manifest commands are missing');
  const violations = [];
  const commands = commandManifest.commands.map((command, index) => {
    assert.ok(command && typeof command === 'object' && !Array.isArray(command), `command ${index} is malformed`);
    assert.deepEqual(
      Object.keys(command).sort(),
      ['argv', 'bindAddress', 'cwd', 'environment'].filter((key) => key in command).sort(),
      `command ${index} keys drift`,
    );
    assert.ok(Array.isArray(command.argv) && command.argv.length > 0, `command ${index} argv is missing`);
    assert.ok(command.argv.every((entry) => typeof entry === 'string'), `command ${index} argv is malformed`);
    assert.ok(typeof command.cwd === 'string' && command.cwd.length > 0, `command ${index} cwd is missing`);
    assert.ok(
      command.environment && typeof command.environment === 'object' && !Array.isArray(command.environment),
      `command ${index} environment is missing`,
    );
    assert.ok(
      Object.values(command.environment).every((entry) => typeof entry === 'string'),
      `command ${index} environment is malformed`,
    );
    const effectiveArgv = effectiveCommandArgv(command.argv);
    const rendered = effectiveArgv.join(' ');
    for (const pattern of PROHIBITED_COMMAND_PATTERNS) {
      if (pattern.test(rendered)) violations.push({ command: index, rule: pattern.source });
    }
    for (const pattern of NETWORK_BOOTSTRAP_COMMAND_PATTERNS) {
      if (!pattern.test(rendered)) continue;
      const authorized = command.argv.includes('--offline') ||
        (networkBootstrapAuthorization?.status === 'APPROVED' &&
          networkBootstrapAuthorization.commandIndexes?.includes(index));
      if (!authorized) violations.push({ command: index, rule: 'unauthorized-network-bootstrap' });
    }
    if (command.bindAddress !== undefined && command.bindAddress !== '127.0.0.1') {
      violations.push({ command: index, rule: 'non-loopback-bind' });
    }
    return {
      argv: [...command.argv],
      effectiveArgv,
      cwd: path.resolve(command.cwd),
      environment: Object.fromEntries(Object.entries(command.environment).sort()),
      ...(command.bindAddress === undefined ? {} : { bindAddress: command.bindAddress }),
    };
  });
  const requestOrigins = new Set();
  for (const request of browserRequests) {
    const url = new URL(typeof request === 'string' ? request : request.url);
    requestOrigins.add(url.origin);
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
      violations.push({ request: url.origin, rule: 'external-browser-origin' });
    }
  }
  const configurations = configurationFiles.map((file, index) => {
    assert.ok(typeof file === 'string' && file.length > 0, `configuration ${index} path is invalid`);
    const absolute = path.resolve(file);
    const metadata = fs.statSync(absolute);
    assert.ok(metadata.isFile(), `configuration ${index} is not a regular file`);
    const bytes = fs.readFileSync(absolute);
    const text = decodeUtf8(bytes, `no-upload configuration ${absolute}`);
    for (const pattern of PROHIBITED_COMMAND_PATTERNS) {
      if (pattern.test(text)) violations.push({ configuration: absolute, rule: pattern.source });
    }
    return Object.freeze({
      path: absolute,
      bytes: bytes.length,
      sha256: sha256(bytes),
    });
  });
  assert.deepEqual(violations, [], `no-upload audit found ${violations.length} violation(s)`);
  return Object.freeze({
    schema: 'cdr3po.no-upload-audit/1',
    status: 'passed',
    commands: Object.freeze(commands),
    browserOrigins: Object.freeze([...requestOrigins].sort()),
    configurations: Object.freeze(configurations),
    networkBootstrapAuthorization,
    violations: Object.freeze([]),
  });
}

function effectiveCommandArgv(argv) {
  const executable = path.basename(argv[0]).toLowerCase();
  if (
    argv.length >= 3 &&
    /^(?:node|node\.exe)$/u.test(executable) &&
    NPM_CLI_BASENAMES.has(path.basename(argv[1]).toLowerCase())
  ) {
    return ['npm', ...argv.slice(2)];
  }
  if (NPM_CLI_BASENAMES.has(executable)) return ['npm', ...argv.slice(1)];
  return [...argv];
}

export function readControlledDigestIndex(file, reviewedIdentity) {
  const absolute = path.resolve(file);
  const descriptor = openRegularFilePath(absolute);
  let bytes;
  try {
    bytes = readBoundedFileDescriptor(descriptor, 16 * 1024 * 1024, 'controlled digest index');
  } finally {
    fs.closeSync(descriptor);
  }
  const identity = identityForBytes(bytes);
  if (reviewedIdentity) assert.deepEqual(identity, reviewedIdentity, 'controlled digest index differs from review');
  let value;
  try { value = JSON.parse(decodeUtf8(bytes, 'controlled digest index')); } catch {
    throw new Error('controlled digest index must be valid UTF-8 JSON');
  }
  assert.equal(value?.schema, 'cdr3po.controlled-digest-index/1', 'controlled digest index schema drift');
  assert.ok(Array.isArray(value.entries), 'controlled digest index entries are missing');
  const entries = Object.freeze(value.entries.map((entry) => {
    assert.ok(typeof entry?.evidenceId === 'string' && /^[A-Za-z0-9_.:/@-]{1,160}$/u.test(entry.evidenceId),
      'controlled digest evidence ID is malformed');
    assert.ok(typeof entry.category === 'string' && /^[a-z0-9-]{1,64}$/u.test(entry.category),
      'controlled digest category is malformed');
    assert.ok(/^[0-9a-f]{64}$/u.test(entry.sha256), 'controlled digest SHA-256 is malformed');
    assert.ok(Array.isArray(entry.approvedPackagePaths) && entry.approvedPackagePaths.every((relative) =>
      entry.category === 'references' && APPROVED_REFERENCE_PATHS.has(relative)), 'controlled package exception is invalid');
    assert.ok(Array.isArray(entry.chunkSha256), 'controlled digest chunk list is missing');
    const chunkSha256 = Object.freeze(entry.chunkSha256.map((chunk) => {
      assert.ok(Number.isSafeInteger(chunk?.bytes) && chunk.bytes > 0 && chunk.bytes <= 64 * 1024 * 1024,
        'controlled digest chunk size is malformed');
      assert.ok(/^[0-9a-f]{64}$/u.test(chunk.sha256), 'controlled digest chunk SHA-256 is malformed');
      return Object.freeze({ bytes: chunk.bytes, sha256: chunk.sha256 });
    }));
    return Object.freeze({
      evidenceId: entry.evidenceId,
      category: entry.category,
      sha256: entry.sha256,
      approvedPackagePaths: Object.freeze([...entry.approvedPackagePaths]),
      chunkSha256,
    });
  }));
  if (reviewedIdentity) {
    const covered = new Set(entries.filter((entry) => entry.chunkSha256.length > 0).map((entry) => entry.category));
    assert.ok(REQUIRED_DIGEST_CATEGORIES.every((category) => covered.has(category)),
      'controlled digest index lacks required category coverage and chunk fingerprints');
  }
  return Object.freeze({
    identity: Object.freeze({ path: absolute, ...identity }),
    value: Object.freeze({ schema: value.schema, entries }),
  });
}

function visitEvidence(fd, directory, excluded, excludedFiles, visitFile) {
  for (const entry of fs.readdirSync(descriptorPath(fd), { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (excluded.has(absolute) || excludedFiles.has(absolute)) continue;
    assert.ok(entry.isDirectory() || entry.isFile(), 'generated evidence contains an unsupported entry or symlink');
    const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW |
      (entry.isDirectory() ? fs.constants.O_DIRECTORY : fs.constants.O_NONBLOCK);
    const child = fs.openSync(path.join(descriptorPath(fd), entry.name), flags);
    try {
      assert.equal(fs.readlinkSync(descriptorPath(child)), absolute, 'generated evidence path changed during audit');
      if (entry.isDirectory()) visitEvidence(child, absolute, excluded, excludedFiles, visitFile);
      else visitFile(absolute, readBoundedFileDescriptor(child, 64 * 1024 * 1024, 'generated evidence'));
    } finally {
      fs.closeSync(child);
    }
  }
}

function prepareDigestScan({ entries }) {
  const exact = new Map();
  const byLength = new Map();
  let order = 0;
  function add(index, digest, entry) {
    if (!index.has(digest)) index.set(digest, []);
    index.get(digest).push({ entry, order: order++ });
  }
  for (const entry of entries) {
    add(exact, entry.sha256, entry);
    for (const chunk of entry.chunkSha256) {
      if (!byLength.has(chunk.bytes)) byLength.set(chunk.bytes, new Map());
      add(byLength.get(chunk.bytes), chunk.sha256, entry);
    }
  }
  return { exact, byLength };
}

function scanControlledDigests(index, bytes, fileSha256, relative, matches, { packageFile }) {
  const findings = [];
  function record(owners, rule, details) {
    for (const { entry, order } of owners) {
      if (packageFile && entry.sha256 === fileSha256 && entry.approvedPackagePaths.includes(relative)) continue;
      const match = { path: relative, rule, evidenceId: entry.evidenceId, category: entry.category, ...details };
      findings.push({ order, match });
    }
  }
  const exact = index.exact.get(fileSha256);
  if (exact) record(exact, 'controlled-exact-digest');
  for (const [size, digests] of index.byLength) {
    const seen = new Set();
    const last = bytes.length - size;
    for (let offset = 0; offset <= last; offset += 1) {
      const digest = last === 0 ? fileSha256 : sha256(bytes.subarray(offset, offset + size));
      const owners = digests.get(digest);
      if (!owners || seen.has(digest)) continue;
      record(owners, 'controlled-chunk-digest', packageFile ? { offset, bytes: size } : { bytes: size });
      seen.add(digest);
      if (seen.size === digests.size) break;
    }
  }
  // Discovery is window-first; reports are entry-first, exact then chunks in declaration order.
  findings.sort((left, right) => left.order - right.order);
  for (const { match } of findings) matches.push(match);
}

function isTextCandidate(relative, bytes) {
  if (/\.(?:js|mjs|cjs|ts|json|md|txt|d\.ts)$/iu.test(relative)) return true;
  return bytes.length <= 64 * 1024 && !bytes.includes(0);
}

function unexpectedEncodedPayload(text) {
  const stripped = text
    .replace(/sha(?:1|256|512)-[A-Za-z0-9+/=]+/gu, '')
    .replace(/\b[0-9a-f]{40}\b/giu, '')
    .replace(/\b[0-9a-f]{64}\b/giu, '')
    .replace(/\b[0-9a-f]{128}\b/giu, '');
  return /(?:^|[^A-Za-z0-9+/])(?:[A-Za-z0-9+/]{160,}={0,2})(?:$|[^A-Za-z0-9+/])/u.test(stripped) ||
    /(?:^|[^0-9a-f])(?:[0-9a-f]{320,})(?:$|[^0-9a-f])/iu.test(stripped);
}

function assertNoSourceTreeBypass(bytes, relative) {
  const text = decodeUtf8(bytes, `packed source file ${relative}`);
  assert.doesNotMatch(text, /(?:^|["'])\/home\//u, `${relative} contains a repository absolute path`);
  assert.doesNotMatch(text, /(?:^|["'])\.\.\/\.\.\/npm\/src\//u, `${relative} imports npm/src`);
  assert.doesNotMatch(text, /(?:^|["'])\.\.\/\.\.\/npm\/dist\//u, `${relative} bypasses the export map`);
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
