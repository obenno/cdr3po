#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

import {
  decodeUtf8,
  reexecWithQualificationEnvironment,
  runQualificationProcess,
} from "./subprocess.mjs";

const OUTPUT_MAX_BYTES = 128 * 1024 * 1024;
const TIMEOUT_MS = 30 * 60 * 1000;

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

function encodeRows(rows) {
  return rows
    .map((row) => {
      for (const field of ["id", "organism", "locus", "sequence"]) {
        if (typeof row[field] !== "string" || row[field].length === 0 || /[\t\r\n]/.test(row[field])) {
          fail(`corpus row has malformed ${field}`);
        }
      }
      return `${row.id}\t${row.organism}\t${row.locus}\t${row.sequence}\n`;
    })
    .join("");
}

function parseOutput(stdout, rows) {
  if (!stdout.endsWith("\n")) fail("Rust library runner output is not LF-terminated");
  if (!stdout.startsWith("\x1e")) fail("Rust library runner output lacks record framing");
  const frames = stdout.slice(1, -1).split("\n\x1e");
  if (frames.length !== rows.length) fail("Rust library runner row-count drift");
  const records = frames.map((frame, index) => {
    let entry;
    try {
      entry = JSON.parse(frame);
    } catch (error) {
      fail(`Rust library runner output row ${index + 1} is malformed: ${error.message}`);
    }
    if (entry?.id !== rows[index].id || !entry.record || typeof entry.record !== "object") {
      fail(`Rust library runner output identity drift at row ${index + 1}`);
    }
    return entry;
  });
  return records;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const rows = loadRows(args.corpus_manifest);
  const result = runQualificationProcess(
    args.binary,
    [
      "--human-pack",
      args.human_pack,
      "--manifest",
      args.manifest,
      "--mouse-pack",
      args.mouse_pack,
    ],
    {
      input: encodeRows(rows),
      label: "Rust library runner",
      maxBuffer: OUTPUT_MAX_BYTES,
      timeout: TIMEOUT_MS,
    },
  );
  const output = {
    lifecycle: {
      completed: true,
      disposed: true,
      failures: [],
      initialized: true,
      unsettled: 0,
    },
    records: parseOutput(decodeUtf8(result.stdout, "Rust library runner output"), rows),
    schema: "cdr3po.qualification-surface-run/1",
    surface: "rust-library",
    warnings: [],
  };
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`Rust library qualification runner failed: ${error.message}\n`);
  process.exitCode = 1;
}
