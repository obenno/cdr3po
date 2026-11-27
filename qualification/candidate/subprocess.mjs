import crypto from "node:crypto";
import fs from "node:fs";
import process from "node:process";
import { spawnSync } from "node:child_process";

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export const QUALIFICATION_PROCESS_ENVIRONMENT = Object.freeze({
  LC_ALL: "C",
  TZ: "UTC",
});

export function reexecWithQualificationEnvironment() {
  if (sameEnvironment(process.env, QUALIFICATION_PROCESS_ENVIRONMENT)) return;
  if (typeof process.execve !== "function") {
    throw new Error("qualification requires process.execve environment isolation");
  }
  process.execve(process.execPath, process.argv, QUALIFICATION_PROCESS_ENVIRONMENT);
}

export function runQualificationProcess(command, args, options = {}) {
  const label = options.label ?? command;
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: null,
    env: QUALIFICATION_PROCESS_ENVIRONMENT,
    input: options.input,
    maxBuffer: options.maxBuffer,
    stdio: options.stdio ?? [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    timeout: options.timeout,
  });
  if (result.error) throw new Error(`${label} failed: ${stableProcessError(result.error)}`);
  if (result.signal) throw new Error(`${label} was terminated by ${result.signal}`);
  const stdout = Buffer.from(result.stdout ?? []);
  const stderr = Buffer.from(result.stderr ?? []);
  if (result.status !== 0) throw new Error(`${label} exited ${result.status}`);
  if (options.requireEmptyStderr !== false && stderr.length !== 0) {
    throw new Error(`${label} emitted stderr`);
  }
  return { status: result.status, stderr, stdout };
}

export function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new Error(`${label} contains invalid UTF-8`);
  }
}

export function executableIdentity(executable) {
  const resolvedPath = fs.realpathSync.native(executable);
  const bytes = fs.readFileSync(resolvedPath);
  return {
    bytes: bytes.length,
    path: resolvedPath,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  };
}

function sameEnvironment(actual, expected) {
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((key, index) => key === expectedKeys[index] && actual[key] === expected[key])
  );
}

function stableProcessError(error) {
  if (error?.code === "ENOBUFS") return "output exceeded the configured byte limit";
  if (error?.code === "ETIMEDOUT") return "timed out";
  if (typeof error?.code === "string" && error.code.length > 0) return error.code;
  return "could not be started";
}
