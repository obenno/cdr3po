#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  descriptorPath,
  openDirectoryPath,
  renameExclusive,
  sameFile,
} from "../controlled-files.mjs";

const AIRR_COLUMNS = [
  "sequence_id",
  "sequence",
  "rev_comp",
  "v_call",
  "d_call",
  "j_call",
  "c_call",
  "v_cigar",
  "d_cigar",
  "j_cigar",
  "c_cigar",
  "sequence_alignment",
  "germline_alignment",
  "cdr1",
  "cdr2",
  "junction",
  "junction_aa",
  "productive",
  "v_identity",
  "j_identity",
  "complete_vdj",
];
const COMPARATOR_FIELDS = AIRR_COLUMNS.slice(1);
const AMBIGUITY_CODES = [..."RYSWKMBDHVN"];
const RESULT_ORIENTATION_CLASSES = ["forward-result"];
const REQUIRED_ORGANISM_LOCUS_STRATA = ["human-IGH"];
const REVERSE_RESULT_UNAVAILABILITY_SCHEMA = "cdr3po.reverse-result-unavailability/1";
const REVERSE_RESULT_UNAVAILABILITY_STATUS = "NO_APPROVED_REVERSE_RESULT_SOURCE_FOUND";
const REQUIRED_PLACEMENT_CLASSES = [
  "unaligned-flank",
  "v-overlap",
  "kmer-interior",
  "kmer-boundary",
  "cdr1",
  "cdr2",
  "junction",
  "j-overlap",
];
const RUN_CLASSES = ["raw-code", "explicit-n", "unchanged-source"];
const INVOCATION_ARGUMENTS = [
  "-f",
  "{reference}",
  "-a",
  "{query}",
  "--fasta",
  "--noImpute",
  "--outputFormat",
  "1",
  "-t",
  "1",
  "-o",
  "{output_prefix}",
];
const NEED_REVERSE_COMPLEMENT_INVOCATION_ARGUMENTS = [
  "-f",
  "{reference}",
  "-a",
  "{query}",
  "--fasta",
  "--noImpute",
  "--needReverseComplement",
  "--outputFormat",
  "1",
  "-t",
  "1",
  "-o",
  "{output_prefix}",
];
const ORACLE_OUTPUT_MAX_BYTES = 16 * 1024 * 1024;
const SAFE_ROW_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const SCRIPT_PATH = fileURLToPath(import.meta.url);

function fail(message) {
  throw new Error(message);
}

function validateRowId(id, label) {
  if (typeof id !== "string" || !SAFE_ROW_ID.test(id) || id === "." || id === "..") {
    fail(`${label} has an invalid row ID`);
  }
}

