#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import {
  descriptorPath,
  openDirectoryPath,
  openRegularFilePath,
  readBoundedFileDescriptor,
  renameExclusive,
  sameFile,
} from "../controlled-files.mjs";

const SCHEMA = "cdr3po.qualification-corpus/1";
const SIDES = ["heavy", "light"];
const LOCUS_NAME = { H: "IGH", K: "IGK", L: "IGL" };
const LOCUS_SLUG = { H: "igh", K: "igk", L: "igl" };
const REQUIRED_IDENTITY_FILES = [
  "human-igh.fa",
  "human-igk.fa",
  "human-igl.fa",
  "manifest.json",
  "mouse-igh.fa",
  "mouse-igk.fa",
  "mouse-igl.fa",
];
const ALLOWED_OPTIONS = new Set([
  "--identity",
  "--input-root",
  "--output",
  "--source-manifest",
]);
const MAX_SOURCE_CSV_BYTES = 256 * 1024 * 1024;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

function fail(message) {
  throw new Error(message);
}

function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    fail(`${label} contains invalid UTF-8`);
  }
}

function parseArgs(argv) {
  const values = new Map();
  let reviewNewIdentity = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--review-new-identity") {
      if (reviewNewIdentity) fail("duplicate argument: --review-new-identity");
      reviewNewIdentity = true;
      continue;
    }
    if (!argument.startsWith("--")) fail(`unexpected argument: ${argument}`);
    if (!ALLOWED_OPTIONS.has(argument)) fail(`unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail(`missing value for ${argument}`);
    if (values.has(argument)) fail(`duplicate argument: ${argument}`);
    values.set(argument, value);
    index += 1;
  }
  for (const required of ["--input-root", "--output", "--source-manifest"]) {
    if (!values.has(required)) fail(`missing required argument: ${required}`);
  }
  return {
    identity: values.has("--identity")
      ? path.resolve(values.get("--identity"))
      : null,
    inputRoot: path.resolve(values.get("--input-root")),
    output: path.resolve(values.get("--output")),
    reviewNewIdentity,
    sourceManifest: path.resolve(values.get("--source-manifest")),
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

function parseCsvRecord(record) {
  const fields = [];
  let field = "";
  let atFieldStart = true;
  let quoted = false;
  let expectCommaOrEnd = false;
  for (let index = 0; index < record.length; index += 1) {
    const character = record[index];
    if (quoted) {
      if (character === '"') {
        if (record[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          expectCommaOrEnd = true;
        }
      } else {
        field += character;
      }
    } else if (expectCommaOrEnd) {
      if (character === ",") {
        fields.push(field);
        field = "";
        atFieldStart = true;
        expectCommaOrEnd = false;
      } else {
        fail("unexpected character after closing CSV quote");
      }
    } else if (atFieldStart && character === '"') {
      quoted = true;
      atFieldStart = false;
    } else if (character === '"') {
      fail("unexpected quote inside unquoted CSV field");
    } else if (character === ",") {
      fields.push(field);
      field = "";
      atFieldStart = true;
    } else {
      field += character;
      atFieldStart = false;
    }
  }
  if (quoted) fail("unterminated quoted CSV field");
  fields.push(field);
  return fields;
}

function splitCsvRecords(text) {
  const records = [];
  let record = "";
  let atFieldStart = true;
  let quoted = false;
  let expectSeparatorOrEnd = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      record += character;
      if (character === '"') {
        if (text[index + 1] === '"') {
          record += text[index + 1];
          index += 1;
        } else {
          quoted = false;
          expectSeparatorOrEnd = true;
        }
      }
    } else if (expectSeparatorOrEnd) {
      if (character === ",") {
        record += character;
        atFieldStart = true;
        expectSeparatorOrEnd = false;
      } else if (character === "\n" || character === "\r") {
        if (character === "\r" && text[index + 1] === "\n") index += 1;
        records.push(record);
        record = "";
        atFieldStart = true;
        expectSeparatorOrEnd = false;
      } else {
        fail("unexpected character after closing CSV quote");
      }
    } else if (atFieldStart && character === '"') {
      record += character;
      quoted = true;
      atFieldStart = false;
    } else if (character === '"') {
      fail("unexpected quote inside unquoted CSV field");
    } else if (character === ",") {
      record += character;
      atFieldStart = true;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      records.push(record);
      record = "";
      atFieldStart = true;
    } else {
      record += character;
      atFieldStart = false;
    }
  }
  if (quoted) fail("unterminated quoted CSV record");
  if (record.length > 0) records.push(record);
  while (records.at(-1) === "") records.pop();
  return records;
}

function readSource(source, inputRoot) {
  const resolvedInputRoot = path.resolve(inputRoot);
  const sourcePath = path.resolve(resolvedInputRoot, source.relative_path);
  const lexicalRelation = path.relative(resolvedInputRoot, sourcePath);
  if (
    lexicalRelation === "" ||
    lexicalRelation === ".." ||
    lexicalRelation.startsWith(`..${path.sep}`) ||
    path.isAbsolute(lexicalRelation)
  ) {
    fail(`source path escapes input root: ${source.relative_path}`);
  }
  if (path.basename(source.relative_path) !== source.filename) {
    fail(
      `source filename contract mismatch: ${source.relative_path} does not end in ${source.filename}`,
    );
  }
  const realInputRoot = fs.realpathSync.native(resolvedInputRoot);
  let bytes;
  const fd = openRegularFilePath(sourcePath);
  try {
    const openedRealPath = fs.realpathSync.native(fs.readlinkSync(descriptorPath(fd)));
    const canonicalRelation = path.relative(realInputRoot, openedRealPath);
    if (
      canonicalRelation === "" ||
      canonicalRelation === ".." ||
      canonicalRelation.startsWith(`..${path.sep}`) ||
      path.isAbsolute(canonicalRelation)
    ) {
      fail(`source path escapes input root: ${source.relative_path}`);
    }
    bytes = readBoundedFileDescriptor(fd, MAX_SOURCE_CSV_BYTES, `source ${source.filename}`);
  } finally {
    fs.closeSync(fd);
  }
  if (bytes.length !== source.bytes) {
    fail(
      `source byte length drift for ${source.filename}: expected ${source.bytes}, got ${bytes.length}`,
    );
  }
  const digest = sha256(bytes);
  if (digest !== source.sha256) {
    fail(
      `source hash drift for ${source.filename}: expected ${source.sha256}, got ${digest}`,
    );
  }

  let decompressed;
  try {
    decompressed = zlib.gunzipSync(bytes, { maxOutputLength: MAX_SOURCE_CSV_BYTES });
  } catch (error) {
    fail(`source gzip could not be decoded for ${source.filename}: ${error.message}`);
  }
  const records = splitCsvRecords(decodeUtf8(decompressed, `source CSV ${source.filename}`));
  if (records.length < 2) fail(`missing OAS metadata/header rows: ${source.filename}`);
  const metadataFields = parseCsvRecord(records[0]);
  if (metadataFields.length !== 1) {
    fail(`unexpected OAS metadata row shape for ${source.filename}`);
  }
  let metadata;
  try {
    metadata = JSON.parse(metadataFields[0]);
  } catch (error) {
    fail(`invalid OAS metadata for ${source.filename}: ${error.message}`);
  }
  const headers = parseCsvRecord(records[1]);
  if (new Set(headers).size !== headers.length) {
    fail(`duplicate OAS header name in ${source.filename}`);
  }
  const headerIndex = new Map(headers.map((header, index) => [header, index]));
  const dataRows = records.slice(2);
  if (dataRows.length !== source.expected_data_rows) {
    fail(
      `source row count drift for ${source.filename}: expected ${source.expected_data_rows}, got ${dataRows.length}`,
    );
  }
  for (const [key, expected] of Object.entries(source.metadata_assertions ?? {})) {
    if (metadata[key] !== expected) {
      fail(
        `source metadata drift for ${source.filename} field ${key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(metadata[key])}`,
      );
    }
  }
  if (
    source.donor_metadata === "required" &&
    (typeof metadata.Subject !== "string" ||
      metadata.Subject.length === 0 ||
      metadata.Subject === "no")
  ) {
    fail(`required donor metadata is missing for ${source.filename}`);
  }

  return { dataRows, headerIndex, metadata };
}

function cell(fields, headerIndex, name) {
  const index = headerIndex.get(name);
  if (index === undefined) fail(`missing required OAS column: ${name}`);
  return fields[index] ?? "";
}

function collectCandidates(sourceManifest, inputRoot) {
  const candidates = [];
  for (const source of sourceManifest.sources) {
    if (
      !sourceManifest.fixture &&
      source.source_material !== "natural-observed-bcr-oas"
    ) {
      fail(
        `qualification source ${source.filename} must declare source_material=natural-observed-bcr-oas`,
      );
    }
    if (!source.qualification_eligible) {
      fail(`qualification source is not eligible: ${source.filename}`);
    }
    const { dataRows, headerIndex, metadata } = readSource(source, inputRoot);
    for (let rowIndex = 0; rowIndex < dataRows.length; rowIndex += 1) {
      const fields = parseCsvRecord(dataRows[rowIndex]);
      if (fields.length !== headerIndex.size) {
        fail(
          `source row ${rowIndex + 1} in ${source.filename} has ${fields.length} columns; expected ${headerIndex.size}`,
        );
      }
      for (const side of SIDES) {
        const locus = cell(fields, headerIndex, `locus_${side}`);
        if (side === "heavy" ? locus !== "H" : !["K", "L"].includes(locus)) {
          continue;
        }
        if (cell(fields, headerIndex, `productive_${side}`) !== "T") continue;
        if (cell(fields, headerIndex, `stop_codon_${side}`) !== "F") continue;
        if (cell(fields, headerIndex, `vj_in_frame_${side}`) !== "T") continue;
        if (cell(fields, headerIndex, `rev_comp_${side}`) !== "F") continue;

        const sequence = cell(fields, headerIndex, `sequence_${side}`)
          .replaceAll(/\s/g, "")
          .toUpperCase();
        if (sequence.length === 0 || !/^[ACGT]+$/.test(sequence)) continue;

        candidates.push({
          donor:
            source.donor_metadata === "required" &&
            typeof metadata.Subject === "string" &&
            metadata.Subject !== "no"
              ? metadata.Subject
              : null,
          locus,
          organism: source.study.organism,
          sequence,
          sequence_digest: sha256(sequence),
          source_material: source.source_material,
          side,
          source_file: source.filename,
          source_id: cell(fields, headerIndex, `sequence_id_${side}`),
          source_row: rowIndex + 1,
          study: source.study,
        });
        if (candidates.at(-1).source_id.length === 0) {
          fail(
            `eligible source row ${rowIndex + 1} in ${source.filename} has an empty sequence ID`,
          );
        }
      }
    }
  }
  return candidates;
}

function compareCandidates(left, right) {
  return (
    compareAscii(left.sequence_digest, right.sequence_digest) ||
    compareAscii(left.source_file, right.source_file) ||
    left.source_row - right.source_row ||
    compareAscii(left.side, right.side) ||
    compareAscii(left.source_id, right.source_id)
  );
}

function compareAscii(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function selectRows(sourceManifest, candidates) {
  const ordered = [...candidates].sort(compareCandidates);
  const unique = [];
  const seenDigests = new Set();
  for (const candidate of ordered) {
    if (seenDigests.has(candidate.sequence_digest)) continue;
    seenDigests.add(candidate.sequence_digest);
    unique.push(candidate);
  }

  const selected = [];
  for (const stratum of sourceManifest.selection.stratum_order) {
    const [organism, locusName] = stratum.split("-");
    const locus = Object.entries(LOCUS_NAME).find(([, name]) => name === locusName)?.[0];
    if (!locus) fail(`unsupported stratum locus: ${stratum}`);
    const donorCounts = new Map();
    const rows = [];
    for (const candidate of unique) {
      if (candidate.organism !== organism || candidate.locus !== locus) continue;
      if (candidate.donor) {
        const donorKey = `${organism}:${locus}:${candidate.donor}`;
        const count = donorCounts.get(donorKey) ?? 0;
        if (count >= sourceManifest.selection.donor_cap.maximum) continue;
        donorCounts.set(donorKey, count + 1);
      }
      rows.push(candidate);
      if (rows.length === sourceManifest.selection.quota_per_stratum) break;
    }
    if (rows.length !== sourceManifest.selection.quota_per_stratum) {
      fail(
        `stratum quota not met for ${stratum}: expected ${sourceManifest.selection.quota_per_stratum}, got ${rows.length}`,
      );
    }
    for (let index = 0; index < rows.length; index += 1) {
      selected.push({
        ...rows[index],
        id: `natural-v1-${organism}-${LOCUS_SLUG[locus]}-${String(index + 1).padStart(3, "0")}`,
      });
    }
  }
  return selected;
}

function implementationIdentity() {
  const scriptPath = new URL(import.meta.url);
  return {
    path: "qualification/corpus/replay.mjs",
    sha256: sha256(fs.readFileSync(scriptPath)),
  };
}

function validateSelected(sourceManifest, selected) {
  const expectedRecords =
    sourceManifest.selection.quota_per_stratum *
    sourceManifest.selection.stratum_order.length;
  if (selected.length !== expectedRecords) {
    fail(
      `selected corpus count mismatch: expected ${expectedRecords}, got ${selected.length}`,
    );
  }
  const digests = new Set();
  let cursor = 0;
  for (const stratum of sourceManifest.selection.stratum_order) {
    const [organism, locusName] = stratum.split("-");
    const locus = Object.entries(LOCUS_NAME).find(([, name]) => name === locusName)?.[0];
    let previousDigest = null;
    for (
      let index = 1;
      index <= sourceManifest.selection.quota_per_stratum;
      index += 1
    ) {
      const row = selected[cursor];
      const expectedId = `natural-v1-${organism}-${LOCUS_SLUG[locus]}-${String(index).padStart(3, "0")}`;
      if (row.id !== expectedId) {
        fail(`unstable row identity/order: expected ${expectedId}, got ${row.id}`);
      }
      if (row.organism !== organism || row.locus !== locus) {
        fail(`wrong organism or locus for ${row.id}`);
      }
      if (row.sequence_digest !== sha256(row.sequence)) {
        fail(`sequence digest mismatch for ${row.id}`);
      }
      if (digests.has(row.sequence_digest)) {
        fail(`duplicate selected sequence digest: ${row.sequence_digest}`);
      }
      if (previousDigest && compareAscii(previousDigest, row.sequence_digest) > 0) {
        fail(`unstable digest ordering in ${stratum}`);
      }
      if (row.source_material !== "natural-observed-bcr-oas" && !sourceManifest.fixture) {
        fail(`non-natural source selected for ${row.id}`);
      }
      digests.add(row.sequence_digest);
      previousDigest = row.sequence_digest;
      cursor += 1;
    }
  }
}

function publicRow(row) {
  return {
    id: row.id,
    locus: LOCUS_NAME[row.locus],
    organism: row.organism,
    sequence: row.sequence,
    sequence_digest: row.sequence_digest,
    selection_evidence: {
      natural_source: row.source_material,
      productive: "T",
      rev_comp: "F",
      stop_codon: "F",
      vj_in_frame: "T",
    },
    source: {
      file: row.source_file,
      id: row.source_id,
      row: row.source_row,
      side: row.side,
    },
    study: row.study,
  };
}

function publicSource(source) {
  return {
    bytes: source.bytes,
    expected_data_rows: source.expected_data_rows,
    filename: source.filename,
    oas_run: source.oas_run,
    qualification_eligible: source.qualification_eligible,
    relative_path: source.relative_path,
    sha256: source.sha256,
    source_material: source.source_material,
    study: source.study,
  };
}

function writeOutputs(args, sourceManifest, selected) {
  if (fs.existsSync(args.output)) {
    const entries = fs.readdirSync(args.output);
    if (entries.length > 0) {
      fail(`output directory must be empty: ${args.output}`);
    }
  } else {
    fs.mkdirSync(args.output, { recursive: true });
  }
  const files = {};
  for (const stratum of sourceManifest.selection.stratum_order) {
    const [organism, locusName] = stratum.split("-");
    const locus = Object.entries(LOCUS_NAME).find(([, name]) => name === locusName)?.[0];
    const filename = `${organism}-${LOCUS_SLUG[locus]}.fa`;
    const fasta = selected
      .filter((row) => row.organism === organism && row.locus === locus)
      .map((row) => `>${row.id}\n${row.sequence}\n`)
      .join("");
    fs.writeFileSync(path.join(args.output, filename), fasta);
    files[filename] = { bytes: Buffer.byteLength(fasta), sha256: sha256(fasta) };
  }

  const manifest = {
    attribution: sourceManifest.attribution,
    corpus_id: sourceManifest.corpus_id,
    files,
    release_review: sourceManifest.release_review,
    schema: SCHEMA,
    selection: {
      implementation: implementationIdentity(),
      rules: sourceManifest.selection,
      source_manifest_sha256: sha256(fs.readFileSync(args.sourceManifest)),
    },
    sources: sourceManifest.sources.map(publicSource),
    summary: {
      records: selected.length,
      strata: Object.fromEntries(
        sourceManifest.selection.stratum_order.map((stratum) => [
          stratum,
          sourceManifest.selection.quota_per_stratum,
        ]),
      ),
    },
    rows: selected.map(publicRow),
  };
  fs.writeFileSync(path.join(args.output, "manifest.json"), canonicalJson(manifest));
}

function publishOutputs(args, sourceManifest, selected) {
  const outputPath = path.resolve(args.output);
  const outputParent = path.dirname(outputPath);
  const outputName = path.basename(outputPath);
  const parentFd = openDirectoryPath(outputParent, { create: true });
  const anchoredParent = descriptorPath(parentFd);
  const anchoredOutput = path.join(anchoredParent, outputName);
  let emptyDestination;
  let stagingName;
  let stagingOutput;
  try {
    const existing = fs.lstatSync(anchoredOutput, { bigint: true, throwIfNoEntry: false });
    if (existing !== undefined) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        fail(`output directory is not an empty directory: ${args.output}`);
      }
      const targetFd = fs.openSync(
        anchoredOutput,
        fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW,
      );
      try {
        if (fs.readdirSync(descriptorPath(targetFd)).length > 0) {
          fail(`output directory must be empty: ${args.output}`);
        }
        emptyDestination = fs.fstatSync(targetFd, { bigint: true });
      } finally {
        fs.closeSync(targetFd);
      }
    }

    const anchoredStaging = fs.mkdtempSync(
      path.join(anchoredParent, `.${outputName}.staging-`),
    );
    stagingName = path.basename(anchoredStaging);
    stagingOutput = path.join(outputParent, stagingName);
    try {
      writeOutputs({ ...args, output: stagingOutput }, sourceManifest, selected);
      if (args.identity) {
        verifyCanonicalIdentity(
          args.identity,
          stagingOutput,
          sourceManifest.corpus_id,
        );
      }
      let removedEmptyMode;
      if (emptyDestination !== undefined) {
        const current = fs.lstatSync(anchoredOutput, { bigint: true, throwIfNoEntry: false });
        if (!current || !sameFile(emptyDestination, current)) {
          fail(`output directory identity changed during replay: ${args.output}`);
        }
        removedEmptyMode = Number(emptyDestination.mode & 0o777n);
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
    } catch (error) {
      fs.rmSync(stagingOutput, { force: true, recursive: true });
      throw error;
    }
  } finally {
    fs.closeSync(parentFd);
  }
}

function verifyCanonicalIdentity(identityPath, output, corpusId) {
  const identity = JSON.parse(decodeUtf8(fs.readFileSync(identityPath), "corpus identity"));
  if (identity.schema !== "cdr3po.qualification-corpus-identity/1") {
    fail(`unsupported corpus identity schema: ${identity.schema}`);
  }
  if (identity.corpus_id !== corpusId) {
    fail(
      `canonical corpus identity mismatch: expected ${identity.corpus_id}, replayed ${corpusId}`,
    );
  }
  for (const filename of REQUIRED_IDENTITY_FILES) {
    if (!Object.hasOwn(identity.files, filename)) {
      fail(`canonical identity is missing required file: ${filename}`);
    }
  }
  const actualFiles = fs.readdirSync(output).sort();
  const expectedFiles = Object.keys(identity.files).sort();
  if (actualFiles.join("\n") !== expectedFiles.join("\n")) {
    fail(
      `canonical output file set drift: expected ${expectedFiles.join(", ")}; got ${actualFiles.join(", ")}`,
    );
  }
  for (const [filename, expected] of Object.entries(identity.files)) {
    const file = path.join(output, filename);
    if (!fs.existsSync(file)) fail(`canonical output is missing ${filename}`);
    const bytes = fs.readFileSync(file);
    const digest = sha256(bytes);
    if (bytes.length !== expected.bytes || digest !== expected.sha256) {
      fail(
        `canonical output identity drift for ${filename}: expected ${expected.bytes} bytes/${expected.sha256}, got ${bytes.length} bytes/${digest}`,
      );
    }
  }
  const manifest = JSON.parse(
    decodeUtf8(fs.readFileSync(path.join(output, "manifest.json")), "generated corpus manifest"),
  );
  if (identity.records !== manifest.summary.records) {
    fail(
      `canonical record count drift: expected ${identity.records}, got ${manifest.summary.records}`,
    );
  }
  if (
    canonicalJson(identity.strata) !== canonicalJson(manifest.summary.strata)
  ) {
    fail("canonical stratum counts drift");
  }
  if (
    identity.selection_implementation_sha256 !==
    manifest.selection.implementation.sha256
  ) {
    fail("selection implementation identity drift");
  }
  if (
    identity.source_manifest_sha256 !== manifest.selection.source_manifest_sha256
  ) {
    fail("source manifest identity drift");
  }
  if (
    canonicalJson(identity.release_review) !==
    canonicalJson(manifest.release_review)
  ) {
    fail("corpus release-review status drift");
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const sourceManifest = JSON.parse(decodeUtf8(fs.readFileSync(args.sourceManifest), "corpus source manifest"));
  if (sourceManifest.schema !== "cdr3po.qualification-corpus-sources/1") {
    fail(`unsupported source manifest schema: ${sourceManifest.schema}`);
  }
  if (!args.identity && !args.reviewNewIdentity) {
    fail(
      "either --identity or --review-new-identity is required; ordinary qualification must verify the frozen identity",
    );
  }
  const candidates = collectCandidates(sourceManifest, args.inputRoot);
  const selected = selectRows(sourceManifest, candidates);
  validateSelected(sourceManifest, selected);
  publishOutputs(args, sourceManifest, selected);
  process.stdout.write(
    `${args.identity ? "verified frozen identity and wrote" : "wrote"} ${selected.length} rows for ${sourceManifest.corpus_id} to ${args.output}\n`,
  );
}

try {
  main();
} catch (error) {
  process.stderr.write(`qualification corpus replay failed: ${error.message}\n`);
  process.exitCode = 1;
}
