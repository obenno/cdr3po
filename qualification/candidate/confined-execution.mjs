import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { identityForBytes, openRegularFilePath, readBoundedFileDescriptor } from "../controlled-files.mjs";
import { auditNetworkTrace, PINNED_RUNTIME_ROOT, runNetworkConfinement } from "../distribution/network-confinement.mjs";
import { QUALIFICATION_PROCESS_ENVIRONMENT } from "./subprocess.mjs";

const RUNTIME_ROOT = path.join(PINNED_RUNTIME_ROOT, "qualification");
const NODE = path.join(RUNTIME_ROOT, "bin/node");
const NATIVE = path.join(RUNTIME_ROOT, "bin/native");

export function runConfinedQualification({ node, native, nodeExecutions = 1, args, inputs, tracePrefix, label, timeout, maxBuffer }) {
  const descriptors = [];
  // Bubblewrap adds PWD; the top-level runner execs itself once to restore the exact environment.
  const expectedExecutableCounts = { [NODE]: nodeExecutions + 1 };
  const inheritedFileBinds = [];
  const pin = (expected, destination) => {
    const fd = openRegularFilePath(expected.path);
    inheritedFileBinds.push({ fd: 3 + descriptors.length, path: destination });
    descriptors.push(fd);
    const bytes = readBoundedFileDescriptor(fd, expected.bytes, `${label} executable`);
    assert.deepEqual(identityForBytes(bytes), { bytes: expected.bytes, sha256: expected.sha256 }, `${label} executable identity drift`);
  };
  try {
    pin(node, NODE);
    if (native !== undefined) {
      pin(native, NATIVE);
      expectedExecutableCounts[NATIVE] = native.executions;
    }
    const readablePaths = inputs.map((input) => input.path);
    for (const input of inputs) pin(input, input.path);
    const lib = path.join(path.dirname(path.dirname(node.path)), "lib");
    const pinnedRuntimeMounts = fs.readdirSync(lib)
      .filter((name) => /^lib.*\.so(?:\.|$)/u.test(name))
      .map((name) => ({ source: path.join(lib, name), destination: path.join(RUNTIME_ROOT, "lib", name) }));
    const runtimeArgs = args.map((value) => value === native?.path ? NATIVE : value);
    const invocation = { argv: [NODE, ...runtimeArgs], cwd: '/', environment: QUALIFICATION_PROCESS_ENVIRONMENT };
    const { confined, result } = runNetworkConfinement(
      NODE,
      runtimeArgs,
      {
        cwd: "/",
        env: QUALIFICATION_PROCESS_ENVIRONMENT,
        inheritedFileBinds,
        inheritedFileDescriptors: descriptors,
        maxBuffer,
        pinnedRuntimeMounts,
        readablePaths,
        redactExecArguments: true,
        timeout,
        tracePrefix,
      },
    );
    if (result.error || result.signal || result.status !== 0 || result.stderr?.length !== 0) {
      throw new Error(`${label} failed in qualification confinement`);
    }
    const audit = auditNetworkTrace(tracePrefix, {
      bubblewrapExec: confined.bubblewrapExec,
      bootstrapReexec: NODE,
      expectedExecutableCounts,
      privateRuntimePaths: [RUNTIME_ROOT],
      readablePaths,
    });
    return { stdout: result.stdout, audit, invocation };
  } finally {
    for (const fd of descriptors) fs.closeSync(fd);
  }
}