function parseArgs(argv) {
  const allowed = new Set([
    "--contract",
    "--corpus-root",
    "--evidence-root",
    "--executable",
    "--human-reference",
  ]);
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (!option.startsWith("--")) fail(`unexpected argument: ${option}`);
    if (!allowed.has(option)) fail(`unknown argument: ${option}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) fail(`missing value for ${option}`);
    if (values.has(option)) fail(`duplicate argument: ${option}`);
    values.set(option, value);
    index += 1;
  }
  for (const option of allowed) {
    if (!values.has(option)) fail(`missing required argument: ${option}`);
  }
  return {
    contract: path.resolve(values.get("--contract")),
    corpusRoot: path.resolve(values.get("--corpus-root")),
    evidenceRoot: path.resolve(values.get("--evidence-root")),
    executable: path.resolve(values.get("--executable")),
    humanReference: path.resolve(values.get("--human-reference")),
  };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function canonicalJson(value) {
  return `${JSON.stringify(canonical(value), null, 2)}\n`;
}

function sameValue(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    fail(`${label} contains invalid UTF-8`);
  }
}

function writeControlledFile(file, bytes) {
  fs.writeFileSync(file, bytes, { mode: 0o600 });
}

function writeCanonicalJson(file, value) {
  writeControlledFile(file, canonicalJson(value));
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function validateMeasurement(value, label) {
  if (
    !value ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes < 0 ||
    typeof value.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.sha256)
  ) {
    fail(`${label} is missing or malformed`);
  }
}

function verifyMeasurement(file, expected, label) {
  validateMeasurement(expected, label);
  if (!fs.existsSync(file)) fail(`${label} is missing: ${file}`);
  const actual = measurement(file);
  if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
    fail(
      `${label} identity drift: expected ${expected.bytes} bytes/${expected.sha256}, got ${actual.bytes} bytes/${actual.sha256}`,
    );
  }
  return actual;
}

function isOutsidePath(relation) {
  return relation === ".." || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation);
}

function isPathWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === "" || !isOutsidePath(relative);
}

function nearestExistingAncestor(candidate) {
  let current = candidate;
  while (!fs.lstatSync(current, { throwIfNoEntry: false })) {
    const parent = path.dirname(current);
    if (parent === current) fail(`cannot resolve evidence-root ancestor: ${candidate}`);
    current = parent;
  }
  return current;
}

function rejectSymlinkComponents(root, candidate) {
  let current = root;
  for (const component of path.relative(root, candidate).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      fail(`evidence root contains a symbolic-link component: ${current}`);
    }
  }
}

function isStrictlyWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative !== "" && !isOutsidePath(relative);
}

function verifyControlledEvidenceRoot(evidenceRoot, storage) {
  if (!Array.isArray(storage?.approved_evidence_roots) || storage.approved_evidence_roots.length === 0) {
    fail("ambiguity oracle contract must declare approved controlled evidence roots");
  }
  const approvedRoots = storage.approved_evidence_roots.map((root) => {
    const declared = path.resolve(root);
    if (!fs.existsSync(declared) || !fs.statSync(declared).isDirectory()) {
      fail(`approved controlled evidence root is missing or not a directory: ${declared}`);
    }
    return { declared, real: fs.realpathSync.native(declared) };
  });
  const approved = approvedRoots
    .filter(({ declared }) => isStrictlyWithin(evidenceRoot, declared))
    .sort((left, right) => right.declared.length - left.declared.length)[0];
  if (!approved) fail(`evidence root is outside approved controlled roots: ${evidenceRoot}`);
  rejectSymlinkComponents(approved.declared, evidenceRoot);
  const ancestor = nearestExistingAncestor(evidenceRoot);
  if (!isPathWithin(fs.realpathSync.native(ancestor), approved.real)) {
    fail(`evidence root escapes its approved controlled root: ${evidenceRoot}`);
  }
  const metadata = fs.lstatSync(evidenceRoot, { throwIfNoEntry: false });
  if (metadata) {
    if (metadata.isSymbolicLink()) fail(`evidence root must not be a symbolic link: ${evidenceRoot}`);
    if (!metadata.isDirectory()) fail(`evidence root is not a directory: ${evidenceRoot}`);
  }
  return approved;
}

function prepareControlledEvidenceParent(evidenceRoot, approved) {
  const parent = path.dirname(evidenceRoot);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  rejectSymlinkComponents(approved.declared, parent);
  if (!isPathWithin(fs.realpathSync.native(parent), approved.real)) {
    fail(`evidence parent escapes its approved controlled root: ${parent}`);
  }
}

function validateContract(contract) {
  if (contract.schema !== "cdr3po.trust4-ambiguity-oracle-contract/1") {
    fail(`unsupported ambiguity oracle contract schema: ${contract.schema}`);
  }
  if (
    contract.comparator?.schema !== "cdr3po.trust4-oracle-comparator/1" ||
    !sameValue(contract.comparator.fields, COMPARATOR_FIELDS) ||
    !sameValue(contract.comparator.numeric_fields, ["v_identity", "j_identity"])
  ) {
    fail("ambiguity oracle comparator contract drift");
  }
  if (contract.invocation?.threads !== 1) fail("ambiguity oracle must use one thread");
  if (
    contract.invocation?.environment?.LC_ALL !== "C" ||
    contract.invocation?.environment?.TZ !== "UTC"
  ) {
    fail("ambiguity oracle must pin LC_ALL=C and TZ=UTC");
  }
  if (!sameValue(contract.invocation?.arguments, INVOCATION_ARGUMENTS)) {
    fail("ambiguity oracle invocation argument drift");
  }
  if (!sameValue(contract.corpus?.coverage?.codes, AMBIGUITY_CODES)) {
    fail("ambiguity oracle code coverage drift");
  }
  if (!sameValue(contract.corpus?.coverage?.result_orientation_classes, RESULT_ORIENTATION_CLASSES)) {
    fail("ambiguity oracle result-orientation coverage drift");
  }
  if (!sameValue(contract.corpus?.coverage?.organism_locus_strata, REQUIRED_ORGANISM_LOCUS_STRATA)) {
    fail("ambiguity oracle organism/locus coverage drift");
  }
  if (!sameValue(Object.keys(contract.references ?? {}), ["human-bcr@1"])) {
    fail("ambiguity oracle reference scope drift");
  }
  if (!sameValue(Object.keys(contract.stderr_policy?.allowlists ?? {}), ["human-bcr@1"])) {
    fail("ambiguity oracle stderr allowlist scope drift");
  }
  if (!sameValue(contract.corpus?.coverage?.placement_classes, REQUIRED_PLACEMENT_CLASSES)) {
    fail("ambiguity oracle placement coverage drift");
  }
  if (
    !sameValue(
      [...(contract.corpus?.coverage?.run_classes ?? [])].sort(),
      [...RUN_CLASSES].sort(),
    )
  ) {
    fail("ambiguity oracle run-class coverage drift");
  }
  validateReverseResultUnavailability(contract.reverse_result_unavailability, contract);
}

function validateReverseResultUnavailability(value, contract) {
  assertExactKeys(
    value,
    [
      "approved_reverse_result_source_available",
      "cases",
      "environment",
      "oracle",
      "reference",
      "schema",
      "searched_result_orientation_class",
      "searches",
      "status",
    ],
    "reverse-result unavailability evidence",
  );
  if (
    value.schema !== REVERSE_RESULT_UNAVAILABILITY_SCHEMA ||
    value.status !== REVERSE_RESULT_UNAVAILABILITY_STATUS ||
    value.approved_reverse_result_source_available !== false ||
    value.searched_result_orientation_class !== "reverse-result"
  ) {
    fail("reverse-result unavailability status drift");
  }
  validateMeasurement(value.cases, "reverse-result unavailability cases identity");
  if (!sameValue(value.environment, { LC_ALL: "C", TZ: "UTC" })) {
    fail("reverse-result unavailability environment drift");
  }
  assertExactKeys(value.oracle, ["commit", "executable", "version"], "reverse-result unavailability oracle");
  validateMeasurement(value.oracle.executable, "reverse-result unavailability executable identity");
  if (
    value.oracle.commit !== contract.oracle.commit ||
    value.oracle.version !== contract.oracle.version ||
    !sameValue(value.oracle.executable, contract.oracle.executable)
  ) {
    fail("reverse-result unavailability oracle identity drift");
  }
  assertExactKeys(value.reference, ["bytes", "id", "sha256"], "reverse-result unavailability reference");
  validateMeasurement(value.reference, "reverse-result unavailability reference identity");
  const humanReference = contract.references?.["human-bcr@1"];
  if (
    value.reference.id !== "human-bcr@1" ||
    value.reference.bytes !== humanReference?.bytes ||
    value.reference.sha256 !== humanReference?.sha256
  ) {
    fail("reverse-result unavailability reference identity drift");
  }
  if (!Array.isArray(value.searches) || value.searches.length !== 2) {
    fail("reverse-result unavailability search set drift");
  }
  const expectedSearches = [
    {
      arguments: INVOCATION_ARGUMENTS,
      id: "qualification-natural-v1-default",
    },
    {
      arguments: NEED_REVERSE_COMPLEMENT_INVOCATION_ARGUMENTS,
      id: "qualification-natural-v1-need-reverse-complement",
    },
  ];
  for (let index = 0; index < expectedSearches.length; index += 1) {
    const search = value.searches[index];
    const expected = expectedSearches[index];
    assertExactKeys(
      search,
      [
        "arguments",
        "checked",
        "empty_rev_comp_results",
        "forward_results",
        "id",
        "original_inputs",
        "results",
        "reverse_complement_inputs",
        "reverse_results",
        "summary",
      ],
      `reverse-result unavailability search ${index + 1}`,
    );
    if (search.id !== expected.id || !sameValue(search.arguments, expected.arguments)) {
      fail("reverse-result unavailability search identity drift");
    }
    for (const field of [
      "checked",
      "empty_rev_comp_results",
      "forward_results",
      "original_inputs",
      "reverse_complement_inputs",
      "reverse_results",
    ]) {
      if (!Number.isSafeInteger(search[field]) || search[field] < 0) {
        fail(`reverse-result unavailability search ${field} is malformed`);
      }
    }
    if (search.reverse_results !== 0) {
      fail("reverse-result unavailability search must report zero reverse results");
    }
    if (
      search.checked !== search.original_inputs + search.reverse_complement_inputs ||
      search.checked !== search.forward_results + search.empty_rev_comp_results + search.reverse_results
    ) {
      fail("reverse-result unavailability search counts drift");
    }
    validateMeasurement(search.results, "reverse-result unavailability results identity");
    validateMeasurement(search.summary, "reverse-result unavailability summary identity");
  }
  return value;
}

function verifyRuntime(args, contract) {
  verifyReplayRuntime(contract.replay, contract.fixture === true);
  verifyMeasurement(args.executable, contract.oracle.executable, "executable");
  verifyMeasurement(args.humanReference, contract.references["human-bcr@1"], "human reference");
  verifyEnvironmentInputs(args.executable, contract.oracle.environment, contract.fixture === true);
  verifyHost(contract.oracle.environment.host, contract.fixture === true);
  verifyDependencies(args.executable, contract.oracle.environment.dependencies);
}

function verifyReplayRuntime(replay, fixture) {
  if (fixture) return;
  if (!replay?.runtime || !replay?.source) {
    fail("ambiguity oracle contract is missing replay runtime/source identity");
  }
  if (process.version !== replay.runtime.version) {
    fail(`replay Node version drift: expected ${replay.runtime.version}, got ${process.version}`);
  }
  verifyMeasurement(
    fs.realpathSync.native(process.execPath),
    replay.runtime.executable,
    "replay Node executable",
  );
  verifyMeasurement(SCRIPT_PATH, replay.source, "replay source");
}

function verifyEnvironmentInputs(executable, environment, fixture) {
  if (fixture) return;
  if (!environment.project_root || !path.isAbsolute(environment.project_root)) {
    fail("ambiguity oracle contract must declare an absolute environment project root");
  }
  const root = path.resolve(environment.project_root);
  const expectedExecutable = path.join(root, ".pixi", "envs", "default", "bin", "annotator");
  if (fs.realpathSync.native(executable) !== fs.realpathSync.native(expectedExecutable)) {
    fail(`oracle executable is outside the pinned environment layout: ${executable}`);
  }
  verifyMeasurement(path.join(root, "pixi.lock"), environment.lock, "oracle environment lock");
  verifyMeasurement(path.join(root, "pixi.toml"), environment.manifest, "oracle environment manifest");
  verifyMeasurement(
    path.join(
      path.dirname(path.dirname(executable)),
      "conda-meta",
      "trust4-1.1.10-h5814d7d_0.json",
    ),
    environment.package.receipt,
    "TRUST4 package receipt",
  );
}

function runSystemInspection(command, args, label) {
  const result = spawnSync(command, args, {
    encoding: null,
    env: { LC_ALL: "C", TZ: "UTC" },
    maxBuffer: 4 * 1024 * 1024,
    timeout: 30_000,
  });
  if (result.error) fail(`${label} failed: ${result.error.message}`);
  if (result.signal) fail(`${label} terminated by signal ${result.signal}`);
  return {
    status: result.status,
    stderr: decodeUtf8(Buffer.from(result.stderr ?? []), `${label} stderr`),
    stdout: decodeUtf8(Buffer.from(result.stdout ?? []), `${label} stdout`),
  };
}

function verifyHost(expected, fixture) {
  if (fixture) return;
  const uname = runSystemInspection("/usr/bin/uname", ["-m"], "host architecture check");
  if (uname.status !== 0) fail(`host architecture check exited ${uname.status}`);
  const architecture = uname.stdout.trim();
  if (process.platform !== expected.platform || architecture !== expected.architecture) {
    fail(
      `host identity drift: expected ${expected.platform}/${expected.architecture}, got ${process.platform}/${architecture}`,
    );
  }
  if (os.release() !== expected.kernel_release || os.version() !== expected.kernel_version) {
    fail("host kernel identity drift");
  }
  verifyMeasurement(
    "/etc/os-release",
    { bytes: expected.os_release_bytes, sha256: expected.os_release_sha256 },
    "host OS release",
  );
  const libc = runSystemInspection("/usr/bin/getconf", ["GNU_LIBC_VERSION"], "host libc check");
  if (libc.status !== 0 || libc.stdout.trim() !== expected.libc) {
    fail(`host libc identity drift: expected ${expected.libc}, got ${libc.stdout.trim() || libc.stderr.trim()}`);
  }
}

function verifyDependencies(executable, expectedDependencies) {
  if (!Array.isArray(expectedDependencies) || expectedDependencies.length === 0) return;
  const ldd = runSystemInspection("/usr/bin/ldd", [executable], "executable dependency check");
  if (ldd.status !== 0) fail(`failed to inspect executable dependencies: ${ldd.stderr}`);
  const resolved = new Map();
  for (const rawLine of ldd.stdout.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (/=>\s+not found\b/u.test(line)) {
      fail(`unresolved runtime dependency: ${line}`);
    }
    const arrow = line.match(/^(\S+)\s+=>\s+(\/\S+)\s+\(/u);
    if (arrow) {
      if (resolved.has(arrow[1])) {
        fail(`duplicate runtime dependency reported by ldd: ${arrow[1]}`);
      }
      resolved.set(arrow[1], arrow[2]);
      continue;
    }
    const loader = line.match(/^(\/\S+)\s+\(/u);
    if (loader) {
      const soname = path.basename(loader[1]);
      if (resolved.has(soname)) {
        fail(`duplicate runtime loader reported by ldd: ${soname}`);
      }
      resolved.set(soname, loader[1]);
      continue;
    }
    if (/^(?:linux-vdso|linux-gate)\S*\s+\(/u.test(line)) continue;
    fail(`unexpected ldd dependency output line: ${line}`);
  }
  const matched = new Set();
  for (const expected of expectedDependencies) {
    const soname = expected.soname ?? expected.name;
    const key = resolved.has(soname) ? soname : resolved.has(expected.name) ? expected.name : undefined;
    if (key === undefined) fail(`runtime dependency is not resolved: ${expected.name}`);
    if (matched.has(key)) fail(`duplicate expected runtime dependency: ${key}`);
    matched.add(key);
    verifyMeasurement(resolved.get(key), expected, `runtime dependency ${expected.name}`);
  }
  for (const soname of resolved.keys()) {
    if (!matched.has(soname)) {
      fail(`unexpected runtime dependency: ${soname}`);
    }
  }
}

function assertExactKeys(value, expected, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(`${label} must be an object`);
  }
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (!sameValue(actual, wanted)) {
    fail(`${label} fields are malformed: expected ${wanted.join(", ")}, got ${actual.join(", ")}`);
  }
}

function validateAmbiguityCase(value, id) {
  assertExactKeys(
    value,
    [
      "code",
      "explicit_n_sha256",
      "group_id",
      "mutation_index_zero_based",
      "placement_class",
      "raw_input_sha256",
      "result_orientation_class",
      "run_class",
      "source_base",
      "source_row_id",
      "source_sequence_sha256",
      "unchanged_source_sha256",
    ],
    `ambiguity case ${id}`,
  );
  for (const field of [
    "code",
    "group_id",
    "placement_class",
    "result_orientation_class",
    "run_class",
    "source_base",
    "source_row_id",
  ]) {
    if (typeof value[field] !== "string" || value[field].length === 0) {
      fail(`ambiguity case ${id} ${field} is malformed`);
    }
  }
  if (!AMBIGUITY_CODES.includes(value.code)) fail(`ambiguity case ${id} code is unsupported`);
  if (!RESULT_ORIENTATION_CLASSES.includes(value.result_orientation_class)) {
    fail(`ambiguity case ${id} result orientation class is unsupported`);
  }
  if (!RUN_CLASSES.includes(value.run_class)) {
    fail(`ambiguity case ${id} run class is unsupported`);
  }
  if (!/^[ACGT]$/.test(value.source_base)) {
    fail(`ambiguity case ${id} source base is malformed`);
  }
  for (const field of [
    "explicit_n_sha256",
    "raw_input_sha256",
    "source_sequence_sha256",
    "unchanged_source_sha256",
  ]) {
    if (!/^[0-9a-f]{64}$/.test(value[field])) {
      fail(`ambiguity case ${id} ${field} is malformed`);
    }
  }
  if (!Number.isSafeInteger(value.mutation_index_zero_based) || value.mutation_index_zero_based < 0) {
    fail(`ambiguity case ${id} mutation index is malformed`);
  }
}

function validateRowBinding(row) {
  const index = row.case.mutation_index_zero_based;
  if (index >= row.sequence.length) fail(`ambiguity case ${row.id} mutation index is outside the query`);
  const expectedDigest = {
    "raw-code": row.case.raw_input_sha256,
    "explicit-n": row.case.explicit_n_sha256,
    "unchanged-source": row.case.unchanged_source_sha256,
  }[row.case.run_class];
  const symbol = row.sequence[index];
  if (
    row.sequence_digest !== expectedDigest ||
    (row.case.run_class === "raw-code" && symbol !== row.case.code) ||
    (row.case.run_class === "explicit-n" && symbol !== "N") ||
    (row.case.run_class === "unchanged-source" && symbol !== row.case.source_base)
  ) {
    fail(`ambiguity case ${row.id} run-class binding drift`);
  }
  const orientedSource = `${row.sequence.slice(0, index)}${row.case.source_base}${row.sequence.slice(index + 1)}`;
  if (sha256(orientedSource) !== row.case.unchanged_source_sha256) {
    fail(`ambiguity case ${row.id} unchanged-source reconstruction drift`);
  }
  if (sha256(orientedSource) !== row.case.source_sequence_sha256) {
    fail(`ambiguity case ${row.id} source-sequence binding drift`);
  }
}

function parseFasta(file) {
  const bytes = fs.readFileSync(file);
  const text = decodeUtf8(bytes, `corpus FASTA ${path.basename(file)}`);
  if (text.includes("\0") || text.includes("\r") || !text.endsWith("\n")) {
    fail(`corpus FASTA has noncanonical bytes: ${path.basename(file)}`);
  }
  const records = [];
  let current = null;
  for (const line of text.slice(0, -1).split("\n")) {
    if (line.startsWith(">")) {
      if (current) records.push(current);
      const id = line.slice(1);
      if (!id || /\s/.test(id)) fail(`corpus FASTA has an invalid header: ${line}`);
      validateRowId(id, "corpus FASTA");
      current = { id, sequence: "" };
    } else {
      if (!current || !/^[ACGTRYSWKMBDHVN]+$/.test(line)) {
        fail(`corpus FASTA has invalid ambiguity sequence content: ${path.basename(file)}`);
      }
      current.sequence += line;
    }
  }
  if (current) records.push(current);
  if (records.some((record) => record.sequence.length === 0)) {
    fail(`corpus FASTA has an empty record: ${path.basename(file)}`);
  }
  return records;
}

function loadCorpus(args, contract) {
  const manifestPath = path.join(args.corpusRoot, "manifest.json");
  const identityPath = path.isAbsolute(contract.corpus.identity.path)
    ? contract.corpus.identity.path
    : path.resolve(path.dirname(args.contract), contract.corpus.identity.path);
  verifyMeasurement(manifestPath, contract.corpus.manifest, "ambiguity corpus manifest");
  verifyMeasurement(identityPath, contract.corpus.identity, "ambiguity corpus identity");
  for (const [filename, expected] of Object.entries(contract.corpus.files)) {
    if (filename !== path.basename(filename) || !filename.endsWith(".fa")) {
      fail(`unsafe ambiguity corpus filename: ${filename}`);
    }
    verifyMeasurement(path.join(args.corpusRoot, filename), expected, `ambiguity corpus FASTA ${filename}`);
  }
  const manifest = JSON.parse(decodeUtf8(fs.readFileSync(manifestPath), "ambiguity corpus manifest"));
  const identity = JSON.parse(decodeUtf8(fs.readFileSync(identityPath), "ambiguity corpus identity"));
  if (manifest.schema !== "cdr3po.ambiguity-conformance-corpus/1") {
    fail(`unsupported ambiguity corpus schema: ${manifest.schema}`);
  }
  if (identity.schema !== "cdr3po.ambiguity-conformance-identity/1") {
    fail(`unsupported ambiguity corpus identity schema: ${identity.schema}`);
  }
  if (
    manifest.corpus_id !== contract.corpus.id ||
    identity.corpus_id !== contract.corpus.id ||
    manifest.summary?.records !== contract.corpus.records ||
    identity.records !== contract.corpus.records ||
    !sameValue(manifest.coverage, contract.corpus.coverage) ||
    !sameValue(identity.coverage, contract.corpus.coverage)
  ) {
    fail("ambiguity corpus identity/count/coverage contract drift");
  }
  for (const [filename, expected] of Object.entries(contract.corpus.files)) {
    if (!sameValue(identity.files?.[filename], expected)) {
      fail(`tracked ambiguity corpus identity drift for ${filename}`);
    }
  }
  if (!sameValue(identity.files?.["manifest.json"], contract.corpus.manifest)) {
    fail("tracked ambiguity corpus manifest identity drift");
  }
  if (!Array.isArray(manifest.rows) || manifest.rows.length !== contract.corpus.records) {
    fail("ambiguity corpus manifest row count drift");
  }

  const rowsById = new Map();
  const groups = new Map();
  const observed = {
    codes: new Set(),
    organism_locus_strata: new Set(),
    placement_classes: new Set(),
    result_orientation_classes: new Set(),
    run_classes: new Set(),
  };
  const codePlacements = new Set();
  for (const row of manifest.rows) {
    assertExactKeys(
      row,
      ["case", "id", "locus", "organism", "sequence", "sequence_digest"],
      `ambiguity corpus row ${row?.id ?? "<unknown>"}`,
    );
    if (
      typeof row.id !== "string" ||
      typeof row.sequence !== "string" ||
      typeof row.sequence_digest !== "string" ||
      !/^[ACGTRYSWKMBDHVN]+$/.test(row.sequence) ||
      sha256(row.sequence) !== row.sequence_digest ||
      row.organism !== "human" ||
      row.locus !== "IGH"
    ) {
      fail("ambiguity corpus has a malformed row");
    }
    validateRowId(row.id, "ambiguity corpus manifest");
    if (rowsById.has(row.id)) fail(`ambiguity corpus contains duplicate row ID: ${row.id}`);
    validateAmbiguityCase(row.case, row.id);
    validateRowBinding(row);
    const group = groups.get(row.case.group_id) ?? {
      code: row.case.code,
      explicit_n_sha256: row.case.explicit_n_sha256,
      mutation_index_zero_based: row.case.mutation_index_zero_based,
      placement_class: row.case.placement_class,
      raw_input_sha256: row.case.raw_input_sha256,
      result_orientation_class: row.case.result_orientation_class,
      run_classes: new Set(),
      source_base: row.case.source_base,
      source_row_id: row.case.source_row_id,
      source_sequence_sha256: row.case.source_sequence_sha256,
      unchanged_source_sha256: row.case.unchanged_source_sha256,
    };
    if (
      group.code !== row.case.code ||
      group.explicit_n_sha256 !== row.case.explicit_n_sha256 ||
      group.mutation_index_zero_based !== row.case.mutation_index_zero_based ||
      group.placement_class !== row.case.placement_class ||
      group.raw_input_sha256 !== row.case.raw_input_sha256 ||
      group.result_orientation_class !== row.case.result_orientation_class ||
      group.source_base !== row.case.source_base ||
      group.source_row_id !== row.case.source_row_id ||
      group.source_sequence_sha256 !== row.case.source_sequence_sha256 ||
      group.unchanged_source_sha256 !== row.case.unchanged_source_sha256 ||
      group.run_classes.has(row.case.run_class)
    ) {
      fail(`ambiguity corpus group identity drift: ${row.case.group_id}`);
    }
    group.run_classes.add(row.case.run_class);
    groups.set(row.case.group_id, group);
    observed.codes.add(row.case.code);
    observed.organism_locus_strata.add(`${row.organism}-${row.locus}`);
    observed.placement_classes.add(row.case.placement_class);
    observed.result_orientation_classes.add(row.case.result_orientation_class);
    observed.run_classes.add(row.case.run_class);
    codePlacements.add(`${row.case.code}\t${row.case.placement_class}`);
    rowsById.set(row.id, row);
  }
  for (const [groupId, group] of groups) {
    if (!sameValue([...group.run_classes].sort(), [...RUN_CLASSES].sort())) {
      fail(`ambiguity corpus group control coverage drift: ${groupId}`);
    }
  }
  for (const code of AMBIGUITY_CODES) {
    for (const placement of REQUIRED_PLACEMENT_CLASSES) {
      if (!codePlacements.has(`${code}\t${placement}`)) {
        fail(`ambiguity corpus lacks required code/placement group: ${code}/${placement}`);
      }
    }
  }
  for (const code of AMBIGUITY_CODES) {
    const probeGroup = groups.get(`ambiguity-v1-existing-probe-${code.toLowerCase()}`);
    if (
      !probeGroup ||
      probeGroup.source_row_id !== "natural-v1-human-igh-001" ||
      probeGroup.mutation_index_zero_based !== 250 ||
      probeGroup.placement_class !== "cdr2"
    ) {
      fail(`ambiguity corpus historical index-250 probe binding drift: ${code}`);
    }
  }
  const observedCoverage = {
    codes: [...observed.codes].sort(
      (left, right) => AMBIGUITY_CODES.indexOf(left) - AMBIGUITY_CODES.indexOf(right),
    ),
    groups: groups.size,
    organism_locus_strata: [...observed.organism_locus_strata].sort(),
    placement_classes: [...observed.placement_classes].sort(),
    result_orientation_classes: [...observed.result_orientation_classes].sort(),
    run_classes: [...observed.run_classes].sort(),
  };
  const declaredCoverage = {
    codes: contract.corpus.coverage.codes,
    groups: contract.corpus.coverage.groups,
    organism_locus_strata: [...contract.corpus.coverage.organism_locus_strata].sort(),
    placement_classes: [...contract.corpus.coverage.placement_classes].sort(),
    result_orientation_classes: [...contract.corpus.coverage.result_orientation_classes].sort(),
    run_classes: [...contract.corpus.coverage.run_classes].sort(),
  };
  if (!sameValue(observedCoverage, declaredCoverage)) {
    fail("ambiguity corpus coverage metadata does not match corpus rows");
  }

  const jobs = [];
  const seenFastaIds = new Set();
  for (const filename of Object.keys(contract.corpus.files)) {
    for (const record of parseFasta(path.join(args.corpusRoot, filename))) {
      if (seenFastaIds.has(record.id)) fail(`ambiguity FASTA duplicates row ID: ${record.id}`);
      seenFastaIds.add(record.id);
      const row = rowsById.get(record.id);
      if (!row) fail(`ambiguity FASTA row is absent from manifest: ${record.id}`);
      if (record.sequence !== row.sequence) {
        fail(`ambiguity FASTA/manifest sequence mismatch for ${record.id}`);
      }
      if (filename !== `${row.organism}-${row.locus.toLowerCase()}.fa`) {
        fail(`ambiguity FASTA stratum mismatch for ${record.id}`);
      }
      jobs.push({ ...row, referenceId: referenceIdForOrganism(row.organism) });
    }
  }
  if (
    jobs.length !== contract.corpus.records ||
    rowsById.size !== jobs.length ||
    jobs.length !== manifest.rows.length ||
    !jobs.every((job, index) => job.id === manifest.rows[index].id)
  ) {
    fail("ambiguity FASTA/manifest coverage or ordering mismatch");
  }
  return { identity, jobs, manifest };
}

function referenceIdForOrganism(organism) {
  if (organism === "human") return "human-bcr@1";
  fail(`unsupported ambiguity corpus organism: ${organism}`);
}

function referencePathForId(args, referenceId) {
  if (referenceId === "human-bcr@1") return args.humanReference;
  fail(`unsupported ambiguity reference pack: ${referenceId}`);
}

function runControlledReplay(args, contract, corpus, stagingRoot) {
  const runsRoot = path.join(stagingRoot, "runs");
  fs.mkdirSync(runsRoot, { recursive: true, mode: 0o700 });
  const runs = [];
  for (let runNumber = 1; runNumber <= 2; runNumber += 1) {
    const runRoot = path.join(runsRoot, `run-${runNumber}`);
    fs.mkdirSync(runRoot, { mode: 0o700 });
    runs.push(runOne(args, contract, corpus.jobs, runRoot, runNumber));
  }
  compareRuns(runs[0], runs[1]);
  const identities = runs.map(deterministicIdentity);
  if (!identities[0].bytes.equals(identities[1].bytes)) {
    fail("controlled ambiguity oracle replay is nondeterministic: canonical evidence identity");
  }
  for (let index = 0; index < runs.length; index += 1) {
    writeControlledFile(
      path.join(runs[index].root, "deterministic-identity.json"),
      identities[index].bytes,
    );
  }
  return { identity: identities[0].measurement, runs };
}

function deterministicIdentity(run) {
  const value = {
    aggregate: run.summary.aggregate,
    command_index: run.summary.command_index,
    per_row_index: run.summary.per_row_index,
    rows: run.summary.rows,
    stderr_index: run.summary.stderr_index,
  };
  const bytes = Buffer.from(canonicalJson(value));
  return { bytes, measurement: { bytes: bytes.length, sha256: sha256(bytes) } };
}

function runOne(args, contract, jobs, runRoot, runNumber) {
  const jobsRoot = path.resolve(path.join(runRoot, "jobs"));
  fs.mkdirSync(jobsRoot, { mode: 0o700 });
  const rows = [];
  for (const job of jobs) {
    validateRowId(job.id, "ambiguity replay job");
    const jobRoot = path.resolve(jobsRoot, job.id);
    if (path.dirname(jobRoot) !== jobsRoot) {
      fail(`ambiguity replay job ID escapes jobs directory: ${job.id}`);
    }
    fs.mkdirSync(jobRoot, { mode: 0o700 });
    rows.push(runJob(args, contract, job, jobRoot));
  }
  const aggregateBytes = Buffer.from(
    rows.map((row) => JSON.stringify(canonical(row.comparator))).join("\n") + "\n",
  );
  const commandIndexBytes = Buffer.from(
    rows.map((row) => `${row.id}\t${row.command.sha256}`).join("\n") + "\n",
  );
  const stderrIndexBytes = Buffer.from(
    rows.map((row) => `${row.id}\t${row.normalizedStderr.sha256}`).join("\n") + "\n",
  );
  const perRowIndexBytes = Buffer.from(
    rows
      .map(
        (row) =>
          `${row.id}\t${row.rawAirr.sha256}\t${row.comparatorMeasurement.sha256}\t${row.normalizedStderr.sha256}`,
      )
      .join("\n") + "\n",
  );
  writeControlledFile(path.join(runRoot, "aggregate.jsonl"), aggregateBytes);
  writeControlledFile(path.join(runRoot, "commands.sha256.tsv"), commandIndexBytes);
  writeControlledFile(path.join(runRoot, "stderr.sha256.tsv"), stderrIndexBytes);
  writeControlledFile(path.join(runRoot, "rows.sha256.tsv"), perRowIndexBytes);
  const summary = {
    aggregate: { bytes: aggregateBytes.length, sha256: sha256(aggregateBytes) },
    command_index: { bytes: commandIndexBytes.length, sha256: sha256(commandIndexBytes) },
    per_row_index: { bytes: perRowIndexBytes.length, sha256: sha256(perRowIndexBytes) },
    rows: rows.length,
    run: runNumber,
    stderr_index: { bytes: stderrIndexBytes.length, sha256: sha256(stderrIndexBytes) },
  };
  writeCanonicalJson(path.join(runRoot, "run.json"), summary);
  return { root: runRoot, rows, summary };
}

function runJob(args, contract, job, jobRoot) {
  const reference = referencePathForId(args, job.referenceId);
  const queryPath = path.join(jobRoot, "query.fa");
  const outputPrefix = path.join(jobRoot, "out");
  writeControlledFile(queryPath, `>${job.id}\n${job.sequence}\n`);
  const commandArguments = contract.invocation.arguments.map((argument) =>
    argument
      .replace("{reference}", () => reference)
      .replace("{query}", () => queryPath)
      .replace("{output_prefix}", () => outputPrefix),
  );
  const result = spawnSync(args.executable, commandArguments, {
    cwd: jobRoot,
    encoding: null,
    env: { ...contract.invocation.environment },
    maxBuffer: ORACLE_OUTPUT_MAX_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  const stdout = Buffer.from(result.stdout ?? []);
  const stderr = Buffer.from(result.stderr ?? []);
  writeControlledFile(path.join(jobRoot, "airr.raw.tsv"), stdout);
  writeControlledFile(path.join(jobRoot, "stderr.raw.log"), stderr);
  if (result.error) {
    fail(`ambiguity oracle process failed for ${job.id}; child diagnostics retained in controlled storage`);
  }
  if (result.signal) {
    fail(
      `ambiguity oracle process terminated by signal ${result.signal} for ${job.id}; stdout SHA-256 ${sha256(stdout)}; stderr SHA-256 ${sha256(stderr)}; child diagnostics retained in controlled storage`,
    );
  }
  if (result.status !== 0) {
    fail(
      `ambiguity oracle process exited ${result.status} for ${job.id}; stdout SHA-256 ${sha256(stdout)}; stderr SHA-256 ${sha256(stderr)}; child diagnostics retained in controlled storage`,
    );
  }
  const comparator = parseAirr(stdout, job, contract.comparator);
  const normalizedStderr = normalizeStderr(stderr, contract.stderr_policy, job.referenceId);
  const comparatorBytes = Buffer.from(canonicalJson(comparator));
  writeControlledFile(path.join(jobRoot, "comparator.json"), comparatorBytes);
  writeControlledFile(path.join(jobRoot, "stderr.normalized.txt"), normalizedStderr.bytes);
  const commandRecord = {
    arguments: contract.invocation.arguments,
    environment: contract.invocation.environment,
    executable_sha256: contract.oracle.executable.sha256,
    reference: job.referenceId,
  };
  const commandBytes = Buffer.from(canonicalJson(commandRecord));
  writeControlledFile(path.join(jobRoot, "command.json"), commandBytes);
  return {
    command: { bytes: commandBytes.length, sha256: sha256(commandBytes) },
    comparator,
    comparatorMeasurement: { bytes: comparatorBytes.length, sha256: sha256(comparatorBytes) },
    id: job.id,
    normalizedStderr: normalizedStderr.measurement,
    rawAirr: { bytes: stdout.length, sha256: sha256(stdout) },
    referenceId: job.referenceId,
    warnings: normalizedStderr.warnings,
  };
}

function parseAirr(bytes, job, comparatorContract) {
  if (bytes.includes(0)) fail(`AIRR output contains NUL for ${job.id}`);
  const text = decodeUtf8(bytes, `AIRR output for ${job.id}`)
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n");
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  if (lines.length !== 2) {
    fail(
      `AIRR output must contain exactly one header and one row for ${job.id}; got ${lines.length} lines`,
    );
  }
  if (lines[0] !== AIRR_COLUMNS.join("\t")) fail(`AIRR header mismatch for ${job.id}`);
  const fields = lines[1].split("\t");
  if (fields.length !== AIRR_COLUMNS.length) {
    fail(`AIRR result row has ${fields.length} columns for ${job.id}; expected ${AIRR_COLUMNS.length}`);
  }
  if (fields[0] !== job.id) fail(`AIRR sequence_id mismatch for ${job.id}: got ${fields[0]}`);
  if (fields[1] !== job.sequence) fail(`AIRR sequence mismatch for ${job.id}`);
  const source = Object.fromEntries(AIRR_COLUMNS.map((column, index) => [column, fields[index]]));
  const mapped = {};
  for (const field of comparatorContract.fields) {
    if (source[field] === "") {
      mapped[field] = null;
    } else if (comparatorContract.numeric_fields.includes(field)) {
      mapped[field] = { kind: "decimal", value: canonicalDecimal(source[field], field, job.id) };
    } else {
      mapped[field] = source[field];
    }
  }
  return { fields: mapped, id: job.id, schema: comparatorContract.schema };
}

function canonicalDecimal(value, field, id) {
  if (!/^(?:0|[1-9]\d*|0\d+)(?:\.\d+)?$/.test(value)) {
    fail(`invalid canonical decimal source value for ${id} ${field}: ${value}`);
  }
  let [integer, fraction = ""] = value.split(".");
  integer = integer.replace(/^0+(?=\d)/, "");
  fraction = fraction.replace(/0+$/, "");
  return fraction ? `${integer}.${fraction}` : integer;
}

function normalizeStderr(bytes, policy, referenceId) {
  if (bytes.includes(0)) fail("stderr contains NUL");
  const text = decodeUtf8(bytes, "stderr")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n");
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  const timestamp = new RegExp(policy.timestamp_pattern);
  const normalized = [];
  for (const line of lines) {
    if (line.length === 0) fail("stderr contains an unexpected blank line");
    if (!timestamp.test(line)) {
      fail("stderr line lacks the pinned TRUST4 timestamp prefix");
    }
    normalized.push(line.replace(timestamp, ""));
  }
  if (normalized.length < 2) fail("stderr is missing required progress lines");
  if (
    normalized.at(-2) !== "Start to annotate assemblies." ||
    normalized.at(-1) !== "Finish annotation."
  ) {
    fail("stderr progress-line content or order drift");
  }
  const warnings = normalized.slice(0, -2);
  const allowlist = policy.allowlists[referenceId];
  if (!Array.isArray(allowlist)) fail(`stderr allowlist is missing for ${referenceId}`);
  for (const warning of warnings) {
    if (!allowlist.includes(warning)) {
      fail(`stderr line is not allowlisted for ${referenceId}`);
    }
  }
  const normalizedBytes = Buffer.from(`${normalized.join("\n")}\n`);
  return {
    bytes: normalizedBytes,
    measurement: { bytes: normalizedBytes.length, sha256: sha256(normalizedBytes) },
    warnings,
  };
}

function compareRuns(first, second) {
  if (first.rows.length !== second.rows.length) {
    fail("controlled ambiguity oracle replay is nondeterministic: row count differs");
  }
  const differences = [];
  for (let index = 0; index < first.rows.length; index += 1) {
    const left = first.rows[index];
    const right = second.rows[index];
    for (const field of ["id", "referenceId"]) {
      if (left[field] !== right[field]) differences.push(`${left.id}:${field}`);
    }
    for (const field of ["command", "rawAirr", "comparatorMeasurement", "normalizedStderr"]) {
      if (!sameValue(left[field], right[field])) differences.push(`${left.id}:${field}`);
    }
  }
  for (const field of ["aggregate", "command_index", "per_row_index", "stderr_index"]) {
    if (!sameValue(first.summary[field], second.summary[field])) differences.push(`run:${field}`);
  }
  for (const filename of [
    "aggregate.jsonl",
    "commands.sha256.tsv",
    "rows.sha256.tsv",
    "stderr.sha256.tsv",
  ]) {
    const left = fs.readFileSync(path.join(first.root, filename));
    const right = fs.readFileSync(path.join(second.root, filename));
    if (!left.equals(right)) differences.push(`run:${filename}:bytes`);
  }
  for (let index = 0; index < first.rows.length; index += 1) {
    const leftRoot = path.join(first.root, "jobs", first.rows[index].id);
    const rightRoot = path.join(second.root, "jobs", second.rows[index].id);
    for (const filename of [
      "airr.raw.tsv",
      "command.json",
      "comparator.json",
      "stderr.normalized.txt",
    ]) {
      const left = fs.readFileSync(path.join(leftRoot, filename));
      const right = fs.readFileSync(path.join(rightRoot, filename));
      if (!left.equals(right)) differences.push(`${first.rows[index].id}:${filename}:bytes`);
    }
  }
  if (differences.length > 0) {
    fail(
      `controlled ambiguity oracle replay is nondeterministic: ${differences.slice(0, 12).join(", ")}`,
    );
  }
  for (const row of first.rows) {
    if (row.comparator.fields.rev_comp !== "F") {
      fail(`controlled ambiguity oracle produced unsupported reverse result: ${row.id}`);
    }
  }
}

function buildEvidence(contract, corpus, replay, contractMeasurement) {
  const runs = replay.runs;
  const fixture = contract.fixture === true;
  const warningCounts = {};
  for (const row of runs[0].rows) {
    for (const warning of row.warnings) {
      const key = `${row.referenceId}\t${warning}`;
      warningCounts[key] = (warningCounts[key] ?? 0) + 1;
    }
  }
  return {
    comparator: contract.comparator,
    corpus: {
      coverage: contract.corpus.coverage,
      files: contract.corpus.files,
      id: contract.corpus.id,
      identity: contract.corpus.identity,
      manifest: contract.corpus.manifest,
      records: contract.corpus.records,
    },
    determinism: {
      aggregate_sha256: runs[0].summary.aggregate.sha256,
      byte_identical: true,
      canonical_evidence_identity: replay.identity,
      command_index_sha256: runs[0].summary.command_index.sha256,
      per_row_index_sha256: runs[0].summary.per_row_index.sha256,
      stderr_index_sha256: runs[0].summary.stderr_index.sha256,
    },
    execution_limits: { output_max_bytes_per_stream: ORACLE_OUTPUT_MAX_BYTES },
    invocation: contract.invocation,
    limitations: contract.limitations,
    oracle: contract.oracle,
    oracle_contract: contractMeasurement,
    references: contract.references,
    replay: contract.replay,
    reverse_result_unavailability: contract.reverse_result_unavailability,
    rows: runs[0].rows.map((row) => ({
      airr_sha256: row.rawAirr.sha256,
      command_sha256: row.command.sha256,
      comparator_sha256: row.comparatorMeasurement.sha256,
      id: row.id,
      normalized_stderr_sha256: row.normalizedStderr.sha256,
      reference: row.referenceId,
    })),
    schema: fixture
      ? "cdr3po.trust4-ambiguity-oracle-fixture-evidence/1"
      : "cdr3po.trust4-ambiguity-oracle-evidence/1",
    status: fixture ? "SYNTHETIC_FIXTURE_EVIDENCE" : "DETERMINISTIC_AMBIGUITY_ORACLE_EVIDENCE",
    ...(fixture ? { fixture: true } : {}),
    stderr_policy: {
      allowlists: contract.stderr_policy.allowlists,
      normalization: contract.stderr_policy.normalization,
      observed_warning_counts: warningCounts,
      required_order: contract.stderr_policy.required_order,
    },
    totals: { rows: runs[0].rows.length, runs: runs.length, unknown_warnings: 0 },
  };
}

function humanSummary(evidence) {
  const fixtureNotice = evidence.fixture
    ? "\n> **Synthetic fixture evidence only.** This output cannot be used as TRUST4 ambiguity oracle evidence.\n"
    : "";
  return `# TRUST4 v1.1.10 deterministic ambiguity oracle evidence

Status: **${evidence.status}**
${fixtureNotice}

- Corpus: \`${evidence.corpus.id}\`, ${evidence.corpus.records} rows, ${evidence.corpus.coverage.groups} control groups
- Codes: ${evidence.corpus.coverage.codes.map((code) => `\`${code}\``).join(", ")}
 - Result orientation classes: ${evidence.corpus.coverage.result_orientation_classes.map((value) => `\`${value}\``).join(", ")}
 - Organism/locus strata: ${evidence.corpus.coverage.organism_locus_strata.map((value) => `\`${value}\``).join(", ")}
