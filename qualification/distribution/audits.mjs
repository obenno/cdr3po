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
import { MAX_CANDIDATE_TAR_BYTES } from '../candidate/pack-tar.mjs';

const PROHIBITED_PATH =
  /(^|\/)(?:\.git|\.github|node_modules|coverage|target|qualification|corpus|oracle|downloads?|source-download|rights-research|legal-research|research-capture|private|cache|tmp|temp)(?:\/|$)/iu;
const PROHIBITED_EXTENSION = /\.(?:map|csv|tsv|fastq|fq|airr|log|pem|key|p12|pfx|env)(?:\.gz)?$/iu;
const PROHIBITED_FILENAME = /(?:query\.fa|stderr|comparator|one-query|credential|secret|token|history)/iu;
const SOURCE_MAP_REFERENCE = /(?:sourceMappingURL\s*=|data:application\/json|data:text\/javascript)/iu;
const NESTED_ARCHIVE = /\.(?:tgz|tar|zip|7z|rar|gz|bz2|xz)$/iu;
const CREDENTIAL_PATTERN =
  /\b(?:BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|npm_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/u;
const KNOWN_TEXT_FILE =
  /(?:^|\/)(?:NOTICE|LICENSE|trace\.\d+)$|\.(?:js|mjs|cjs|ts|mts|cts|d\.ts|json|md|txt|log|sha256|html|css|svg|toml|yml|yaml)$/iu;
const MAX_CARGO_MANIFEST_BYTES = 1024 * 1024;
const MAX_CONFIGURATION_FILE_BYTES = 16 * 1024 * 1024;

const PROHIBITED_COMMAND_PATTERNS = Object.freeze([
  /\b(?:npm|npm-cli\.js|npm-cli\.cjs)\s+(?:-\S+\s+)*(?:publish|stage\s+publish|dist-tags?|unpublish|exec|x)\b/iu,
  /\b(?:npx(?:\.exe)?|npx-cli\.js|npx-cli\.cjs|bunx(?:\.exe)?)\b/iu,
  /\bbun(?:\.exe)?\s+(?:-\S+\s+)*(?:publish|pm\s+(?:pack|publish)|x)\b/iu,
  /\b(?:git(?:\.exe)?\s+(?:-\S+\s+)*(?:push|lfs\s+push)|gh\s+(?:-\S+\s+)*(?:release|(?:issue|pr)\s+.*(?:attach|upload)))\b/iu,
  /\b(?:docker|podman|oras|skopeo|helm)\s+(?:-\S+\s+)*(?:push|publish)\b/iu,
  /\b(?:aws\s+(?:-\S+\s+)*s3(?:api)?|gsutil|rclone|scp|sftp|rsync)\b/iu,
  /\b(?:vercel|netlify|wrangler|firebase|surge)\s+(?:-\S+\s+)*(?:deploy|publish)\b/iu,
  /\bcurl\b[^\n]*(?:--upload-file(?:=|\s)|(?:^|\s)-[A-Za-z]*T(?:\s|\S)|--data(?:-(?:raw|binary|ascii|urlencode))?(?:=|\s)|--json(?:=|\s)|(?:^|\s)-[A-Za-z]*d(?:\s|\S)|(?:^|\s)-[A-Za-z]*F(?:\s|\S)|--form(?:-string)?(?:=|\s)|(?:^|\s)-[A-Za-z]*K(?:\s|\S)|--config(?:=|\s)|(?:(?:^|\s)-[A-Za-z]*X|--request)(?:=|\s+)(?:POST|PUT|PATCH)\b)/u,
  /\bwget\b[^\n]*(?:--post-file(?:=|\s)|--post-data(?:=|\s)|--body-file(?:=|\s)|--body-data(?:=|\s)|--method(?:=|\s+)(?:POST|PUT|PATCH)\b)/iu,
  /\b(?:npm|npm-cli\.js|npm-cli\.cjs)\s+(?:-\S+\s+)*pack\b(?:(?![^\n"'`;|&)]*\s--dry-run(?:=true)?(?=\s|["'`;|&)]|$))|(?=[^\n"'`;|&)]*\s(?:--dry-run(?:=false|\s+false)|--no-dry-run(?:=[^\s"'`;|&)]+)?)(?=\s|["'`;|&)]|$)))/iu,
]);

const NPM_CLI_BASENAMES = new Set(['npm', 'npm.exe', 'npm-cli.js', 'npm-cli.cjs']);
const NPX_CLI_BASENAMES = new Set(['npx', 'npx.exe', 'npx-cli.js', 'npx-cli.cjs']);
const SHELL_WRAPPER_BASENAMES = new Set(['sh', 'bash', 'dash', 'zsh', 'ash', 'ksh']);
const NODE_PRELOAD_FLAGS = new Set(['-r', '--require', '--import']);
const BUN_PRELOAD_FLAGS = new Set(['-r', '--preload']);
const NODE_EVAL_FLAGS = new Set(['-e', '--eval', '-p', '--print']);
const NODE_VALUE_FLAGS = new Set([
  '-C', '--conditions',
  '-r', '--require',
  '--import',
  '--loader', '--experimental-loader',
  '--env-file', '--env-file-if-exists',
  '--input-type',
  '--redirect-warnings',
  '--diagnostic-dir',
  '--report-directory', '--report-filename', '--report-signal',
  '--cpu-prof-dir', '--cpu-prof-interval', '--cpu-prof-name',
  '--heap-prof-dir', '--heap-prof-interval', '--heap-prof-name',
  '--heapsnapshot-signal',
  '--trace-event-categories', '--trace-event-file-pattern',
  '--max-http-header-size',
  '--dns-result-order',
  '--network-family-autoselection-attempt-timeout',
  '--openssl-config', '--tls-cipher-list', '--secure-heap', '--secure-heap-min',
  '--title',
  '--icu-data-dir',
  '--experimental-policy', '--policy-integrity',
  '--watch-path', '--watch-kill-signal',
  '--test-name-pattern', '--test-reporter', '--test-reporter-destination', '--test-shard', '--test-timeout', '--test-concurrency',
  '--experimental-default-type', '--experimental-sea-config', '--experimental-specifier-resolution',
  '--disable-proto', '--security-revert',
  '--inspect-port', '--inspect-publish-uid', '--debug-port',
  '--v8-pool-size',
]);
const NPM_COMMANDS = Object.freeze([
  'access', 'adduser', 'approve-scripts', 'audit', 'bugs', 'cache', 'ci', 'completion',
  'config', 'dedupe', 'deny-scripts', 'deprecate', 'diff', 'dist-tag', 'docs', 'doctor',
  'edit', 'exec', 'explain', 'explore', 'find-dupes', 'fund', 'get', 'help', 'help-search',
  'init', 'install', 'install-ci-test', 'install-scripts', 'install-test', 'link', 'll',
  'login', 'logout', 'ls', 'org', 'outdated', 'owner', 'pack', 'ping', 'pkg', 'prefix',
  'profile', 'prune', 'publish', 'query', 'rebuild', 'repo', 'restart', 'root', 'run',
  'sbom', 'search', 'set', 'shrinkwrap', 'stage', 'star', 'stars', 'start', 'stop', 'team',
  'test', 'token', 'trust', 'undeprecate', 'uninstall', 'unpublish', 'unstar', 'update',
  'version', 'view', 'whoami',
]);
const NPM_COMMAND_SET = new Set(NPM_COMMANDS);
const NPM_ALIASES = Object.freeze({
  author: 'owner',
  home: 'docs',
  issues: 'bugs',
  info: 'view',
  show: 'view',
  find: 'search',
  add: 'install',
  unlink: 'uninstall',
  remove: 'uninstall',
  rm: 'uninstall',
  r: 'uninstall',
  un: 'uninstall',
  rb: 'rebuild',
  list: 'ls',
  ln: 'link',
  create: 'init',
  i: 'install',
  it: 'install-test',
  cit: 'install-ci-test',
  u: 'update',
  up: 'update',
  c: 'config',
  s: 'search',
  se: 'search',
  tst: 'test',
  t: 'test',
  ddp: 'dedupe',
  v: 'view',
  'run-script': 'run',
  'clean-install': 'ci',
  'clean-install-test': 'install-ci-test',
  x: 'exec',
  why: 'explain',
  la: 'll',
  verison: 'version',
  ic: 'ci',
  innit: 'init',
  in: 'install',
  ins: 'install',
  inst: 'install',
  insta: 'install',
  instal: 'install',
  isnt: 'install',
  isnta: 'install',
  isntal: 'install',
  isntall: 'install',
  'install-clean': 'ci',
  'isntall-clean': 'ci',
  hlep: 'help',
  'dist-tags': 'dist-tag',
  upgrade: 'update',
  udpate: 'update',
  rum: 'run',
  sit: 'install-ci-test',
  urn: 'run',
  ogr: 'org',
  'add-user': 'adduser',
});
const NPM_ABBREVS = buildAbbrevMap([...NPM_COMMANDS, ...Object.keys(NPM_ALIASES)]);
const NPM_BOOLEAN_FLAGS = new Set([
  '--all', '--audit', '--dry-run', '--force', '--foreground-scripts', '--fund', '--global', '--help',
  '--ignore-scripts', '--include-workspace-root', '--json', '--legacy-peer-deps', '--long', '--offline',
  '--online', '--package-lock-only', '--parseable', '--prefer-offline', '--quiet', '--save', '--save-dev',
  '--save-exact', '--silent', '--strict-peer-deps', '--timing', '--verbose', '--version', '--workspaces', '--yes',
  '-d', '-dd', '-ddd', '-f', '-g', '-h', '-l', '-p', '-q', '-s', '-v', '-y',
]);
const NPM_VALUE_FLAGS = new Set([
  '--access', '--auth-type', '--cache', '--cafile', '--https-proxy', '--location',
  '--loglevel', '--noproxy', '--otp', '--pack-destination', '--prefix', '--proxy',
  '--registry', '--scope', '--script-shell', '--tag', '--userconfig', '--workspace',
  '-C', '-L', '-w',
]);
const BUN_BOOLEAN_FLAGS = new Set([
  '--dry-run', '--force', '--frozen-lockfile', '--global', '--help', '--ignore-scripts',
  '--lockfile-only', '--offline', '--online', '--production', '--save-text-lockfile',
  '--silent', '--smol', '--verbose', '--version', '--yarn',
  '-f', '-g', '-h', '-v', '-y',
]);
const BUN_VALUE_FLAGS = new Set([
  '--backend', '--cafile', '--conditions', '--config', '--cwd', '--define', '--env-file',
  '--extension-order', '--loader', '--main-fields', '--origin', '--port', '--preload',
  '--registry', '--tsconfig-override', '--user-agent', '-c', '-d', '-r',
]);
const BUN_KNOWN_SUBCOMMANDS = new Set([
  'a', 'add', 'audit', 'build', 'create', 'exec', 'i', 'info', 'init', 'install', 'link',
  'outdated', 'patch', 'pm', 'publish', 'remove', 'rm', 'run', 'test', 'unlink', 'update',
  'upgrade', 'why', 'x',
]);
const GIT_BOOLEAN_FLAGS = new Set([
  '--bare', '--help', '--html-path', '--info-path', '--literal-pathspecs', '--man-path',
  '--no-optional-locks', '--no-pager', '--no-replace-objects', '--paginate', '--version',
  '-h', '-p', '-P', '-v',
]);
const GIT_VALUE_FLAGS = new Set([
  '--attr-source', '--config-env', '--exec-path', '--git-dir', '--list-cmds', '--namespace',
  '--super-prefix', '--work-tree', '-C', '-c',
]);
const GIT_KNOWN_SUBCOMMANDS = new Set([
  'archive', 'branch', 'checkout', 'clone', 'commit', 'diff', 'fetch', 'lfs', 'log',
  'ls-files', 'merge', 'pull', 'push', 'rebase', 'reset', 'rev-parse', 'show', 'status',
  'tag',
]);
const GH_BOOLEAN_FLAGS = new Set(['--help', '--version', '-h']);
const GH_VALUE_FLAGS = new Set(['--hostname', '--repo', '-R']);
const GH_KNOWN_SUBCOMMANDS = new Set(['auth', 'issue', 'pr', 'release', 'repo']);
const CONTAINER_BOOLEAN_FLAGS = new Set([
  '--debug', '--help', '--tls', '--tlsverify', '--version', '-D', '-h', '-v',
]);
const CONTAINER_VALUE_FLAGS = new Set([
  '--config', '--context', '--host', '--kube-apiserver', '--kube-context', '--kubeconfig',
  '--log-level', '--namespace', '--registry-config', '--repository-cache', '--repository-config',
  '--root', '--runroot', '--tlscacert', '--tlscert', '--tlskey', '-H', '-c', '-l', '-n',
]);
const CONTAINER_KNOWN_SUBCOMMANDS = new Set([
  'build', 'login', 'logout', 'package', 'publish', 'pull', 'push', 'run', 'tag',
]);
const AWS_BOOLEAN_FLAGS = new Set([
  '--debug', '--help', '--no-paginate', '--no-sign-request', '--no-verify-ssl', '--version',
]);
const AWS_VALUE_FLAGS = new Set([
  '--ca-bundle', '--cli-binary-format', '--cli-connect-timeout', '--cli-read-timeout',
  '--color', '--endpoint-url', '--output', '--profile', '--region',
]);
const AWS_KNOWN_SUBCOMMANDS = new Set(['ecr', 'iam', 's3', 's3api', 'sts']);
const HOSTING_BOOLEAN_FLAGS = new Set(['--debug', '--help', '--version', '--yes', '-h', '-v', '-y']);
const HOSTING_VALUE_FLAGS = new Set([
  '--auth', '--config', '--cwd', '--env', '--project', '--scope', '--site', '--token',
  '-P', '-S', '-c', '-e', '-t',
]);
const HOSTING_KNOWN_SUBCOMMANDS = new Set(['deploy', 'init', 'login', 'publish', 'whoami']);
const REMOTE_TRANSFER_EXECUTABLES = new Set(['gsutil', 'rclone', 'scp', 'sftp', 'rsync']);
const CONTAINER_EXECUTABLES = new Set(['docker', 'podman', 'oras', 'skopeo', 'helm']);
const HOSTING_EXECUTABLES = new Set(['vercel', 'netlify', 'wrangler', 'firebase', 'surge']);
const CONFIG_SCAN_EXECUTABLES = new Set([
  ...NPM_CLI_BASENAMES,
  ...NPX_CLI_BASENAMES,
  'bun', 'bun.exe', 'bunx', 'bunx.exe',
  'git', 'git.exe', 'gh', 'aws', 'curl', 'wget',
  'node', 'node.exe', 'env',
  ...SHELL_WRAPPER_BASENAMES,
  ...REMOTE_TRANSFER_EXECUTABLES,
  ...CONTAINER_EXECUTABLES,
  ...HOSTING_EXECUTABLES,
]);
const REQUIRED_DIGEST_CATEGORIES = [
  'references', 'corpus', 'oracle-inputs', 'oracle-outputs', 'upstream-downloads', 'rights-captures',
];
const APPROVED_REFERENCE_PATHS = new Set([
  'references/human-bcr@1.fa.gz', 'references/mouse-bcr@1.fa.gz',
]);

export function auditCandidateLeaks({ candidatePath, controlledDigestIndexPath, controlledDigestIndex } = {}) {
  const descriptor = openRegularFilePath(candidatePath);
  let candidate;
  try {
    candidate = readBoundedFileDescriptor(descriptor, MAX_CANDIDATE_TAR_BYTES, 'candidate tarball');
  } finally {
    fs.closeSync(descriptor);
  }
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
    if (NESTED_ARCHIVE.test(relative) && !APPROVED_REFERENCE_PATHS.has(relative)) {
      matches.push({ path: relative, rule: 'nested-archive' });
    }
    if (isTextCandidate(relative, bytes)) {
      const text = decodeTextForLeakAudit(relative, bytes, `candidate text file ${relative}`, {
        strictUtf8: isKnownTextFile(relative),
      });
      if (SOURCE_MAP_REFERENCE.test(text)) matches.push({ path: relative, rule: 'source-map-or-data-url' });
      if (unexpectedEncodedPayload(text)) matches.push({ path: relative, rule: 'unexpected-encoded-payload' });
      if (CREDENTIAL_PATTERN.test(text)) {
        matches.push({ path: relative, rule: 'credential-pattern' });
      }
    } else {
      const latin1 = bytes.toString('latin1');
      if (SOURCE_MAP_REFERENCE.test(latin1)) {
        matches.push({ path: relative, rule: 'source-map-or-data-url' });
      }
      if (CREDENTIAL_PATTERN.test(latin1)) {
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
  scannedFileCache,
} = {}) {
  const evidenceRoot = path.resolve(root);
  const digestIndexRecord = controlledDigestIndex ?? (controlledDigestIndexPath
    ? readControlledDigestIndex(controlledDigestIndexPath)
    : null);
  const digestIndex = prepareDigestScan(digestIndexRecord?.value ?? { entries: [] });
  const digestIndexCacheKey = digestIndexRecord?.identity?.sha256 ?? 'none';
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
      const cacheKey = `${digestIndexCacheKey}\0${relative}\0${bytes.length}\0${fileSha256}`;
      if (scannedFileCache instanceof Map && scannedFileCache.get(cacheKey) === true) {
        return;
      }
      const matchesBefore = matches.length;
      if (CREDENTIAL_PATTERN.test(bytes.toString('latin1'))) {
        matches.push({ path: relative, rule: 'credential-pattern' });
      }
      scanControlledDigests(digestIndex, bytes, fileSha256, relative, matches, { packageFile: false });
      if (scannedFileCache instanceof Map && matches.length === matchesBefore) {
        scannedFileCache.set(cacheKey, true);
      }
    });
    assert.equal(fs.readlinkSync(descriptorPath(rootFd)), evidenceRoot, 'generated evidence root changed during audit');
  } finally {
    fs.closeSync(rootFd);
  }
  assert.ok(matches.length === 0, `generated evidence leak audit found ${matches.length} prohibited match(es)`);
  files.sort((left, right) => compareCodeUnits(left.path, right.path));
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
  const resolvedCargoManifestPath = path.resolve(cargoManifestPath);
  const cargoFd = openRegularFilePath(resolvedCargoManifestPath);
  let cargoManifestBytes;
  try {
    cargoManifestBytes = readBoundedFileDescriptor(cargoFd, MAX_CARGO_MANIFEST_BYTES, 'Cargo manifest');
  } finally {
    fs.closeSync(cargoFd);
  }
  const cargoManifest = parseCargoPackageManifest(cargoManifestBytes);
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
  assert.match(
    metadataSource,
    new RegExp(`VERSION\\s*=\\s*["']${FINAL_VERSION.replaceAll('.', '\\.')}["']`, 'u'),
    'runtime metadata version drift',
  );
  assert.ok(metadataSource.includes(PUBLICATION_STATUS), 'runtime metadata publication status drift');
  assert.ok(metadataSource.includes('iupac-query-preparation/1'), 'runtime metadata query policy drift');
  assert.ok(metadataSource.includes('runtime-limits/2'), 'runtime metadata limit policy drift');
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
      manifest: Object.freeze({ path: resolvedCargoManifestPath, ...identityForBytes(cargoManifestBytes) }),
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
      runtimeLimits: 'runtime-limits/2',
    }),
    clauses: Object.freeze(clauses),
  });
}

