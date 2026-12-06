#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  descriptorPath,
  openDirectoryPath,
  renameExclusive,
  sameFile,
} from "../controlled-files.mjs";

const AMBIGUITY_CODES = [..."RYSWKMBDHVN"];
const RUN_CLASSES = ["raw-code", "explicit-n", "unchanged-source"];
const RESULT_ORIENTATION_CLASSES = ["forward-result"];
const PLACEMENT_OFFSETS = [
  ["unaligned-flank", 0],
  ["v-overlap", 0],
  ["kmer-interior", 3],
  ["kmer-boundary", 7],
  ["cdr1", 3],
  ["cdr2", 3],
  ["junction", 3],
  ["j-overlap", 3],
];
const REQUIRED_PLACEMENTS = PLACEMENT_OFFSETS.map(([name]) => name);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const allowed = new Set(["--source-manifest", "--oracle-aggregate", "--output-root"]);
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
    sourceManifest: path.resolve(values.get("--source-manifest")),
    oracleAggregate: path.resolve(values.get("--oracle-aggregate")),
    outputRoot: path.resolve(values.get("--output-root")),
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

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function measurement(file) {
  const bytes = fs.readFileSync(file);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function writeControlledFile(file, bytes) {
  fs.writeFileSync(file, bytes, { mode: 0o600 });
}

function writeCanonicalJson(file, value) {
  writeControlledFile(file, canonicalJson(value));
}

function isOutsidePath(relation) {
  return relation === ".." || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation);
}

function isStrictlyWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative !== "" && !isOutsidePath(relative);
}

function nearestExistingAncestor(candidate) {
  let current = candidate;
  while (!fs.lstatSync(current, { throwIfNoEntry: false })) {
    const parent = path.dirname(current);
    if (parent === current) fail(`cannot resolve output-root ancestor: ${candidate}`);
    current = parent;
  }
  return current;
}

function rejectSymlinkComponents(candidate, label) {
  const absolute = path.resolve(candidate);
  let current = path.parse(absolute).root;
  for (const component of path.relative(current, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      fail(`${label} contains a symbolic-link component: ${current}`);
    }
  }
}

function verifyPaths(args) {
  const approvedRoot = "/data/tmp/opencode";
  if (!isStrictlyWithin(args.outputRoot, approvedRoot)) {
    fail(`ambiguity corpus output must remain under ${approvedRoot}: ${args.outputRoot}`);
  }
  const approvedReal = fs.realpathSync.native(approvedRoot);
  for (const [label, file] of [
    ["source manifest", args.sourceManifest],
    ["oracle aggregate", args.oracleAggregate],
  ]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail(`${label} is missing: ${file}`);
    rejectSymlinkComponents(file, label);
  }
  rejectSymlinkComponents(args.outputRoot, "ambiguity corpus output");
  const ancestorReal = fs.realpathSync.native(nearestExistingAncestor(args.outputRoot));
  if (ancestorReal !== approvedReal && !isStrictlyWithin(ancestorReal, approvedReal)) {
    fail(`ambiguity corpus output escapes ${approvedRoot}: ${args.outputRoot}`);
  }
  const outputStat = fs.lstatSync(args.outputRoot, { throwIfNoEntry: false });
  if (outputStat) {
    if (outputStat.isSymbolicLink()) {
      fail(`ambiguity corpus output must not be a symbolic link: ${args.outputRoot}`);
    }
    if (!outputStat.isDirectory()) {
      fail(`ambiguity corpus output is not a directory: ${args.outputRoot}`);
    }
    if (fs.readdirSync(args.outputRoot).length > 0) {
      fail(`ambiguity corpus output must be empty: ${args.outputRoot}`);
    }
  }
  fs.mkdirSync(path.dirname(args.outputRoot), { recursive: true, mode: 0o700 });
}

function readJson(file, label) {
  let text;
  try {
    text = UTF8_DECODER.decode(fs.readFileSync(file));
  } catch {
    fail(`${label} contains invalid UTF-8`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`${label} could not be read: ${error.message}`);
  }
}