- Placement classes: ${evidence.corpus.coverage.placement_classes.map((value) => `\`${value}\``).join(", ")}
- Run classes: ${evidence.corpus.coverage.run_classes.map((value) => `\`${value}\``).join(", ")}
- Complete runs: ${evidence.totals.runs}; rows per run: ${evidence.totals.rows}; unknown warnings: ${evidence.totals.unknown_warnings}
- Reverse-result source search: ${evidence.reverse_result_unavailability.searches.length} bound searches, ${evidence.reverse_result_unavailability.searches.reduce((total, search) => total + search.checked, 0)} checked inputs, zero reverse results; status \`${evidence.reverse_result_unavailability.status}\`
- Aggregate comparator SHA-256: \`${evidence.determinism.aggregate_sha256}\`
- Canonical evidence identity: ${evidence.determinism.canonical_evidence_identity.bytes} bytes, SHA-256 \`${evidence.determinism.canonical_evidence_identity.sha256}\`
- TRUST4: ${evidence.oracle.version}, commit \`${evidence.oracle.commit}\`
- Comparator: ${evidence.comparator.fields.length} exact fields
- Publication authorized: ${evidence.limitations.publication_authorized}

This controlled artifact establishes deterministic upstream oracle evidence only for the exact ambiguity corpus, references, invocation, and fields identified above. It does not establish cdr3po TRUST4 Oracle Parity, Distribution Qualification, clinical validity, broader IUPAC semantics, or publication authority.
`;
}

