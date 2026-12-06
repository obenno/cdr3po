import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { identityForBytes, openRegularFilePath, readBoundedFileDescriptor } from "../controlled-files.mjs";

const PINNED_QUALIFICATION_BIN_ROOT = "/run/cdr3po-pinned/qualification/bin/";
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export const QUALIFICATION_PROCESS_ENVIRONMENT = Object.freeze({
  LC_ALL: "C",
  TZ: "UTC",
});

export function reexecWithQualificationEnvironment() {
  if (process.execArgv.length > 0) {
    throw new Error(`qualification forbids Node runtime flags in execArgv: ${process.execArgv.join(" ")}`);
  }
  if (sameEnvironment(process.env, QUALIFICATION_PROCESS_ENVIRONMENT)) return;
  if (typeof process.execve !== "function") {
    throw new Error("qualification requires process.execve environment isolation");
  }
  process.execve(process.execPath, process.argv, QUALIFICATION_PROCESS_ENVIRONMENT);
}

export function runQualificationProcess(command, args, options = {}) {
  const label = options.label ?? command;
  const result = spawnQualificationProcess(command, args, options);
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

export function spawnQualificationProcess(command, args, options = {}) {
  let fd;
  try {
    fd = openRegularFilePath(command);
  } catch (error) {
    if (typeof error?.code === "string") return { error };
    throw error;
  }
  try {
    if (options.expected !== undefined) {
      const { bytes, sha256 } = options.expected;
      const measured = identityForBytes(readBoundedFileDescriptor(fd, bytes, "qualification executable"));
      if (!isDeepStrictEqual(measured, { bytes, sha256 })) throw new Error("qualification executable identity drift");
    }
    const stdio = options.stdio ?? [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"];
    if (!Array.isArray(stdio) || stdio.length < 3) {
      throw new Error("qualification subprocess stdio must be an array of at least three entries");
    }
    const resolvedCommand = path.resolve(command);
    // Only skip FD-path execution when both this runner and the target binary are
    // read-only descriptor-mounted under the private bubblewrap runtime root.
    const privatelyMounted = isPrivatelyMountedPinnedBinary(resolvedCommand);
    const execPath = privatelyMounted ? resolvedCommand : `/proc/self/fd/${stdio.length}`;
    return spawnSync(execPath, args, {
      argv0: command,
      cwd: options.cwd,
      encoding: null,
      env: QUALIFICATION_PROCESS_ENVIRONMENT,
      input: options.input,
      maxBuffer: options.maxBuffer,
      stdio: privatelyMounted ? stdio : [...stdio, fd],
      timeout: options.timeout,
    });
  } finally {
    fs.closeSync(fd);
  }
}

function isPrivatelyMountedPinnedBinary(resolvedCommand) {
  if (!resolvedCommand.startsWith(PINNED_QUALIFICATION_BIN_ROOT)) return false;
  const relative = resolvedCommand.slice(PINNED_QUALIFICATION_BIN_ROOT.length);
  if (relative.length === 0 || relative.includes("/")) return false;
  if (!path.resolve(process.execPath).startsWith(PINNED_QUALIFICATION_BIN_ROOT)) return false;
  let mountInfo;
  try {
    mountInfo = fs.readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return false;
  }
  for (const line of mountInfo.split("\n")) {
    const fields = line.split(" ");
    if (fields.length < 6) continue;
    const mountPoint = fields[4];
    const mountOptions = fields[5].split(",");
    if (mountPoint === resolvedCommand && mountOptions.includes("ro")) {
      return true;
    }
  }
  return false;
}

export function decodeUtf8(bytes, label) {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new Error(`${label} contains invalid UTF-8`);
  }
}

export function executableIdentity(executable) {
  const fd = openRegularFilePath(executable);
  try {
    return { path: executable, ...identityForBytes(readBoundedFileDescriptor(fd, 128 * 1024 * 1024, "qualification executable")) };
  } finally {
    fs.closeSync(fd);
  }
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