function readAggregate(file) {
  let text;
  try {
    text = UTF8_DECODER.decode(fs.readFileSync(file));
  } catch {
    fail("source oracle aggregate contains invalid UTF-8");
  }
  if (!text.endsWith("\n")) fail("source oracle aggregate is not LF-terminated");
  const rows = new Map();
  for (const [index, line] of text.slice(0, -1).split("\n").entries()) {
    let row;
    try {
      row = JSON.parse(line);
    } catch (error) {
      fail(`source oracle aggregate row ${index + 1} is malformed: ${error.message}`);
    }
    if (
      typeof row.id !== "string" ||
      typeof row.fields?.sequence !== "string" ||
      rows.has(row.id)
    ) {
      fail(`source oracle aggregate row ${index + 1} has invalid identity`);
    }
    rows.set(row.id, row);
  }
  return rows;
}

function exactOccurrence(sequence, value, label, rowId) {
  if (typeof value !== "string" || value.length === 0) {
    fail(`source oracle lacks ${label} for ${rowId}`);
  }
  const first = sequence.indexOf(value);
  if (first < 0 || sequence.indexOf(value, first + 1) >= 0) {
    fail(`source oracle ${label} is not uniquely located for ${rowId}`);
  }
  return first;
}

function parseCigarReadInterval(cigar, sequenceLength, label, rowId) {
  if (typeof cigar !== "string" || cigar.length === 0) {
    fail(`source oracle lacks ${label} for ${rowId}`);
  }
  const operations = [...cigar.matchAll(/(\d+)([MIDNSHP=X])/g)];
  if (operations.length === 0 || operations.map((match) => match[0]).join("") !== cigar) {
    fail(`source oracle ${label} is malformed for ${rowId}`);
  }
  let queryPosition = 0;
  let alignedStart = null;
  let alignedEnd = null;
  for (const match of operations) {
    const length = Number(match[1]);
    const operation = match[2];
    if (!Number.isSafeInteger(length) || length < 0) {
      fail(`source oracle ${label} length is malformed for ${rowId}`);
    }
    if (["M", "I", "=", "X"].includes(operation)) {
      if (alignedStart === null) alignedStart = queryPosition;
      alignedEnd = queryPosition + length;
      queryPosition += length;
    } else if (["S"].includes(operation)) {
      queryPosition += length;
    }
  }
  if (alignedStart === null || alignedEnd === null || queryPosition > sequenceLength) {
    fail(`source oracle ${label} cannot be projected onto ${rowId}`);
  }
  return { endExclusive: alignedEnd, start: alignedStart };
}

function sourceContext(sourceManifest, aggregate) {
  if (
    sourceManifest.schema !== "cdr3po.qualification-corpus/1" ||
    !Array.isArray(sourceManifest.rows)
  ) {
    fail("source qualification corpus manifest contract drift");
  }
  const contexts = new Map();
  for (const row of sourceManifest.rows) {
    if (
      typeof row.id !== "string" ||
      typeof row.sequence !== "string" ||
      !/^[ACGT]+$/.test(row.sequence) ||
      sha256(row.sequence) !== row.sequence_digest
    ) {
      fail("source qualification corpus row contract drift");
    }
    const oracle = aggregate.get(row.id);
    if (!oracle || oracle.fields.sequence !== row.sequence || oracle.fields.rev_comp !== "F") {
      fail(`source qualification oracle binding drift for ${row.id}`);
    }
    let cdr1Start = null;
    let cdr2Start = null;
    let junctionStart = null;
    try {
      cdr1Start = exactOccurrence(row.sequence, oracle.fields.cdr1, "cdr1", row.id);
      cdr2Start = exactOccurrence(row.sequence, oracle.fields.cdr2, "cdr2", row.id);
      junctionStart = exactOccurrence(row.sequence, oracle.fields.junction, "junction", row.id);
    } catch {
      continue;
    }
    let vInterval;
    try {
      vInterval = parseCigarReadInterval(
        oracle.fields.v_cigar,
        row.sequence.length,
        "v_cigar",
        row.id,
      );
    } catch {
      continue;
    }
    let jInterval = null;
    if (oracle.fields.j_cigar) {
      try {
        jInterval = parseCigarReadInterval(
          oracle.fields.j_cigar,
          row.sequence.length,
          "j_cigar",
          row.id,
        );
      } catch {
        jInterval = null;
      }
    }
    const unaligned = vInterval.start > 0 ? vInterval.start - 1 : null;
    const positions = {
      cdr1: oracle.fields.cdr1.length > 3 ? cdr1Start + 3 : null,
      cdr2: oracle.fields.cdr2.length > 3 ? cdr2Start + 3 : null,
      junction: oracle.fields.junction.length > 3 ? junctionStart + 3 : null,
      "j-overlap": jInterval && jInterval.start + 3 < jInterval.endExclusive ? jInterval.start + 3 : null,
      "kmer-boundary": vInterval.start + 7 < vInterval.endExclusive ? vInterval.start + 7 : null,
      "kmer-interior": vInterval.start + 3 < vInterval.endExclusive ? vInterval.start + 3 : null,
      "unaligned-flank": unaligned,
      "v-overlap": vInterval.start < vInterval.endExclusive ? vInterval.start : null,
    };
    if (
      positions.cdr1 === null ||
      positions.cdr2 === null ||
      positions.junction === null ||
      positions["kmer-boundary"] === null ||
      positions["kmer-interior"] === null ||
      positions["v-overlap"] === null ||
      Object.entries(positions).some(([, value]) => value !== null && value >= row.sequence.length)
    ) {
      continue;
    }
    contexts.set(row.id, { oracle, positions, row });
  }
  return contexts;
}

