#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Worker as NodeWorker } from "node:worker_threads";
import { pathToFileURL } from "node:url";

import {
  annotationMutantDefinition,
  annotationMutantRequest,
  createWorkerResultMutation,
  installAnnotationMutantWebAssembly,
} from "./annotation-mutant-injection.mjs";
import { decodeUtf8, reexecWithQualificationEnvironment } from "./subprocess.mjs";

const SURFACES = new Set(["direct-annotator", "worker-annotator"]);
const NODE_WORKER_HOST = new URL("./worker-node-host.mjs", import.meta.url);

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
  const optional = new Set(["--mutation-case", "--mutation-reference"]);
  for (const option of values.keys()) {
    if (!allowed.has(option) && !optional.has(option)) fail(`unknown argument: ${option}`);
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
    mutationCase: values.get("--mutation-case") ?? null,
    mutationReference: values.has("--mutation-reference")
      ? path.resolve(values.get("--mutation-reference"))
      : null,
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
    receipt = JSON.parse(decodeUtf8(fs.readFileSync(receiptPath), "stage receipt"));
  } catch (error) {
    fail(`stage receipt could not be read: ${error.message}`);
  }
  if (
    receipt.schema !== "cdr3po.controlled-package-stage/1" ||
    !Array.isArray(receipt.paths) ||
    !Array.isArray(receipt.stagingPaths) ||
    !Array.isArray(receipt.files) ||
    receipt.source?.workingTreeClean !== true ||
    receipt.source?.untrackedFiles !== 0 ||
    typeof receipt.source?.commit !== "string" ||
    !/^[0-9a-f]{40}$/.test(receipt.source.commit) ||
    typeof receipt.source?.tree !== "string" ||
    !/^[0-9a-f]{40}$/.test(receipt.source.tree) ||
    typeof receipt.source?.repository !== "string" ||
    receipt.source.repository.length === 0
  ) {
    fail("stage receipt is malformed");
  }
  const expectedPaths = receipt.paths;
  const stagePaths = [...expectedPaths, ...receipt.stagingPaths];
  if (new Set(stagePaths).size !== stagePaths.length || !stagePaths.every(isSafeRelativePath)) {
    fail("stage receipt paths are duplicated");
  }
  const expected = new Map();
  for (const entry of receipt.files) {
    if (!isSafeRelativePath(entry?.path) || expected.has(entry.path)) {
      fail("stage receipt files are malformed");
    }
    expected.set(entry.path, entry);
  }
  if (expected.size !== stagePaths.length || !stagePaths.every((file) => expected.has(file))) {
    fail("stage receipt file inventory does not match its paths");
  }
  for (const relativePath of expectedPaths) {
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
  const expectedInstalled = [...expectedPaths].sort();
  if (
    installed.length !== expectedInstalled.length ||
    installed.some((relativePath, index) => relativePath !== expectedInstalled[index])
  ) {
    fail("installed candidate inventory does not match the stage receipt");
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

class BrowserWorker {
  #listeners = new Map();
  #worker;
  #mutation;
  #terminationRequested = false;

  constructor(moduleUrl, _options, mutation = null) {
    this.#mutation = mutation;
    this.#worker = new NodeWorker(NODE_WORKER_HOST, {
      type: "module",
      workerData: { moduleUrl: String(moduleUrl) },
    });
    this.#worker.on("message", (data) => {
      if (this.#mutation !== null && this.#listeners.get("message")?.size > 0) {
        // The real Worker has validated and posted its result. The caller's
        // validation-only runtime has yet to see it.
        data = this.#mutation.receive(data);
      }
      this.#emit("message", { data });
    });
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
    this.#mutation?.observePost(message);
  }

  get terminationRequested() {
    return this.#terminationRequested;
  }

  terminate() {
    this.#terminationRequested = true;
    void this.#worker.terminate();
  }

  #emit(type, event) {
    for (const listener of this.#listeners.get(type) ?? []) listener(event);
  }
}

