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
    "--mouse-reference",
  ]);
  const values = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) fail(`unexpected argument: ${argument}`);
    if (!allowed.has(argument)) fail(`unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail(`missing value for ${argument}`);
    if (values.has(argument)) fail(`duplicate argument: ${argument}`);
    values.set(argument, value);
    index += 1;
  }
  for (const required of allowed) {
    if (!values.has(required)) fail(`missing required argument: ${required}`);
  }
  return {
    contract: path.resolve(values.get("--contract")),
    corpusRoot: path.resolve(values.get("--corpus-root")),
    evidenceRoot: path.resolve(values.get("--evidence-root")),
    executable: path.resolve(values.get("--executable")),
    humanReference: path.resolve(values.get("--human-reference")),
    mouseReference: path.resolve(values.get("--mouse-reference")),
  };
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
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

function comparable(value) {
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "path")
        .map(([key, entry]) => [key, comparable(entry)]),
    );
  }
  return value;
}

function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    fail(`${label} contains invalid UTF-8`);
  }
}

function isOutsidePath(relation) {
  return relation === ".." || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation);
}

function isPathWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === "" || !isOutsidePath(relative);
}

function isStrictlyWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative !== "" && !isOutsidePath(relative);
}

function verifyControlledEvidenceRoot(evidenceRoot, storage) {
  if (
    !storage ||
    !Array.isArray(storage.approved_evidence_roots) ||
    storage.approved_evidence_roots.length === 0
  ) {
    fail("oracle contract must declare approved controlled evidence roots");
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
  if (!approved) {
    fail(`evidence root is outside approved controlled roots: ${evidenceRoot}`);
  }
  rejectSymlinkComponents(approved.declared, evidenceRoot);
  const existingAncestor = nearestExistingAncestor(evidenceRoot);
  const ancestorReal = fs.realpathSync.native(existingAncestor);
  if (!isPathWithin(ancestorReal, approved.real)) {
    fail(`evidence root escapes its approved controlled root: ${evidenceRoot}`);
  }
  const entry = fs.lstatSync(evidenceRoot, { throwIfNoEntry: false });
  if (entry) {
    if (entry.isSymbolicLink()) {
      fail(`evidence root must not be a symbolic link: ${evidenceRoot}`);
    }
    if (!entry.isDirectory()) fail(`evidence root is not a directory: ${evidenceRoot}`);
  }
  return approved;
}

function rejectSymlinkComponents(root, candidate) {
  const relative = path.relative(root, candidate);
  let current = root;
  for (const component of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      fail(`evidence root contains a symbolic-link component: ${current}`);
    }
  }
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

function prepareControlledEvidenceParent(evidenceRoot, approved) {
  const parent = path.dirname(evidenceRoot);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  rejectSymlinkComponents(approved.declared, parent);
  const parentReal = fs.realpathSync.native(parent);
  if (!isPathWithin(parentReal, approved.real)) {
    fail(`evidence parent escapes its approved controlled root: ${parent}`);
  }
}

function writeCanonicalJson(file, value) {
  writeControlledFile(file, canonicalJson(value));
}

function writeControlledFile(file, bytes) {
  fs.writeFileSync(file, bytes, { mode: 0o600 });
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function verifyMeasurement(file, expected, label) {
  if (!fs.existsSync(file)) fail(`${label} is missing: ${file}`);
  const actual = measurement(file);
  if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
    fail(
      `${label} identity drift: expected ${expected.bytes} bytes/${expected.sha256}, got ${actual.bytes} bytes/${actual.sha256}`,
    );
  }
  return actual;
}

function sameValue(left, right) {
  return canonicalJson(comparable(left)) === canonicalJson(comparable(right));
}

function validateContract(contract) {
  if (contract.schema !== "cdr3po.trust4-oracle-contract/1") {
    fail(`unsupported oracle contract schema: ${contract.schema}`);
  }
  if (contract.comparator.schema !== "cdr3po.trust4-oracle-comparator/1") {
    fail(`unsupported comparator schema: ${contract.comparator.schema}`);
  }
  if (
    canonicalJson(contract.comparator.fields) !== canonicalJson(AIRR_COLUMNS.slice(1))
  ) {
    fail("oracle contract comparator field order drift");
  }
  if (
    canonicalJson(contract.comparator.numeric_fields) !==
    canonicalJson(["v_identity", "j_identity"])
  ) {
    fail("oracle contract numeric field set drift");
  }
  if (contract.invocation.threads !== 1) fail("oracle contract must use one thread");
  if (
    contract.invocation.environment.LC_ALL !== "C" ||
    contract.invocation.environment.TZ !== "UTC"
  ) {
    fail("oracle contract must pin LC_ALL=C and TZ=UTC");
  }
  if (
    canonicalJson(contract.invocation.arguments) !== canonicalJson(INVOCATION_ARGUMENTS)
  ) {
    fail("oracle contract invocation argument drift");
  }
}

function verifyRuntime(args, contract) {
  verifyReplayRuntime(contract.replay, contract.fixture);
  const executable = verifyMeasurement(
    args.executable,
    contract.oracle.executable,
    "executable",
  );
  verifyMeasurement(
    args.humanReference,
    contract.references["human-bcr@1"],
    "reference",
  );
  verifyMeasurement(
    args.mouseReference,
    contract.references["mouse-bcr@1"],
    "reference",
  );
  verifyEnvironmentInputs(args.executable, contract.oracle.environment, contract.fixture);
  verifyHost(contract.oracle.environment.host, contract.fixture);
  verifyDependencies(args.executable, contract.oracle.environment.dependencies);
  return executable;
}

function verifyReplayRuntime(replay, fixture) {
  if (fixture) return;
  if (!replay || !replay.runtime || !replay.source) {
    fail("oracle contract is missing replay runtime/source identity");
  }
  if (process.version !== replay.runtime.version) {
    fail(
      `replay Node version drift: expected ${replay.runtime.version}, got ${process.version}`,
    );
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
    fail("oracle contract must declare an absolute environment project root");
  }
  const environmentRoot = path.resolve(environment.project_root);
  const expectedExecutable = path.join(
    environmentRoot,
    ".pixi",
    "envs",
    "default",
    "bin",
    "annotator",
  );
  if (fs.realpathSync.native(executable) !== fs.realpathSync.native(expectedExecutable)) {
    fail(`oracle executable is outside the pinned environment layout: ${executable}`);
  }
  verifyMeasurement(
    path.join(environmentRoot, "pixi.lock"),
    environment.lock,
    "oracle environment lock",
  );
  verifyMeasurement(
    path.join(environmentRoot, "pixi.toml"),
    environment.manifest,
    "oracle environment manifest",
  );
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
    {
      bytes: expected.os_release_bytes,
      sha256: expected.os_release_sha256,
    },
    "host OS release",
  );
  const libc = runSystemInspection("/usr/bin/getconf", ["GNU_LIBC_VERSION"], "host libc check");
  if (libc.status !== 0 || libc.stdout.trim() !== expected.libc) {
    fail(
      `host libc identity drift: expected ${expected.libc}, got ${libc.stdout.trim() || libc.stderr.trim()}`,
    );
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

function loadCorpus(args, contract) {
  const manifestPath = path.join(args.corpusRoot, "manifest.json");
  const identityPath = path.isAbsolute(contract.corpus.identity.path)
    ? contract.corpus.identity.path
    : path.resolve(path.dirname(args.contract), "..", "..", contract.corpus.identity.path);
  verifyMeasurement(manifestPath, contract.corpus.manifest, "corpus manifest");
  verifyMeasurement(
    identityPath,
    contract.corpus.identity,
    "corpus identity",
  );
  for (const [filename, expected] of Object.entries(contract.corpus.files)) {
    if (filename !== path.basename(filename) || !filename.endsWith(".fa")) {
      fail(`unsafe corpus filename: ${filename}`);
    }
    const file = path.join(args.corpusRoot, filename);
    if (!fs.existsSync(file)) fail(`corpus file is missing: ${filename}`);
    const actual = measurement(file);
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
      fail(
        `corpus file identity drift for ${filename}: expected ${expected.bytes} bytes/${expected.sha256}, got ${actual.bytes} bytes/${actual.sha256}`,
      );
    }
  }

  const manifest = JSON.parse(decodeUtf8(fs.readFileSync(manifestPath), "corpus manifest"));
  const identity = JSON.parse(decodeUtf8(fs.readFileSync(identityPath), "corpus identity"));
  if (manifest.schema !== "cdr3po.qualification-corpus/1") {
    fail(`unsupported corpus manifest schema: ${manifest.schema}`);
  }
  if (identity.schema !== "cdr3po.qualification-corpus-identity/1") {
    fail(`unsupported corpus identity schema: ${identity.schema}`);
  }
  if (
    manifest.corpus_id !== contract.corpus.id ||
    identity.corpus_id !== contract.corpus.id ||
    manifest.summary.records !== contract.corpus.records ||
    identity.records !== contract.corpus.records
  ) {
    fail("corpus identity/count contract drift");
  }
  if (
    canonicalJson(manifest.summary.strata) !== canonicalJson(contract.corpus.strata) ||
    canonicalJson(identity.strata) !== canonicalJson(contract.corpus.strata)
  ) {
    fail("corpus stratum contract drift");
  }
  for (const [filename, expected] of Object.entries(contract.corpus.files)) {
    if (!sameValue(identity.files?.[filename], expected)) {
      fail(`tracked corpus identity drift for ${filename}`);
    }
  }
  if (!sameValue(identity.files?.["manifest.json"], contract.corpus.manifest)) {
    fail("tracked corpus manifest identity drift");
  }
  if (!Array.isArray(manifest.rows) || manifest.rows.length !== contract.corpus.records) {
    fail("corpus manifest row count drift");
  }

  const rowsById = new Map();
  for (const row of manifest.rows) {
    if (
      typeof row.id !== "string" ||
      typeof row.sequence !== "string" ||
      typeof row.sequence_digest !== "string" ||
      typeof row.organism !== "string" ||
      typeof row.locus !== "string"
    ) {
      fail("corpus manifest has a malformed row");
    }
    validateRowId(row.id, "corpus manifest");
    if (rowsById.has(row.id)) fail(`corpus contains duplicate row ID: ${row.id}`);
    if (sha256(row.sequence) !== row.sequence_digest) {
      fail(`corpus sequence digest drift for ${row.id}`);
    }
    rowsById.set(row.id, row);
  }

  const jobs = [];
  const seenFastaIds = new Set();
  for (const filename of Object.keys(contract.corpus.files)) {
    const records = parseFasta(path.join(args.corpusRoot, filename));
    for (const record of records) {
      if (seenFastaIds.has(record.id)) fail(`corpus FASTA duplicates row ID: ${record.id}`);
      seenFastaIds.add(record.id);
      const row = rowsById.get(record.id);
      if (!row) fail(`corpus FASTA row is absent from manifest: ${record.id}`);
      if (record.sequence !== row.sequence) {
        fail(`corpus FASTA/manifest sequence mismatch for ${record.id}`);
      }
      if (filename !== `${row.organism}-${row.locus.toLowerCase()}.fa`) {
        fail(`corpus FASTA stratum mismatch for ${record.id}`);
      }
      jobs.push({
        ...row,
        fastaFile: filename,
        referenceId: referenceIdForOrganism(row.organism),
      });
    }
  }
  if (
    jobs.length !== contract.corpus.records ||
    rowsById.size !== jobs.length ||
    jobs.length !== manifest.rows.length ||
    !jobs.every((job, index) => job.id === manifest.rows[index].id)
  ) {
    fail("corpus FASTA/manifest coverage or ordering mismatch");
  }
  return { identity, jobs, manifest };
}

function referenceIdForOrganism(organism) {
  if (organism === "human") return "human-bcr@1";
  if (organism === "mouse") return "mouse-bcr@1";
  fail(`unsupported corpus organism: ${organism}`);
}

function referencePathForId(args, referenceId) {
  if (referenceId === "human-bcr@1") return args.humanReference;
  if (referenceId === "mouse-bcr@1") return args.mouseReference;
  fail(`unsupported reference pack: ${referenceId}`);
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
      if (!current || !/^[ACGT]+$/.test(line)) {
        fail(`corpus FASTA has invalid sequence content: ${path.basename(file)}`);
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

// Internal execution only. Each caller verifies its own inputs and storage boundary.
export function runControlledReplay(args, contract, corpus, stagingRoot) {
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
  compareBuffers(
    identities[0].bytes,
    identities[1].bytes,
    "controlled oracle replay is nondeterministic: canonical evidence identity",
  );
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
  return {
    bytes,
    measurement: { bytes: bytes.length, sha256: sha256(bytes) },
  };
}

function runOne(args, contract, jobs, runRoot, runNumber) {
  const jobsRoot = path.resolve(path.join(runRoot, "jobs"));
  fs.mkdirSync(jobsRoot, { mode: 0o700 });
  const rows = [];
  for (const job of jobs) {
    validateRowId(job.id, "replay job");
    const jobRoot = path.resolve(jobsRoot, job.id);
    if (path.dirname(jobRoot) !== jobsRoot) {
      fail(`replay job ID escapes jobs directory: ${job.id}`);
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
    rows
      .map((row) => `${row.id}\t${row.normalizedStderr.sha256}`)
      .join("\n") + "\n",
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
    command_index: {
      bytes: commandIndexBytes.length,
      sha256: sha256(commandIndexBytes),
    },
    per_row_index: {
      bytes: perRowIndexBytes.length,
      sha256: sha256(perRowIndexBytes),
    },
    rows: rows.length,
    run: runNumber,
    stderr_index: {
      bytes: stderrIndexBytes.length,
      sha256: sha256(stderrIndexBytes),
    },
  };
  writeCanonicalJson(path.join(runRoot, "run.json"), summary);
  return { rows, root: runRoot, summary };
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
    // A valid job emits only one AIRR header, one row, and a short stderr trace.
    // Keep a generous fixed cap so a runaway process fails before exhausting memory.
    maxBuffer: ORACLE_OUTPUT_MAX_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  const stdout = Buffer.from(result.stdout ?? []);
  const stderr = Buffer.from(result.stderr ?? []);
  writeControlledFile(path.join(jobRoot, "airr.raw.tsv"), stdout);
  writeControlledFile(path.join(jobRoot, "stderr.raw.log"), stderr);
  if (result.error) {
    fail(`oracle process failed for ${job.id}; child diagnostics retained in controlled storage`);
  }
  if (result.signal) {
    fail(
      `oracle process terminated by signal ${result.signal} for ${job.id}; stdout SHA-256 ${sha256(stdout)}; stderr SHA-256 ${sha256(stderr)}; child diagnostics retained in controlled storage`,
    );
  }
  if (result.status !== 0) {
    fail(
      `oracle process exited ${result.status} for ${job.id}; stdout SHA-256 ${sha256(stdout)}; stderr SHA-256 ${sha256(stderr)}; child diagnostics retained in controlled storage`,
    );
  }
  const comparator = parseAirr(stdout, job, contract.comparator);
  const normalizedStderr = normalizeStderr(
    stderr,
    contract.stderr_policy,
    job.referenceId,
  );
  const comparatorBytes = Buffer.from(canonicalJson(comparator));
  writeControlledFile(path.join(jobRoot, "comparator.json"), comparatorBytes);
  writeControlledFile(
    path.join(jobRoot, "stderr.normalized.txt"),
    normalizedStderr.bytes,
  );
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
    comparatorMeasurement: {
      bytes: comparatorBytes.length,
      sha256: sha256(comparatorBytes),
    },
    id: job.id,
    normalizedStderr: normalizedStderr.measurement,
    rawAirr: { bytes: stdout.length, sha256: sha256(stdout) },
    rawStderr: { bytes: stderr.length, sha256: sha256(stderr) },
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
  if (lines[0] !== AIRR_COLUMNS.join("\t")) {
    fail(`AIRR header mismatch for ${job.id}`);
  }
  const fields = lines[1].split("\t");
  if (fields.length !== AIRR_COLUMNS.length) {
    fail(
      `AIRR result row has ${fields.length} columns for ${job.id}; expected ${AIRR_COLUMNS.length}`,
    );
  }
  if (fields[0] !== job.id) {
    fail(`AIRR sequence_id mismatch for ${job.id}: got ${fields[0]}`);
  }
  if (fields[1] !== job.sequence) fail(`AIRR sequence mismatch for ${job.id}`);
  const source = Object.fromEntries(
    AIRR_COLUMNS.map((column, index) => [column, fields[index]]),
  );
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
  return {
    fields: mapped,
    id: job.id,
    schema: comparatorContract.schema,
  };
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
    measurement: {
      bytes: normalizedBytes.length,
      sha256: sha256(normalizedBytes),
    },
    warnings,
  };
}

function compareRuns(first, second) {
  if (first.rows.length !== second.rows.length) {
    fail("controlled oracle replay is nondeterministic: row count differs");
  }
  const differences = [];
  for (let index = 0; index < first.rows.length; index += 1) {
    const left = first.rows[index];
    const right = second.rows[index];
    for (const field of [
      "id",
      "referenceId",
    ]) {
      if (left[field] !== right[field]) differences.push(`${left.id}:${field}`);
    }
    for (const field of ["rawAirr", "comparatorMeasurement", "normalizedStderr"]) {
      if (
        left[field].bytes !== right[field].bytes ||
        left[field].sha256 !== right[field].sha256
      ) {
        differences.push(`${left.id}:${field}`);
      }
    }
  }
  for (const field of ["aggregate", "command_index", "per_row_index", "stderr_index"]) {
    if (
      first.summary[field].bytes !== second.summary[field].bytes ||
      first.summary[field].sha256 !== second.summary[field].sha256
    ) {
      differences.push(`run:${field}`);
    }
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
      `controlled oracle replay is nondeterministic: ${differences.slice(0, 12).join(", ")}`,
    );
  }
}

function compareBuffers(left, right, message) {
  if (!left.equals(right)) fail(message);
}

function buildEvidence(args, contract, corpus, replay, contractMeasurement) {
  const runs = replay.runs;
  const fixture = contract.fixture === true;
  const warningCounts = {};
  for (const row of runs[0].rows) {
    for (const warning of row.warnings) {
      const key = `${row.referenceId}\t${warning}`;
      warningCounts[key] = (warningCounts[key] ?? 0) + 1;
    }
  }
  const rows = runs[0].rows.map((row) => ({
    airr_sha256: row.rawAirr.sha256,
    command_sha256: row.command.sha256,
    comparator_sha256: row.comparatorMeasurement.sha256,
    id: row.id,
    normalized_stderr_sha256: row.normalizedStderr.sha256,
    reference: row.referenceId,
  }));
  return {
    comparator: contract.comparator,
    corpus: {
      files: contract.corpus.files,
      id: contract.corpus.id,
      identity: contract.corpus.identity,
      manifest: contract.corpus.manifest,
      records: contract.corpus.records,
      strata: contract.corpus.strata,
    },
    determinism: {
      aggregate_sha256: runs[0].summary.aggregate.sha256,
      byte_identical: true,
      canonical_evidence_identity: replay.identity,
      command_index_sha256: runs[0].summary.command_index.sha256,
      per_row_index_sha256: runs[0].summary.per_row_index.sha256,
      stderr_index_sha256: runs[0].summary.stderr_index.sha256,
    },
    invocation: contract.invocation,
    execution_limits: {
      output_max_bytes_per_stream: ORACLE_OUTPUT_MAX_BYTES,
    },
    limitations: contract.limitations,
    oracle: contract.oracle,
    oracle_contract: contractMeasurement,
    replay: contract.replay,
    references: contract.references,
    rows,
    schema: fixture
      ? "cdr3po.trust4-oracle-fixture-evidence/1"
      : "cdr3po.trust4-oracle-evidence/1",
    status: fixture ? "SYNTHETIC_FIXTURE_EVIDENCE" : "DETERMINISTIC_ORACLE_EVIDENCE",
    ...(fixture ? { fixture: true } : {}),
    stderr_policy: {
      allowlists: contract.stderr_policy.allowlists,
      normalization: contract.stderr_policy.normalization,
      observed_warning_counts: warningCounts,
      required_order: contract.stderr_policy.required_order,
    },
    totals: {
      rows: rows.length,
      runs: runs.length,
      unknown_warnings: 0,
    },
  };
}

function humanSummary(evidence) {
  const fixtureNotice = evidence.fixture
    ? "\n> **Synthetic fixture evidence only.** Production runtime, host, and source attestations are intentionally bypassed for generated test analogues. This output cannot be used as TRUST4 oracle evidence.\n"
    : "";
  const warnings = Object.entries(evidence.stderr_policy.observed_warning_counts);
  const dependencies = evidence.oracle.environment.dependencies
    .map(
      (dependency) =>
        `| \`${dependency.name}\` | ${dependency.bytes} | \`${dependency.sha256}\` | ${dependency.origin} |`,
    )
    .join("\n");
  const buildInputs = evidence.oracle.source.build.inputs
    .map((input) => `| \`${input.path}\` | \`${input.sha256}\` |`)
    .join("\n");
  const corpusFiles = Object.entries(evidence.corpus.files)
    .map(
      ([file, identity]) =>
        `| \`${file}\` | ${identity.bytes} | \`${identity.sha256}\` |`,
    )
    .join("\n");
  const warningSummary = warnings.length
    ? warnings
        .map(([line, count]) => {
          const separator = line.indexOf("\t");
          return `- ${count} × \`${line.slice(0, separator)}\`: \`${line.slice(separator + 1)}\``;
        })
        .join("\n")
    : "- none";
  return `# TRUST4 v1.1.10 deterministic oracle evidence

Status: **${evidence.status}**
${fixtureNotice}

## Oracle source, build, and runtime

- TRUST4: ${evidence.oracle.version}, commit \`${evidence.oracle.commit}\`, tag \`${evidence.oracle.source.tag}\`
- Controlled source archive: ${evidence.oracle.source.archive.bytes} bytes, SHA-256 \`${evidence.oracle.source.archive.sha256}\`, root \`${evidence.oracle.source.archive.root}\`
- Package recipe source archive SHA-256: \`${evidence.oracle.source.package_recipe_archive_sha256}\`
- Bioconda package: \`trust4-${evidence.oracle.environment.package.version}-${evidence.oracle.environment.package.build}\`, ${evidence.oracle.environment.package.bytes} bytes, SHA-256 \`${evidence.oracle.environment.package.sha256}\`
- Package receipt SHA-256: \`${evidence.oracle.environment.package.receipt.sha256}\`
- Executable: ${evidence.oracle.executable.bytes} bytes, SHA-256 \`${evidence.oracle.executable.sha256}\`
- Compiler: ${evidence.oracle.source.build.compiler}
- Build flags: ${evidence.oracle.source.build.flags.map((flag) => `\`${flag}\``).join(", ")}
- Build recipe SHA-256: \`${evidence.oracle.source.build.recipe.sha256}\`; rendered metadata SHA-256: \`${evidence.oracle.source.build.metadata.sha256}\`; hash input SHA-256: \`${evidence.oracle.source.build.hash_input.sha256}\`
- Pixi manifest SHA-256: \`${evidence.oracle.environment.manifest.sha256}\`; Pixi lock SHA-256: \`${evidence.oracle.environment.lock.sha256}\`
- Replay tooling: \`${evidence.replay.runtime.version}\`, executable SHA-256 \`${evidence.replay.runtime.executable.sha256}\`, replay source SHA-256 \`${evidence.replay.source.sha256}\`
- Host: ${evidence.oracle.environment.host.platform}/${evidence.oracle.environment.host.architecture}, kernel \`${evidence.oracle.environment.host.kernel_release}\`, ${evidence.oracle.environment.host.libc}, OS-release SHA-256 \`${evidence.oracle.environment.host.os_release_sha256}\`

### Build inputs

| Input | SHA-256 |
|---|---|
${buildInputs}

### Loaded runtime dependencies

| Dependency | Bytes | SHA-256 | Origin |
|---|---:|---|---|
${dependencies}

## Reference and corpus identities

- \`human-bcr@1\`: ${evidence.references["human-bcr@1"].bytes} bytes, ${evidence.references["human-bcr@1"].records} records, SHA-256 \`${evidence.references["human-bcr@1"].sha256}\`
- \`mouse-bcr@1\`: ${evidence.references["mouse-bcr@1"].bytes} bytes, ${evidence.references["mouse-bcr@1"].records} records, SHA-256 \`${evidence.references["mouse-bcr@1"].sha256}\`
- Corpus: \`${evidence.corpus.id}\`, ${evidence.corpus.records} rows across ${Object.keys(evidence.corpus.strata).length} strata
- Corpus manifest: ${evidence.corpus.manifest.bytes} bytes, SHA-256 \`${evidence.corpus.manifest.sha256}\`
- Frozen corpus identity: ${evidence.corpus.identity.bytes} bytes, SHA-256 \`${evidence.corpus.identity.sha256}\`

### Corpus FASTA files

| File | Bytes | SHA-256 |
|---|---:|---|
${corpusFiles}

## Invocation and comparator

- Command template: \`annotator ${evidence.invocation.arguments.join(" ")}\`
- Environment: \`LC_ALL=${evidence.invocation.environment.LC_ALL}\`, \`TZ=${evidence.invocation.environment.TZ}\`
- Isolation: ${evidence.invocation.isolation}; one thread
- Child output limit: ${evidence.execution_limits.output_max_bytes_per_stream} bytes per piped stdout/stderr stream
- Comparator: ${evidence.comparator.fields.length} frozen AIRR fields in this order: ${evidence.comparator.fields.map((field) => `\`${field}\``).join(", ")}
- Empty source values map to typed \`null\`; \`v_identity\` and \`j_identity\` use exact canonical decimal strings without tolerance
- Stderr changes only CR/CRLF line endings and one pinned leading TRUST4 timestamp per nonempty line; content and order are retained

## Deterministic result

- Complete runs: ${evidence.totals.runs}; rows per run: ${evidence.totals.rows}; unknown warnings: ${evidence.totals.unknown_warnings}
- Per-row raw AIRR, canonical comparator, and normalized stderr: byte-identical across both runs
- Per-job canonical command records: byte-identical across both runs; command-index SHA-256: \`${evidence.determinism.command_index_sha256}\`
- Canonical evidence identity: ${evidence.determinism.canonical_evidence_identity.bytes} bytes, SHA-256 \`${evidence.determinism.canonical_evidence_identity.sha256}\`
- Aggregate comparator SHA-256: \`${evidence.determinism.aggregate_sha256}\`
- Per-row AIRR/comparator/stderr index SHA-256: \`${evidence.determinism.per_row_index_sha256}\`
- Normalized-stderr index SHA-256: \`${evidence.determinism.stderr_index_sha256}\`

### Allowlisted warning observations

${warningSummary}

## Limitations

This artifact is deterministic upstream oracle evidence only. It does **not** establish cdr3po TRUST4 Oracle Parity, Cross-target Conformance, Distribution Qualification, clinical validity, or publication/redistribution authorization. Exact references, selected corpus rows, and full oracle outputs remain controlled-only.
`;
}

