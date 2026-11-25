import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const adrUrl = new URL(
  "../docs/adr/0005-deep-annotation-runtime.md",
  import.meta.url,
);

async function readArchitecture() {
  return readFile(adrUrl, "utf8");
}

test("accepted runtime ADR fixes every issue 3 architecture contract", async () => {
  const architecture = await readArchitecture();
  const contracts = [
    "Status: accepted",
    "## Public interface and module depth",
    "## Runtime invariants",
    "## Lifecycle and ownership",
    "## Query Preparation Policy",
    "## Reference Pack loading and ownership",
    "## Runtime limit policy",
    "## Compatibility Profiles and scope evidence",
    "## Annotation Record and deterministic provenance",
    "## One typed error model",
    "## Adapter seams",
    "## Qualification and publication seams",
    "## Performance expectations",
    "## Internal test seams and matrix",
    "## Expand–migrate–contract plan",
    "## Deletion test",
    "Finding #15",
    "Finding #16",
    "finding #17",
    "Finding #18",
    "Issue #19",
  ];

  for (const contract of contracts) {
    assert.ok(
      architecture.includes(contract),
      `ADR 0005 must retain the contract: ${contract}`,
    );
  }
});

test("runtime interface stays deep instead of exposing orchestration steps", async () => {
  const architecture = await readArchitecture();
  const interfaceBlock = architecture.match(
    /impl AnnotationRuntime \{([\s\S]*?)\n\}/,
  );

  assert.ok(interfaceBlock, "ADR 0005 must declare the runtime interface");
  assert.deepEqual(
    [...interfaceBlock[1].matchAll(/pub fn ([a-z_]+)/g)].map(
      ([, operation]) => operation,
    ),
    ["load", "annotate"],
  );
});

test("runtime architecture preserves the deferred publication boundary", async () => {
  const architecture = await readArchitecture();

  assert.match(
    architecture,
    /does not[\s\S]*add exact reference sidecars,[\s\S]*authorize publication\./,
  );
  assert.match(
    architecture,
    /Exact sidecar bytes,[\s\S]*rights-clearance decision are unchanged and absent/,
  );
  assert.match(
    architecture,
    /No runtime error code or provenance field\s+asserts publication permission\./,
  );
});
