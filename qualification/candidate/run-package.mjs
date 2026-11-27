#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Worker as NodeWorker } from "node:worker_threads";
import { pathToFileURL } from "node:url";

import { reexecWithQualificationEnvironment } from "./subprocess.mjs";

const SURFACES = new Set(["direct-annotator", "worker-annotator"]);
const NODE_WORKER_HOST = pathToFileURL(
  path.join(path.dirname(new URL(import.meta.url).pathname), "worker-node-host.mjs"),
);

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
    "--package-root",
    "--stage-receipt",
    "--surface",
  ]);
  for (const option of values.keys()) {
    if (!allowed.has(option)) fail(`unknown argument: ${option}`);
  }
  for (const option of allowed) {
    if (!values.has(option)) fail(`missing required argument: ${option}`);
  }
  const surface = values.get("--surface");
  if (!SURFACES.has(surface)) fail(`unsupported package surface: ${surface}`);
  return {
    corpusManifest: path.resolve(values.get("--corpus-manifest")),
    packageRoot: path.resolve(values.get("--package-root")),
    stageReceipt: path.resolve(values.get("--stage-receipt")),
    surface,
  };
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function isSafeRelativePath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !path.isAbsolute(value) &&
    !value.includes("\\") &&
    value.split("/").every((part) => part.length > 0 && part !== "." && part !== "..")
  );
}

function verifyInstalledCandidate(packageRoot, receiptPath) {
  let receipt;
  try {
    receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
  } catch (error) {
    fail(`stage receipt could not be read: ${error.message}`);
  }
  if (
    receipt.schema !== "cdr3po.controlled-package-stage/1" ||
    !Array.isArray(receipt.paths) ||
    !Array.isArray(receipt.files)
  ) {
    fail("stage receipt is malformed");
  }
  const expected = new Map(receipt.files.map((entry) => [entry.path, entry]));
  for (const relativePath of receipt.paths) {
    if (!isSafeRelativePath(relativePath)) fail(`unsafe stage receipt path: ${relativePath}`);
    const entry = expected.get(relativePath);
    if (!entry) fail(`stage receipt digest is missing: ${relativePath}`);
    const file = path.resolve(packageRoot, relativePath);
    if (!file.startsWith(`${packageRoot}${path.sep}`)) fail(`candidate path escapes root: ${relativePath}`);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      fail(`installed candidate file is missing: ${relativePath}`);
    }
    const bytes = fs.readFileSync(file);
    const actual = sha256(bytes);
    if (bytes.length !== entry.bytes || actual !== entry.sha256) {
      fail(`installed candidate file identity drift: ${relativePath}`);
    }
  }
  const installed = listFiles(packageRoot);
  const allowedExtras = new Set(["node_modules/.package-lock.json"]);
  const unexpected = installed.filter(
    (relativePath) => !receipt.paths.includes(relativePath) && !allowedExtras.has(relativePath),
  );
  if (unexpected.length > 0) {
    fail(`installed candidate contains unexpected files: ${unexpected.slice(0, 5).join(", ")}`);
  }
}

function listFiles(root, current = root) {
  const files = [];
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const target = path.join(current, entry.name);
    if (entry.isSymbolicLink()) fail(`installed candidate contains symbolic link: ${target}`);
    if (entry.isDirectory()) files.push(...listFiles(root, target));
    else if (entry.isFile()) files.push(path.relative(root, target).split(path.sep).join("/"));
    else fail(`installed candidate contains unsupported entry: ${target}`);
  }
  return files.sort();
}

function loadRows(file) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(file, "utf8"));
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

class BrowserWorker {
  #listeners = new Map();
  #worker;

  constructor(moduleUrl) {
    this.#worker = new NodeWorker(NODE_WORKER_HOST, {
      type: "module",
      workerData: { moduleUrl: String(moduleUrl) },
    });
    this.#worker.on("message", (data) => this.#emit("message", { data }));
    this.#worker.on("messageerror", (error) => this.#emit("messageerror", { data: error }));
    this.#worker.on("error", (error) =>
      this.#emit("error", { error, message: error.message, preventDefault() {} }),
    );
    this.#worker.on("exit", (code) => this.#emit("close", { code }));
  }

  addEventListener(type, listener) {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.#listeners.get(type)?.delete(listener);
  }

  postMessage(message, transfer = []) {
    this.#worker.postMessage(message, transfer);
  }

  terminate() {
    void this.#worker.terminate();
  }

  #emit(type, event) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

async function createAnnotator(args, profile) {
  const moduleName = args.surface === "direct-annotator" ? "direct.js" : "worker.js";
  const moduleUrl = pathToFileURL(path.join(args.packageRoot, "npm", "dist", moduleName)).href;
  const module = await import(moduleUrl);
  const factory =
    args.surface === "direct-annotator"
      ? module.createDirectAnnotator
      : module.createWorkerAnnotator;
  if (typeof factory !== "function") fail(`${args.surface} factory is missing`);
  return factory({ reference: { kind: "profile", profile } });
}

async function run(args, rows) {
  const records = [];
  const annotators = [];
  const originalWorker = globalThis.Worker;
  if (args.surface === "worker-annotator") globalThis.Worker = BrowserWorker;
  let disposed = true;
  const failures = [];
  try {
    for (const organism of ["human", "mouse"]) {
      const applicable = rows.filter((row) => row.organism === organism);
      if (applicable.length === 0) continue;
      const annotator = await createAnnotator(args, profileFor(organism));
      annotators.push(annotator);
      for (const row of applicable) {
        for (const field of ["id", "locus", "organism", "sequence"]) {
          if (typeof row[field] !== "string" || row[field].length === 0) {
            fail(`corpus row has malformed ${field}`);
          }
        }
        const request = {
          sequence: row.sequence,
          scope: { kind: "known", locus: row.locus, organism: row.organism },
        };
        const record = await annotator.annotate(request);
        records.push({ id: row.id, record });
      }
    }
  } finally {
    for (const annotator of annotators.reverse()) {
      try {
        annotator.dispose();
        annotator.dispose();
        let postDisposalFailure;
        try {
          await annotator.annotate({
            sequence: "ACGT",
            scope: { kind: "known", locus: "IGH", organism: "human" },
          });
        } catch (error) {
          postDisposalFailure = error;
        }
        if (postDisposalFailure?.code !== "ANNOTATOR_DISPOSED") {
          throw new Error(`${args.surface} remained usable after disposal`);
        }
      } catch (error) {
        disposed = false;
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (args.surface === "worker-annotator") {
      if (originalWorker === undefined) delete globalThis.Worker;
      else globalThis.Worker = originalWorker;
    }
  }
  if (!disposed || failures.length > 0) fail(`package lifecycle cleanup failed: ${failures.join("; ")}`);
  const order = new Map(rows.map((row, index) => [row.id, index]));
  records.sort((left, right) => order.get(left.id) - order.get(right.id));
  return {
    lifecycle: {
      completed: records.length === rows.length,
      disposed,
      failures,
      initialized: true,
      unsettled: 0,
    },
    records,
    schema: "cdr3po.qualification-surface-run/1",
    surface: args.surface,
    warnings: [],
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  verifyInstalledCandidate(args.packageRoot, args.stageReceipt);
  const rows = loadRows(args.corpusManifest);
  const output = await run(args, rows);
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`package qualification runner failed: ${error.message}\n`);
  process.exitCode = 1;
}