function parseCargoPackageManifest(bytes) {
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
    const prohibitedRules = matchProhibitedCommandArgv(command.argv);
    for (const rule of prohibitedRules) {
      violations.push({ command: index, rule });
    }
    if (prohibitedRules.length === 0 && isShellCommandWrapper(effectiveArgv)) {
      violations.push({ command: index, rule: 'shell-wrapper' });
    }
    if (isNetworkBootstrapCommand(effectiveArgv)) {
      const authorized = hasOfflineOption(effectiveArgv) ||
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
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')
    ) {
      violations.push({ request: url.origin, rule: 'external-browser-origin' });
    }
  }
  const configurations = configurationFiles.map((file, index) => {
    assert.ok(typeof file === 'string' && file.length > 0, `configuration ${index} path is invalid`);
    const absolute = path.resolve(file);
    const descriptor = openRegularFilePath(absolute);
    let bytes;
    try {
      bytes = readBoundedFileDescriptor(
        descriptor,
        MAX_CONFIGURATION_FILE_BYTES,
        `no-upload configuration ${absolute}`,
      );
    } finally {
      fs.closeSync(descriptor);
    }
    const text = decodeUtf8(bytes, `no-upload configuration ${absolute}`);
    for (const rule of scanConfigurationProhibitedCommands(text)) {
      violations.push({ configuration: absolute, rule });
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

export function effectiveCommandArgv(argv, depth = 0) {
  if (!Array.isArray(argv) || argv.length === 0) return [];
  if (depth > 8) return [path.basename(argv[0] ?? '').toLowerCase(), ...argv.slice(1)];
  const executable = path.basename(argv[0] ?? '').toLowerCase();
  if (executable === 'env') {
    const unwrapped = unwrapEnvArgv(argv.slice(1));
    if (unwrapped.length > 0) return effectiveCommandArgv(unwrapped, depth + 1);
    return ['env', ...argv.slice(1)];
  }
  if (/^(?:node|node\.exe)$/u.test(executable)) {
    const cliScript = findInterpreterCliScript(argv, {
      valueFlags: NODE_VALUE_FLAGS,
      evalFlags: NODE_EVAL_FLAGS,
      preloadFlags: NODE_PRELOAD_FLAGS,
    });
    if (cliScript !== null) {
      return cliScript.viaPreload
        ? [`${cliScript.command}-preload`, ...argv.slice(1)]
        : [cliScript.command, ...argv.slice(cliScript.index + 1)];
    }
  }
  if (/^(?:bun|bun\.exe)$/u.test(executable)) {
    const cliScript = findInterpreterCliScript(argv, {
      valueFlags: BUN_VALUE_FLAGS,
      evalFlags: NODE_EVAL_FLAGS,
      preloadFlags: BUN_PRELOAD_FLAGS,
      allowRunSubcommand: true,
    });
    if (cliScript !== null) {
      return cliScript.viaPreload
        ? [`${cliScript.command}-preload`, ...argv.slice(1)]
        : [cliScript.command, ...argv.slice(cliScript.index + 1)];
    }
    return ['bun', ...argv.slice(1)];
  }
  if (NPM_CLI_BASENAMES.has(executable)) return ['npm', ...argv.slice(1)];
  if (NPX_CLI_BASENAMES.has(executable)) return ['npx', ...argv.slice(1)];
  if (/^(?:bunx|bunx\.exe)$/u.test(executable)) return ['bunx', ...argv.slice(1)];
  if (/^(?:git|git\.exe)$/u.test(executable)) return ['git', ...argv.slice(1)];
  return [executable, ...argv.slice(1)];
}

function unwrapEnvArgv(args) {
  let index = 0;
  while (index < args.length) {
    const token = args[index];
    if (token === '--') {
      return args.slice(index + 1);
    }
    if (token === '-i' || token === '-' || token === '--ignore-environment' || token === '-0' || token === '--null' || token === '-v' || token === '--debug') {
      index += 1;
      continue;
    }
    if (token === '-u' || token === '--unset' || token === '-C' || token === '--chdir') {
      index += 2;
      continue;
    }
    if (token.startsWith('--unset=') || token.startsWith('--chdir=') || token.startsWith('-u') || token.startsWith('-C')) {
      index += 1;
      continue;
    }
    if (token === '-S' || token === '--split-string') {
      const splitTokens = tokenizeShellSegment(args[index + 1] ?? '');
      return [...splitTokens, ...args.slice(index + 2)];
    }
    if (token.startsWith('--split-string=')) {
      const splitTokens = tokenizeShellSegment(token.slice('--split-string='.length));
      return [...splitTokens, ...args.slice(index + 1)];
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(token)) {
      index += 1;
      continue;
    }
    if (token.startsWith('-')) {
      index += 1;
      continue;
    }
    return args.slice(index);
  }
  return [];
}

function extractShellCommandString(effective) {
  if (effective.length < 3 || !SHELL_WRAPPER_BASENAMES.has(effective[0])) return undefined;
  for (let index = 1; index < effective.length - 1; index += 1) {
    const token = effective[index];
    if (token === '--') break;
    if (token === '-c' || /^-[A-Za-z]*c[A-Za-z]*$/u.test(token)) {
      return effective[index + 1];
    }
    if (!token.startsWith('-')) break;
  }
  return undefined;
}

function isShellCommandWrapper(effective) {
  return extractShellCommandString(effective) !== undefined;
}

function interpreterCliCommand(token) {
  const base = path.basename(token).toLowerCase();
  if (NPM_CLI_BASENAMES.has(base)) return 'npm';
  if (NPX_CLI_BASENAMES.has(base)) return 'npx';
  return null;
}

function findInterpreterCliScript(
  argv,
  { valueFlags, evalFlags, preloadFlags = new Set(), allowRunSubcommand = false },
) {
  let index = 1;
  let pendingUnknownFlagValue = false;
  let consumedRunSubcommand = false;
  while (index < argv.length) {
    const token = argv[index];
    if (token === '--') {
      const scriptIndex = index + 1;
      const command = scriptIndex < argv.length ? interpreterCliCommand(argv[scriptIndex]) : null;
      return command === null ? null : { index: scriptIndex, command, viaPreload: false };
    }
    if (token === '-' || !token.startsWith('-')) {
      const command = interpreterCliCommand(token);
      if (command !== null) {
        return { index, command, viaPreload: false };
      }
      if (pendingUnknownFlagValue) {
        pendingUnknownFlagValue = false;
        index += 1;
        continue;
      }
      if (allowRunSubcommand && !consumedRunSubcommand && token.toLowerCase() === 'run') {
        consumedRunSubcommand = true;
        index += 1;
        continue;
      }
      return null;
    }
    const equals = token.indexOf('=');
    const flag = equals >= 0 ? token.slice(0, equals) : token;
    if (preloadFlags.has(flag)) {
      const operand = equals >= 0 ? token.slice(equals + 1) : argv[index + 1];
      if (typeof operand === 'string') {
        const preloaded = interpreterCliCommand(operand);
        if (preloaded !== null) {
          return { index, command: preloaded, viaPreload: true };
        }
      }
    }
    if (evalFlags.has(flag)) return null;
    index += 1;
    if (equals < 0) {
      if (valueFlags.has(flag)) {
        if (index < argv.length) index += 1;
        pendingUnknownFlagValue = false;
      } else if (!flag.startsWith('--no-')) {
        pendingUnknownFlagValue = true;
      }
    }
  }
  return null;
}

export function matchProhibitedCommandArgv(argvInput, { execPath } = {}) {
  const candidates = [];
  if (Array.isArray(argvInput) && argvInput.length > 0) {
    candidates.push(effectiveCommandArgv(argvInput));
    if (typeof execPath === 'string' && execPath.length > 0) {
      const execEffective = effectiveCommandArgv([execPath, ...argvInput.slice(1)]);
      const same = execEffective.length === candidates[0].length &&
        execEffective.every((token, index) => token === candidates[0][index]);
      if (!same) candidates.push(execEffective);
    }
  } else if (typeof execPath === 'string' && execPath.length > 0) {
    candidates.push(effectiveCommandArgv([execPath]));
  }
  const rules = new Set();
  for (const effective of candidates) {
    for (const rule of prohibitedRulesForEffectiveArgv(effective)) rules.add(rule);
  }
  return [...rules];
}

function prohibitedRulesForEffectiveArgv(effective, depth = 0) {
  if (effective.length === 0 || depth > 4) return [];
  const command = effective[0];
  const args = effective.slice(1);
  const rules = [];
  if (command === 'npm-preload') {
    rules.push('npm-cli-preload');
  } else if (command === 'npx-preload') {
    rules.push('npx-cli-preload');
  } else if (SHELL_WRAPPER_BASENAMES.has(command)) {
    const shellScript = extractShellCommandString(effective);
    if (typeof shellScript === 'string') {
      for (const segment of splitShellCommandSegments(shellScript)) {
        const tokens = stripLeadingEnvAssignments(tokenizeShellSegment(segment));
        if (tokens.length === 0) continue;
        for (const rule of prohibitedRulesForEffectiveArgv(effectiveCommandArgv(tokens), depth + 1)) {
          if (!rules.includes(rule)) rules.push(rule);
        }
      }
    }
  } else if (command === 'npm') {
    const positionals = firstPositionalTokens(args, NPM_VALUE_FLAGS, {
      npmStyle: true,
      booleanFlags: NPM_BOOLEAN_FLAGS,
      isKnownSubcommand: isNpmKnownSubcommand,
    });
    const sub = normalizeNpmSubcommand(positionals[0]);
    const next = normalizeNpmSubcommand(positionals[1]);
    if (sub === 'publish' || (sub === 'stage' && next === 'publish')) rules.push('npm-publish');
    else if (sub === 'unpublish') rules.push('npm-unpublish');
    else if (sub === 'dist-tag') rules.push('npm-dist-tag');
    else if (sub === 'exec') rules.push('npm-exec');
    else if (sub === 'pack' && !hasNpmDryRun(args)) rules.push('npm-pack');
  } else if (command === 'npx') {
    rules.push('npx');
  } else if (command === 'bunx') {
    rules.push('bunx');
  } else if (command === 'bun') {
    const positionals = firstPositionalTokens(args, BUN_VALUE_FLAGS, {
      booleanFlags: BUN_BOOLEAN_FLAGS,
      knownSubcommands: BUN_KNOWN_SUBCOMMANDS,
    });
    const sub = positionals[0]?.toLowerCase();
    const next = positionals[1]?.toLowerCase();
    if (sub === 'publish' || (sub === 'pm' && next === 'publish')) rules.push('bun-publish');
    else if (sub === 'pm' && next === 'pack') rules.push('bun-pm-pack');
    else if (sub === 'x') rules.push('bun-x');
  } else if (command === 'git') {
    const positionals = firstPositionalTokens(args, GIT_VALUE_FLAGS, {
      booleanFlags: GIT_BOOLEAN_FLAGS,
      knownSubcommands: GIT_KNOWN_SUBCOMMANDS,
    });
    const sub = positionals[0]?.toLowerCase();
    const next = positionals[1]?.toLowerCase();
    if (sub === 'push') rules.push('git-push');
    else if (sub === 'lfs' && next === 'push') rules.push('git-lfs-push');
  } else if (command === 'gh') {
    const positionals = firstPositionalTokens(args, GH_VALUE_FLAGS, {
      booleanFlags: GH_BOOLEAN_FLAGS,
      knownSubcommands: GH_KNOWN_SUBCOMMANDS,
    });
    const sub = positionals[0]?.toLowerCase();
    if (sub === 'release' || sub === 'issue' || sub === 'pr') rules.push(`gh-${sub}`);
  } else if (CONTAINER_EXECUTABLES.has(command)) {
    const positionals = firstPositionalTokens(args, CONTAINER_VALUE_FLAGS, {
      booleanFlags: CONTAINER_BOOLEAN_FLAGS,
      knownSubcommands: CONTAINER_KNOWN_SUBCOMMANDS,
    });
    const sub = positionals[0]?.toLowerCase();
    if (sub === 'push' || sub === 'publish') rules.push('container-publish');
  } else if (command === 'aws') {
    const positionals = firstPositionalTokens(args, AWS_VALUE_FLAGS, {
      booleanFlags: AWS_BOOLEAN_FLAGS,
      knownSubcommands: AWS_KNOWN_SUBCOMMANDS,
    });
    const sub = positionals[0]?.toLowerCase();
    if (sub === 's3' || sub === 's3api') rules.push('aws-s3');
  } else if (REMOTE_TRANSFER_EXECUTABLES.has(command)) {
    rules.push('remote-transfer');
  } else if (HOSTING_EXECUTABLES.has(command)) {
    const positionals = firstPositionalTokens(args, HOSTING_VALUE_FLAGS, {
      booleanFlags: HOSTING_BOOLEAN_FLAGS,
      knownSubcommands: HOSTING_KNOWN_SUBCOMMANDS,
    });
    const sub = positionals[0]?.toLowerCase();
    if (sub === 'deploy' || sub === 'publish') rules.push('hosting-deploy');
  } else if (command === 'curl' || command === 'wget') {
    if (hasHttpUploadArgs(command, args)) rules.push(`${command}-upload`);
  }
  return rules;
}

function isNetworkBootstrapCommand(effective) {
  if (effective.length === 0) return false;
  const command = effective[0];
  const args = effective.slice(1);
  if (command === 'npm') {
    const sub = normalizeNpmSubcommand(
      firstPositionalTokens(args, NPM_VALUE_FLAGS, {
        npmStyle: true,
        booleanFlags: NPM_BOOLEAN_FLAGS,
        isKnownSubcommand: isNpmKnownSubcommand,
      })[0],
    );
    return sub === 'ci' || sub === 'install' || sub === 'install-ci-test' || sub === 'install-test';
  }
  if (command === 'bun') {
    const sub = firstPositionalTokens(args, BUN_VALUE_FLAGS, {
      booleanFlags: BUN_BOOLEAN_FLAGS,
      knownSubcommands: BUN_KNOWN_SUBCOMMANDS,
    })[0]?.toLowerCase();
    return sub === 'install' || sub === 'i' || sub === 'add' || sub === 'a';
  }
  return false;
}

function firstPositionalTokens(
  args,
  valueFlags,
  { npmStyle = false, booleanFlags = new Set(), knownSubcommands, isKnownSubcommand } = {},
) {
  const recognizesSubcommand = (token) => {
    if (typeof isKnownSubcommand === 'function') return isKnownSubcommand(token);
    return knownSubcommands instanceof Set && knownSubcommands.has(token.toLowerCase());
  };
  const positionals = [];
  let index = 0;
  while (index < args.length) {
    const token = args[index];
    if (token === '--') {
      index += 1;
      while (index < args.length) {
        positionals.push(args[index]);
        index += 1;
      }
      break;
    }
    if (token.startsWith('-') && token.length > 1) {
      const equals = token.indexOf('=');
      const flag = equals >= 0 ? token.slice(0, equals) : token;
      index += 1;
      if (equals < 0) {
        if (valueFlags.has(flag)) {
          if (index < args.length) index += 1;
        } else if (
          npmStyle &&
          (booleanFlags.has(flag) || flag.startsWith('--no-'))
        ) {
          if (index < args.length && (args[index] === 'true' || args[index] === 'false')) {
            index += 1;
          }
        } else if (
          !flag.startsWith('--no-') &&
          !booleanFlags.has(flag) &&
          index < args.length &&
          !args[index].startsWith('-') &&
          !recognizesSubcommand(args[index])
        ) {
          index += 1;
        }
      }
      continue;
    }
    positionals.push(token);
    index += 1;
  }
  return positionals;
}

function buildAbbrevMap(words) {
  const sorted = [...new Set(words)].sort();
  const abbrevs = new Map();
  for (let index = 0; index < sorted.length; index += 1) {
    const word = sorted[index];
    const previous = sorted[index - 1] ?? '';
    const next = sorted[index + 1] ?? '';
    let prefixLength = 1;
    while (
      prefixLength <= word.length &&
      (previous.startsWith(word.slice(0, prefixLength)) || next.startsWith(word.slice(0, prefixLength)))
    ) {
      prefixLength += 1;
    }
    for (let length = prefixLength; length <= word.length; length += 1) {
      abbrevs.set(word.slice(0, length), word);
    }
    abbrevs.set(word, word);
  }
  return abbrevs;
}

function derefNpmSubcommand(token) {
  if (typeof token !== 'string' || token.length === 0) return undefined;
  const variants = [];
  if (/[A-Z]/u.test(token)) {
    const kebab = token.replace(/([A-Z])/gu, (match) => `-${match.toLowerCase()}`);
    variants.push(kebab.replace(/^-+/u, ''));
    variants.push(token.toLowerCase());
  } else {
    variants.push(token);
  }
  for (const candidate of variants) {
    if (NPM_COMMAND_SET.has(candidate)) return candidate;
    if (Object.hasOwn(NPM_ALIASES, candidate)) return NPM_ALIASES[candidate];
    let resolved = NPM_ABBREVS.get(candidate);
    while (resolved !== undefined && Object.hasOwn(NPM_ALIASES, resolved)) {
      resolved = NPM_ALIASES[resolved];
    }
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

function isNpmKnownSubcommand(token) {
  return derefNpmSubcommand(token) !== undefined;
}

function normalizeNpmSubcommand(token) {
  if (typeof token !== 'string') return undefined;
  return derefNpmSubcommand(token) ?? token.toLowerCase();
}

function isUnknownValueFlag(token, booleanFlags) {
  return (
    token.startsWith('--') &&
    token.length > 2 &&
    !token.includes('=') &&
    !token.startsWith('--no-') &&
    !booleanFlags.has(token)
  );
}

function hasNpmDryRun(args) {
  let dryRun = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--') break;
    if (token === '--dry-run') {
      if (args[index + 1] === 'false') {
        dryRun = false;
        index += 1;
      } else if (args[index + 1] === 'true') {
        dryRun = true;
        index += 1;
      } else {
        dryRun = true;
      }
    } else if (token === '--dry-run=true') {
      dryRun = true;
    } else if (token === '--no-dry-run' || token.startsWith('--no-dry-run=') || token === '--dry-run=false') {
      dryRun = false;
      if (token === '--no-dry-run' && (args[index + 1] === 'true' || args[index + 1] === 'false')) {
        index += 1;
      }
    } else if (NPM_VALUE_FLAGS.has(token) && index + 1 < args.length) {
      index += 1;
    } else if (isUnknownValueFlag(token, NPM_BOOLEAN_FLAGS) && index + 1 < args.length) {
      const next = args[index + 1];
      if (!next.startsWith('-') || next === '--dry-run' || next === '--dry-run=true') {
        index += 1;
      }
    }
  }
  return dryRun;
}

function hasOfflineOption(effective) {
  if (effective.length === 0) return false;
  const command = effective[0];
  if (command !== 'npm' && command !== 'bun') return false;
  const valueFlags = command === 'npm' ? NPM_VALUE_FLAGS : BUN_VALUE_FLAGS;
  const booleanFlags = command === 'npm' ? NPM_BOOLEAN_FLAGS : BUN_BOOLEAN_FLAGS;
  let offline = false;
  const args = effective.slice(1);
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--') break;
    if (
      token === '--online' ||
      token.startsWith('--online=') ||
      token === '--no-offline' ||
      token.startsWith('--no-offline=') ||
      token === '--offline=false'
    ) {
      return false;
    }
    if (token === '--offline') {
      if (command === 'npm' && args[index + 1] === 'false') return false;
      if (command === 'npm' && args[index + 1] === 'true') index += 1;
      offline = true;
    } else if (token === '--offline=true') {
      offline = true;
    } else if (valueFlags.has(token) && index + 1 < args.length) {
      index += 1;
    } else if (isUnknownValueFlag(token, booleanFlags) && index + 1 < args.length) {
      const next = args[index + 1];
      if (!next.startsWith('-') || next === '--offline' || next === '--offline=true') {
        index += 1;
      }
    }
  }
  return offline;
}

function hasHttpUploadArgs(command, args) {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const next = args[index + 1] ?? '';
    if (command === 'curl') {
      if (
        token === '--upload-file' || token.startsWith('--upload-file=') ||
        /^-[A-Za-z]*T/u.test(token) ||
        token === '--data' || token.startsWith('--data=') ||
        token === '--data-raw' || token.startsWith('--data-raw=') ||
        token === '--data-binary' || token.startsWith('--data-binary=') ||
        token === '--data-ascii' || token.startsWith('--data-ascii=') ||
        token === '--data-urlencode' || token.startsWith('--data-urlencode=') ||
        token === '--json' || token.startsWith('--json=') ||
        /^-[A-Za-z]*d/u.test(token) ||
        token === '--form' || token.startsWith('--form=') ||
        token === '--form-string' || token.startsWith('--form-string=') ||
        /^-[A-Za-z]*F/u.test(token) ||
        token === '--config' || token.startsWith('--config=') ||
        /^-[A-Za-z]*K/u.test(token)
      ) {
        return true;
      }
      if (
        ((token === '--request' || /^-[A-Za-z]*X$/u.test(token)) && /^(?:POST|PUT|PATCH)$/iu.test(next)) ||
        /^--request=(?:POST|PUT|PATCH)$/iu.test(token) ||
        /^-[A-Za-z]*X(?:POST|PUT|PATCH)$/iu.test(token)
      ) {
        return true;
      }
    }
    if (command === 'wget') {
      if (
        token === '--post-file' || token.startsWith('--post-file=') ||
        token === '--post-data' || token.startsWith('--post-data=') ||
        token === '--body-file' || token.startsWith('--body-file=') ||
        token === '--body-data' || token.startsWith('--body-data=')
      ) {
        return true;
      }
      if (
        (token === '--method' && /^(?:PUT|POST|PATCH)$/iu.test(next)) ||
        /^--method=(?:PUT|POST|PATCH)$/iu.test(token)
      ) {
        return true;
      }
    }
  }
  return false;
}

function scanConfigurationProhibitedCommands(text) {
  const matched = new Set();
  const candidates = new Set();
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    candidates.add(trimmed);
    for (const match of trimmed.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/gu)) {
      const raw = match[1] ?? match[2] ?? match[3] ?? '';
      const unescaped = raw.replace(/\\(["'`\\])/gu, '$1').trim();
      if (unescaped.length > 0) candidates.add(unescaped);
    }
  }
  for (const candidate of candidates) {
    for (const segment of splitShellCommandSegments(candidate)) {
      const normalized = segment.replace(/^(?:[-*]\s+|(?:run|cmd|command)\s*[:=]\s*)/iu, '').trim();
      const tokens = stripLeadingEnvAssignments(tokenizeShellSegment(normalized));
      if (tokens.length === 0) continue;
      const base = path.basename(tokens[0]).toLowerCase();
      if (!CONFIG_SCAN_EXECUTABLES.has(base)) continue;
      for (const rule of matchProhibitedCommandArgv(tokens)) {
        matched.add(rule);
      }
    }
  }
  if (matched.size === 0) {
    for (const pattern of PROHIBITED_COMMAND_PATTERNS) {
      if (pattern.test(text)) matched.add(pattern.source);
    }
  }
  return [...matched];
}

function splitShellCommandSegments(text) {
  const segments = [];
  let current = '';
  let quote;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    const next = text[index + 1];
    if (quote !== undefined) {
      current += ch;
      if (quote !== "'" && escaped) escaped = false;
      else if (quote !== "'" && ch === '\\') escaped = true;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim().length > 0) segments.push(current.trim());
      current = '';
      index += 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n' || ch === '\r' || ch === '(' || ch === ')') {
      if (current.trim().length > 0) segments.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) segments.push(current.trim());
  return segments;
}

function tokenizeShellSegment(segment) {
  const tokens = [];
  let current = '';
  let quote;
  let escaped = false;
  let hasToken = false;
  for (let index = 0; index < segment.length; index += 1) {
    const ch = segment[index];
    if (quote !== undefined) {
      if (quote !== "'" && escaped) {
        current += ch;
        escaped = false;
      } else if (quote !== "'" && ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = undefined;
      } else {
        current += ch;
      }
      continue;
    }
    if (escaped) {
      current += ch;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

function stripLeadingEnvAssignments(tokens) {
  let index = 0;
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[index])) {
    index += 1;
  }
  return tokens.slice(index);
}

function compareCodeUnits(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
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
    assert.ok(entry.isDirectory() || entry.isFile(), 'generated evidence contains an unsupported entry or symlink');
    if (entry.isDirectory() && excluded.has(absolute)) continue;
    if (entry.isFile() && excludedFiles.has(absolute)) continue;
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

function isKnownTextFile(relative) {
  return KNOWN_TEXT_FILE.test(relative);
}

function isTextCandidate(relative, bytes) {
  if (isKnownTextFile(relative)) return true;
  return !bytes.includes(0);
}

function decodeTextForLeakAudit(relative, bytes, label, { strictUtf8 = true } = {}) {
  if (strictUtf8) return decodeUtf8(bytes, label);
  try {
    return decodeUtf8(bytes, label);
  } catch {
    return bytes.toString('latin1');
  }
}

function unexpectedEncodedPayload(text) {
  const stripped = text
    .replace(/(^|[^A-Za-z0-9+/_=-])sha1-[A-Za-z0-9+/]{27}=(?=$|[^A-Za-z0-9+/_=-])/gu, '$1')
    .replace(/(^|[^A-Za-z0-9+/_=-])sha256-[A-Za-z0-9+/]{43}=(?=$|[^A-Za-z0-9+/_=-])/gu, '$1')
    .replace(/(^|[^A-Za-z0-9+/_=-])sha512-[A-Za-z0-9+/]{86}==(?=$|[^A-Za-z0-9+/_=-])/gu, '$1')
    .replace(/\b[0-9a-f]{40}\b/giu, '')
    .replace(/\b[0-9a-f]{64}\b/giu, '')
    .replace(/\b[0-9a-f]{128}\b/giu, '');
  if (
    /(?:^|[^A-Za-z0-9+/])(?:[A-Za-z0-9+/]{160,}={0,2})(?:$|[^A-Za-z0-9+/])/u.test(stripped) ||
    /(?:^|[^0-9a-f])(?:[0-9a-f]{320,})(?:$|[^0-9a-f])/iu.test(stripped)
  ) {
    return true;
  }
  for (const match of stripped.matchAll(/(?:^|[^A-Za-z0-9+/_-])([A-Za-z0-9+/_-]{160,}={0,2})(?=$|[^A-Za-z0-9+/_-])/gu)) {
    if (looksLikeEncodedBase64(match[1])) return true;
  }
  for (const match of stripped.matchAll(
    /(?:^|[^A-Za-z0-9+/_-])((?:[A-Za-z0-9+/_-]{60,}\r?\n){2,}[A-Za-z0-9+/_-]{20,}={0,2})(?=$|[^A-Za-z0-9+/_-])/gu,
  )) {
    const compact = match[1].replace(/\r?\n/gu, '');
    if (compact.replace(/=+$/u, '').length >= 160 && looksLikeEncodedBase64(compact)) return true;
  }
  return false;
}

function looksLikeEncodedBase64(candidate) {
  const body = candidate.replace(/=+$/u, '');
  if (body.length < 160) return false;
  return /[A-Z]/u.test(body) && /[a-z]/u.test(body) && /[0-9]/u.test(body);
}

function assertNoSourceTreeBypass(bytes, relative) {
  const text = decodeUtf8(bytes, `packed source file ${relative}`);
  assert.doesNotMatch(text, /(?:^|["'])\/home\//u, `${relative} contains a repository absolute path`);
  assert.doesNotMatch(text, /(?:^|["'])\.\.\/\.\.\/npm\/src\//u, `${relative} imports npm/src`);
  assert.doesNotMatch(text, /(?:^|["'])\.\.\/\.\.\/npm\/dist\//u, `${relative} bypasses the export map`);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