function publish(args, stagingRoot) {
  const outputPath = path.resolve(args.evidenceRoot);
  const parentPath = path.dirname(outputPath);
  const outputName = path.basename(outputPath);
  const stagingName = path.basename(path.resolve(stagingRoot));
  if (path.dirname(path.resolve(stagingRoot)) !== parentPath) {
    fail(`staging root must be a sibling of evidence root: ${args.evidenceRoot}`);
  }
  const parentFd = openDirectoryPath(parentPath);
  try {
    const anchoredOutput = path.join(descriptorPath(parentFd), outputName);
    const existing = fs.lstatSync(anchoredOutput, { bigint: true, throwIfNoEntry: false });
    let removedEmptyMode;
    if (existing !== undefined) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        fail(`evidence root is not an empty directory: ${args.evidenceRoot}`);
      }
      const targetFd = fs.openSync(
        anchoredOutput,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
      );
      let targetStat;
      try {
        if (fs.readdirSync(descriptorPath(targetFd)).length > 0) {
          fail(`evidence root must be empty: ${args.evidenceRoot}`);
        }
        targetStat = fs.fstatSync(targetFd, { bigint: true });
      } finally {
        fs.closeSync(targetFd);
      }
      const current = fs.lstatSync(anchoredOutput, { bigint: true, throwIfNoEntry: false });
      if (!current || !sameFile(targetStat, current)) {
        fail(`evidence root identity changed during publication: ${args.evidenceRoot}`);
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
  const contract = JSON.parse(decodeUtf8(contractBytes, "oracle contract"));
  validateContract(contract);
  const approvedEvidenceRoot = verifyControlledEvidenceRoot(
    args.evidenceRoot,
    contract.storage,
  );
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
  const parent = path.dirname(args.evidenceRoot);
  prepareControlledEvidenceParent(args.evidenceRoot, approvedEvidenceRoot);
  const stagingRoot = fs.mkdtempSync(
    path.join(parent, `.${path.basename(args.evidenceRoot)}.staging-`),
  );
  try {
    const replay = runControlledReplay(args, contract, corpus, stagingRoot);
    const evidence = buildEvidence(args, contract, corpus, replay, {
      bytes: contractBytes.length,
      sha256: sha256(contractBytes),
    });
    writeCanonicalJson(path.join(stagingRoot, "oracle-manifest.json"), evidence);
    writeControlledFile(path.join(stagingRoot, "SUMMARY.md"), humanSummary(evidence));
    publish(args, stagingRoot);
    process.stdout.write(
      `verified ${evidence.totals.rows} TRUST4 oracle rows in two clean runs at ${args.evidenceRoot}\n`,
    );
  } catch (error) {
    fs.rmSync(stagingRoot, { force: true, recursive: true });
    throw error;
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`TRUST4 oracle replay failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