function selectSources(contexts) {
  const preferred = ["natural-v1-human-igh-001", "natural-v1-human-igh-002"];
  const selected = preferred.map((id) => contexts.get(id));
  if (selected.some((context) => !context)) {
    fail("canonical ambiguity source rows are missing from the qualification corpus");
  }
  for (const placement of REQUIRED_PLACEMENTS.filter((value) => value !== "j-overlap")) {
    if (!Number.isSafeInteger(selected[0].positions[placement])) {
      fail(`canonical ambiguity source lacks placement class ${placement}`);
    }
  }
  for (const placement of REQUIRED_PLACEMENTS) {
    if (!Number.isSafeInteger(selected[1].positions[placement])) {
      fail(`canonical J-overlap ambiguity source lacks placement class ${placement}`);
    }
  }
  if (selected[0].positions.cdr2 !== 250) {
    fail("canonical natural-v1-human-igh-001 CDR2 probe no longer binds zero-based index 250");
  }
  return selected;
}

function mutate(sequence, index, symbol) {
  return `${sequence.slice(0, index)}${symbol}${sequence.slice(index + 1)}`;
}

function buildRows(selected) {
  const rows = [];
  const appendGroup = ({
    code,
    groupId,
    mutationIndex,
    placementClass,
    resultOrientationClass,
    source,
  }) => {
    const sourceSequence = source.row.sequence;
    const sourceBase = sourceSequence[mutationIndex];
    if (!/^[ACGT]$/.test(sourceBase)) fail("selected source base is outside ACGT");
    const raw = mutate(sourceSequence, mutationIndex, code);
    const explicitN = mutate(sourceSequence, mutationIndex, "N");
    const shared = {
      code,
      explicit_n_sha256: sha256(explicitN),
      group_id: groupId,
      mutation_index_zero_based: mutationIndex,
      placement_class: placementClass,
      raw_input_sha256: sha256(raw),
      result_orientation_class: resultOrientationClass,
      source_base: sourceBase,
      source_row_id: source.row.id,
      source_sequence_sha256: sha256(source.row.sequence),
      unchanged_source_sha256: sha256(sourceSequence),
    };
    for (const runClass of RUN_CLASSES) {
      const sequence = {
        "raw-code": raw,
        "explicit-n": explicitN,
        "unchanged-source": sourceSequence,
      }[runClass];
      rows.push({
        case: { ...shared, run_class: runClass },
        id: `${groupId}-${runClass}`,
        locus: source.row.locus,
        organism: source.row.organism,
        sequence,
        sequence_digest: sha256(sequence),
      });
    }
  };
  for (const placementClass of REQUIRED_PLACEMENTS) {
    const source = placementClass === "j-overlap" ? selected[1] : selected[0];
    const mutationIndex = source.positions[placementClass];
    for (const code of AMBIGUITY_CODES) {
      const groupId = placementClass === "cdr2"
        ? `ambiguity-v1-existing-probe-${code.toLowerCase()}`
        : ["ambiguity-v1", "forward-result", placementClass, code.toLowerCase()].join("-");
      appendGroup({
        code,
        groupId,
        mutationIndex,
        placementClass,
        resultOrientationClass: "forward-result",
        source,
      });
    }
  }
  return rows;
}