async function createAnnotator(args, reference) {
  const moduleName = args.surface === "direct-annotator" ? "direct.js" : "worker.js";
  const moduleUrl = pathToFileURL(path.join(args.packageRoot, "npm", "dist", moduleName)).href;
  const module = await import(moduleUrl);
  const factory =
    args.surface === "direct-annotator"
      ? module.createDirectAnnotator
      : module.createWorkerAnnotator;
  if (typeof factory !== "function") fail(`${args.surface} factory is missing`);
  return factory({ reference });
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
      const annotator = await createAnnotator(args, {
        kind: "profile",
        profile: profileFor(organism),
      });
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

async function runMutation(args) {
  if (args.mutationCase === null) fail("annotation mutation case is missing");
  if (args.mutationReference === null) fail("annotation mutation reference is missing");
  if (!fs.existsSync(args.mutationReference) || !fs.statSync(args.mutationReference).isFile()) {
    fail("annotation mutation reference is unavailable");
  }
  const mutant = annotationMutantDefinition(args.mutationCase);
  const originalWorker = globalThis.Worker;
  const workerMutation = args.surface === "worker-annotator" ? createWorkerResultMutation(mutant) : null;
  const directMutation = workerMutation === null ? installAnnotationMutantWebAssembly(args.mutationCase) : null;
  let worker;
  if (workerMutation !== null) {
    const sealedWorkerUrl = pathToFileURL(path.join(args.packageRoot, "npm", "dist", "worker-runtime.js")).href;
    globalThis.Worker = class extends BrowserWorker {
      constructor(moduleUrl, options) {
        if (worker !== undefined || String(moduleUrl) !== sealedWorkerUrl) {
          fail("annotation mutation requires one sealed Worker runtime");
        }
        super(moduleUrl, options, workerMutation);
        worker = this;
      }
    };
  }
  let annotator;
  let rejection;
  let futureRejection;
  try {
    const reference = mutant.profile === undefined
      ? { kind: "custom", bytes: fs.readFileSync(args.mutationReference) }
      : { kind: "profile", profile: mutant.profile };
    const request = annotationMutantRequest(args.mutationCase);
    annotator = await createAnnotator(args, reference);
    try {
      await annotator.annotate(request);
    } catch (error) {
      rejection = error;
    }
    if (rejection === undefined) {
      fail(`${args.surface} annotation mutant survived: ${args.mutationCase}`);
    }
    try {
      await annotator.annotate(request);
    } catch (error) {
      futureRejection = error;
    }
    const expectedCode = args.surface === "direct-annotator"
      ? "RESULT_CONTRACT_VIOLATION"
      : "WORKER_PROTOCOL_ERROR";
    const expectedOperation = args.surface === "direct-annotator" ? "annotation.annotate" : "worker.protocol";
    if (
      rejection?.code !== expectedCode || rejection.operation !== expectedOperation ||
      rejection.details?.path !== mutant.details.path || rejection.details?.category !== mutant.details.category
    ) {
      fail(`${args.surface} annotation mutant produced unexpected rejection: ${args.mutationCase}`);
    }
    const expectedFutureCode = args.surface === "direct-annotator"
      ? "RUNTIME_TERMINATED"
      : "WORKER_PROTOCOL_ERROR";
    const injection = workerMutation ?? directMutation;
    if (injection.count !== 1 || workerMutation?.failed === true) {
      fail(`${args.surface} annotation mutant was not injected exactly once: ${args.mutationCase}`);
    }
    if (
      futureRejection?.code !== expectedFutureCode ||
      (workerMutation !== null && (
        futureRejection !== rejection || workerMutation.requests !== 1 || !worker?.terminationRequested
      ))
    ) {
      fail(`${args.surface} annotation mutant did not terminalize the adapter: ${args.mutationCase}`);
    }
    return {
      case: args.mutationCase,
      future_code: futureRejection.code,
      injection_count: injection.count,
      injection_seam: workerMutation === null ? "direct-bound-wasm" : "worker-caller-result",
      rejected: true,
      rejection_code: rejection.code,
      schema: "cdr3po.adapter-mutation-execution/1",
      surface: args.surface,
      survived: false,
    };
  } finally {
    try {
      annotator?.dispose();
    } finally {
      directMutation?.restore();
      if (workerMutation !== null) {
        if (worker !== undefined && !worker.terminationRequested) worker.terminate();
        if (originalWorker === undefined) delete globalThis.Worker;
        else globalThis.Worker = originalWorker;
      }
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  verifyInstalledCandidate(args.packageRoot, args.stageReceipt);
  const output = args.mutationCase === null
    ? await run(args, loadRows(args.corpusManifest))
    : await runMutation(args);
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write("package qualification runner failed\n");
  process.exitCode = 1;
}
