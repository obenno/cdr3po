#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

import { annotationRecordMutants } from "../../tests/support/annotation_record_mutants.mjs";
import {
  decodeUtf8,
  reexecWithQualificationEnvironment,
  runQualificationProcess,
} from "./subprocess.mjs";

const SURFACES = ["direct-annotator", "worker-annotator"];
const PRODUCTION_MUTATION_CASES = 155;
const CHILD_OUTPUT_MAX_BYTES = 1024 * 1024;
const CHILD_TIMEOUT_MS = 2 * 60 * 1000;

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
    "--corpus-manifest",
    "--mutation-reference",
    "--package-root",
    "--stage-receipt",
    "--surface-runner",
  ]);
  for (const option of values.keys()) {
    if (!allowed.has(option)) fail(`unknown argument: ${option}`);
  }
  for (const option of allowed) {
    if (!values.has(option)) fail(`missing required argument: ${option}`);
  }
  return Object.fromEntries(
    [...values].map(([option, value]) => [option.slice(2).replaceAll("-", "_"), path.resolve(value)]),
  );
}

function runCase(args, surface, mutant) {
  const result = runQualificationProcess(
    process.execPath,
    [
      args.surface_runner,
      "--corpus-manifest",
      args.corpus_manifest,
      "--mutation-case",
      mutant.name,
      "--mutation-reference",
      args.mutation_reference,
      "--package-root",
      args.package_root,
      "--stage-receipt",
      args.stage_receipt,
      "--surface",
      surface,
    ],
    {
      cwd: path.dirname(process.execPath),
      label: `${surface} annotation mutant`,
      maxBuffer: CHILD_OUTPUT_MAX_BYTES,
      timeout: CHILD_TIMEOUT_MS,
    },
  );
  let output;
  try {
    output = JSON.parse(decodeUtf8(result.stdout, `${surface} annotation mutant output`));
  } catch (error) {
    fail(`${surface} annotation mutant output is malformed JSON: ${error.message}`);
  }
  const direct = surface === "direct-annotator";
  if (
    output?.schema !== "cdr3po.adapter-mutation-execution/1" ||
    output.surface !== surface ||
    output.case !== mutant.name ||
    output.injection_seam !== (direct ? "direct-bound-wasm" : "worker-caller-result") ||
    output.injection_count !== 1 ||
    output.rejection_code !== (direct ? "RESULT_CONTRACT_VIOLATION" : "WORKER_PROTOCOL_ERROR") ||
    output.future_code !== (direct ? "RUNTIME_TERMINATED" : "WORKER_PROTOCOL_ERROR") ||
    output.rejected !== true ||
    output.survived !== false
  ) {
    fail(`${surface} annotation mutant execution contract drift: ${mutant.name}`);
  }
  return output;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  for (const [file, label] of [
    [args.corpus_manifest, "corpus manifest"],
    [args.mutation_reference, "mutation reference"],
    [args.stage_receipt, "stage receipt"],
    [args.surface_runner, "surface runner"],
  ]) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail(`${label} is unavailable`);
  }
  if (!fs.existsSync(args.package_root) || !fs.statSync(args.package_root).isDirectory()) {
    fail("package root is unavailable");
  }
  const mutants = annotationRecordMutants();
  if (mutants.length !== PRODUCTION_MUTATION_CASES) {
    fail("adapter mutation definition count drift");
  }
  const surfaces = {};
  const cases = [];
  for (const surface of SURFACES) {
    const executions = mutants.map((mutant) => runCase(args, surface, mutant));
    cases.push(...executions);
    const survivors = executions.filter((execution) => execution.survived === true).length;
    surfaces[surface] = {
      executions: executions.length,
      independent_processes: true,
      rejections: executions.filter((execution) => execution.rejected === true).length,
      survivors,
    };
  }
  const survivors = cases.filter((execution) => execution.survived === true).length;
  process.stdout.write(`${JSON.stringify({
    cases: mutants.length,
    executions: cases,
    passed: survivors === 0 && cases.length === mutants.length * SURFACES.length,
    schema: "cdr3po.adapter-mutation-matrix/1",
    surfaces,
    survivors,
    total_executions: cases.length,
  })}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`adapter mutation runner failed: ${error.message}\n`);
  process.exitCode = 1;
}
