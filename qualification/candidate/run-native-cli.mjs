#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

import {
  decodeUtf8,
  reexecWithQualificationEnvironment,
  runQualificationProcess,
} from "./subprocess.mjs";

const OUTPUT_MAX_BYTES = 16 * 1024 * 1024;
const ROW_TIMEOUT_MS = 5 * 60 * 1000;

function fail(message) {
  throw new Error(message);
}

reexecWithQualificationEnvironment();

function parseArgs(argv) {
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const option = argv[index];
    const value = argv[index + 1];
    if (!option?.startsWith("--") || value === undefined || value.startsWith("--")) {
      fail(`malformed argument near ${option ?? "<end>"}`);
    }
    if (values.has(option)) fail(`duplicate argument: ${option}`);
    values.set(option, value);
  }
  const allowed = new Set([
    "--binary",
    "--corpus-manifest",
    "--human-pack",
    "--manifest",
    "--mouse-pack",
  ]);
  for (const option of values.keys()) {
    if (!allowed.has(option)) fail(`unknown argument: ${option}`);
  }
  for (const option of allowed) {
    if (!values.has(option)) fail(`missing required argument: ${option}`);
  }
  return Object.fromEntries(
    [...values].map(([key, value]) => [key.slice(2).replaceAll("-", "_"), path.resolve(value)]),
  );
}

function loadRows(file) {
  let manifest;
  try {
    manifest = JSON.parse(decodeUtf8(fs.readFileSync(file), "corpus manifest"));
  } catch (error) {
    fail(`corpus manifest could not be read: ${error.message}`);
  }
  if (!Array.isArray(manifest.rows) || manifest.rows.length === 0) {
    fail("corpus manifest rows are missing");
  }
  return manifest.rows;
}

function profileFor(organism) {
  if (organism === "human") return "human-bcr";
  if (organism === "mouse") return "mouse-bcr";
  fail(`unsupported corpus organism: ${organism}`);
}

function packFor(args, organism) {
  if (organism === "human") return args.human_pack;
  if (organism === "mouse") return args.mouse_pack;
  fail(`unsupported corpus organism: ${organism}`);
}

function annotate(args, row) {
  for (const field of ["id", "locus", "organism", "sequence"]) {
    if (typeof row[field] !== "string" || row[field].length === 0) {
      fail(`corpus row has malformed ${field}`);
    }
  }
  const command = [
    "--record",
    "--profile",
    profileFor(row.organism),
    "--reference-pack",
    packFor(args, row.organism),
    "--manifest",
    args.manifest,
    "--organism",
    row.organism,
    "--locus",
    row.locus,
    row.sequence,
  ];
  const result = runQualificationProcess(args.binary, command, {
    label: `native CLI for ${row.id}`,
    maxBuffer: OUTPUT_MAX_BYTES,
    timeout: ROW_TIMEOUT_MS,
  });
  let record;
  try {
    record = JSON.parse(decodeUtf8(result.stdout, `native CLI output for ${row.id}`));
  } catch (error) {
    fail(`native CLI returned malformed JSON for ${row.id}: ${error.message}`);
  }
  return { id: row.id, record };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const rows = loadRows(args.corpus_manifest);
  const records = rows.map((row) => annotate(args, row));
  const output = {
    lifecycle: {
      completed: true,
      disposed: true,
      failures: [],
      initialized: true,
      unsettled: 0,
    },
    records,
    schema: "cdr3po.qualification-surface-run/1",
    surface: "native-cli",
    warnings: [],
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`native CLI qualification runner failed: ${error.message}\n`);
  process.exitCode = 1;
}