function publish(evidenceRoot, stagingRoot) {
  const outputPath = path.resolve(evidenceRoot);
  const parentPath = path.dirname(outputPath);
  const outputName = path.basename(outputPath);
  const stagingName = path.basename(path.resolve(stagingRoot));
  if (path.dirname(path.resolve(stagingRoot)) !== parentPath) {
    fail(`staging root must be a sibling of evidence root: ${evidenceRoot}`);
  }
  const parentFd = openDirectoryPath(parentPath);
  try {
    const anchoredOutput = path.join(descriptorPath(parentFd), outputName);
    const existing = fs.lstatSync(anchoredOutput, { bigint: true, throwIfNoEntry: false });
    let removedEmptyMode;
    if (existing !== undefined) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        fail(`evidence root is not an empty directory: ${evidenceRoot}`);
      }
      const targetFd = fs.openSync(
        anchoredOutput,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
      );
      let targetStat;
      try {
        if (fs.readdirSync(descriptorPath(targetFd)).length > 0) {
          fail(`evidence root must be empty: ${evidenceRoot}`);
        }
        targetStat = fs.fstatSync(targetFd, { bigint: true });
      } finally {
        fs.closeSync(targetFd);
      }
      const current = fs.lstatSync(anchoredOutput, { bigint: true, throwIfNoEntry: false });
      if (!current || !sameFile(targetStat, current)) {
        fail(`evidence root identity changed during publication: ${evidenceRoot}`);
      }
      removedEmptyMode = Number(targetStat.mode & 0o777n);
      fs.rmdirSync(anchoredOutput);
    }
    try {
      renameExclusive(parentFd, stagingName, outputName);
    } catch (renameError) {
      if (
        removedEmptyMode !== undefined &&
        fs.lstatSync(anchoredOutput, { throwIfNoEntry: false }) === undefined
      ) {
        try { fs.mkdirSync(anchoredOutput, { mode: removedEmptyMode }); } catch {}
      }
      throw renameError;
    }
  } finally {
    fs.closeSync(parentFd);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const contractBytes = fs.readFileSync(args.contract);
  const contract = JSON.parse(decodeUtf8(contractBytes, "ambiguity oracle contract"));
  validateContract(contract);
  const approved = verifyControlledEvidenceRoot(args.evidenceRoot, contract.storage);
  const existingEvidence = fs.lstatSync(args.evidenceRoot, { throwIfNoEntry: false });
  if (existingEvidence !== undefined) {
    if (existingEvidence.isSymbolicLink() || !existingEvidence.isDirectory()) {
      fail(`evidence root is not an empty directory: ${args.evidenceRoot}`);
    }
    if (fs.readdirSync(args.evidenceRoot).length > 0) {
      fail(`evidence root must be empty: ${args.evidenceRoot}`);
    }
  }
  verifyRuntime(args, contract);
  const corpus = loadCorpus(args, contract);
  prepareControlledEvidenceParent(args.evidenceRoot, approved);
  const stagingRoot = fs.mkdtempSync(
    path.join(path.dirname(args.evidenceRoot), `.${path.basename(args.evidenceRoot)}.staging-`),
  );
  try {
    const replay = runControlledReplay(args, contract, corpus, stagingRoot);
    const evidence = buildEvidence(contract, corpus, replay, {
      bytes: contractBytes.length,
      sha256: sha256(contractBytes),
    });
    writeCanonicalJson(path.join(stagingRoot, "oracle-manifest.json"), evidence);
    writeControlledFile(path.join(stagingRoot, "SUMMARY.md"), humanSummary(evidence));
    publish(args.evidenceRoot, stagingRoot);
    process.stdout.write(
      `verified ${evidence.totals.rows} TRUST4 ambiguity oracle rows in two clean runs at ${args.evidenceRoot}\n`,
    );
  } catch (error) {
    // Preserve child diagnostics only inside the approved controlled staging
    // root so a failed replay can be investigated without public disclosure.
    throw error;
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`TRUST4 ambiguity oracle replay failed: ${error.message}\n`);
  process.exitCode = 1;
}