function writeCorpus(stagingRoot, rows, args) {
  const fastaContents = {};
  for (const row of rows) {
    const filename = `${row.organism}-${row.locus.toLowerCase()}.fa`;
    fastaContents[filename] = `${fastaContents[filename] ?? ""}>${row.id}\n${row.sequence}\n`;
  }
  for (const [filename, contents] of Object.entries(fastaContents)) {
    writeControlledFile(path.join(stagingRoot, filename), contents);
  }
  const coverage = {
    codes: AMBIGUITY_CODES,
    groups: rows.length / RUN_CLASSES.length,
    organism_locus_strata: ["human-IGH"],
    placement_classes: REQUIRED_PLACEMENTS,
    result_orientation_classes: RESULT_ORIENTATION_CLASSES,
    run_classes: RUN_CLASSES,
  };
  const manifestPath = path.join(stagingRoot, "manifest.json");
  writeCanonicalJson(manifestPath, {
    corpus_id: "ambiguity-conformance-v1",
    coverage,
    files: Object.fromEntries(
      Object.keys(fastaContents).map((filename) => [
        filename,
        measurement(path.join(stagingRoot, filename)),
      ]),
    ),
    rows,
    schema: "cdr3po.ambiguity-conformance-corpus/1",
    summary: { records: rows.length },
  });
  const identityPath = path.join(stagingRoot, "identity.json");
  writeCanonicalJson(identityPath, {
    corpus_id: "ambiguity-conformance-v1",
    coverage,
    files: {
      ...Object.fromEntries(
        Object.keys(fastaContents).map((filename) => [
          filename,
          measurement(path.join(stagingRoot, filename)),
        ]),
      ),
      "manifest.json": measurement(manifestPath),
    },
    generator: {
      oracle_aggregate: measurement(args.oracleAggregate),
      source_manifest: measurement(args.sourceManifest),
    },
    records: rows.length,
    schema: "cdr3po.ambiguity-conformance-identity/1",
  });
  return { coverage, identityPath, manifestPath };
}

function publish(outputRoot, stagingRoot) {
  const outputPath = path.resolve(outputRoot);
  const parentPath = path.dirname(outputPath);
  const outputName = path.basename(outputPath);
  const stagingName = path.basename(path.resolve(stagingRoot));
  if (path.dirname(path.resolve(stagingRoot)) !== parentPath) {
    fail(`staging root must be a sibling of ambiguity corpus output: ${outputRoot}`);
  }
  const parentFd = openDirectoryPath(parentPath, { create: true });
  try {
    const anchoredOutput = path.join(descriptorPath(parentFd), outputName);
    const existing = fs.lstatSync(anchoredOutput, { bigint: true, throwIfNoEntry: false });
    let removedEmptyMode;
    if (existing !== undefined) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        fail(`ambiguity corpus output is not an empty directory: ${outputRoot}`);
      }
      const targetFd = fs.openSync(
        anchoredOutput,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
      );
      let targetStat;
      try {
        if (fs.readdirSync(descriptorPath(targetFd)).length > 0) {
          fail(`ambiguity corpus output must be empty: ${outputRoot}`);
        }
        targetStat = fs.fstatSync(targetFd, { bigint: true });
      } finally {
        fs.closeSync(targetFd);
      }
      const current = fs.lstatSync(anchoredOutput, { bigint: true, throwIfNoEntry: false });
      if (!current || !sameFile(targetStat, current)) {
        fail(`ambiguity corpus output identity changed during publication: ${outputRoot}`);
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
  verifyPaths(args);
  const sourceManifest = readJson(args.sourceManifest, "source qualification corpus manifest");
  const aggregate = readAggregate(args.oracleAggregate);
  const contexts = sourceContext(sourceManifest, aggregate);
  const selected = selectSources(contexts);
  const rows = buildRows(selected);
  const stagingRoot = fs.mkdtempSync(
    path.join(path.dirname(args.outputRoot), `.${path.basename(args.outputRoot)}.staging-`),
  );
  try {
    const output = writeCorpus(stagingRoot, rows, args);
    publish(args.outputRoot, stagingRoot);
    process.stdout.write(
      `generated ${rows.length} controlled ambiguity rows across ${output.coverage.groups} groups at ${args.outputRoot}\n`,
    );
  } catch (error) {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
    throw error;
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`ambiguity corpus generation failed: ${error.message}\n`);
  process.exitCode = 1;
}
