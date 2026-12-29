# Exact Reference Packs and Controlled Package Assembly

`@axonflux/cdr3po-wasm` is for research use only and is not validated for clinical diagnosis or treatment.

The SDK contains the immutable `human-bcr@1` and `mouse-bcr@1` Reference Packs.
Use the [Direct or Worker example](#built-in-direct-and-worker-initialization)
to select a pack. For release assembly, keep the raw and compressed bytes out
of Git. Until a candidate clears the Publication Gate, do not send those bytes
to a registry, hosted CI artifact, release service, static host, CDN, object
store, issue attachment, chat, email or any other unapproved external system.

## Frozen identities

Use these values to verify the exact reference files and gzip assets:

| Pack | Raw bytes | Records | Raw SHA-256 | Gzip bytes | Gzip SHA-256 |
|---|---:|---:|---|---:|---|
| `human-bcr@1` | 346,201 | 1,069 | `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2` | 35,931 | `81ec9f11362b52a24d74e79fc57e087014fe162eb5cf69132b4e174ecbcb7327` |
| `mouse-bcr@1` | 369,194 | 1,146 | `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2` | 39,860 | `f26e3ee7c4e61ace9962aa4a6803e006f6b51eda5a4b776ee7f6c5ce52c00a75` |

Raw SHA-256 is Reference Pack Identity. The gzip digest is a separately pinned
transport identity. Equivalent decompression with different gzip bytes is not an
approved package input.

## Controlled preparation

Inputs must already exist under the approved controlled root
`/data/tmp/opencode`. The repository tooling performs no download or upload.

```bash
node qualification/reference-packs/prepare.mjs \
  --contract qualification/reference-packs/contract.json \
  --input human-bcr@1=/data/tmp/opencode/CONTROLLED/HUMAN.fa \
  --input mouse-bcr@1=/data/tmp/opencode/CONTROLLED/MOUSE.fa \
  --output /data/tmp/opencode/cdr3po-reference-assets
```

Preparation verifies raw byte length, FASTA record count, and SHA-256 before
compression. It runs GNU `gzip -n -9`, checks the approved deterministic header
(`mtime=0`, no filename/comment, XFL `2`, OS `3`), compressed length and digest,
then decompresses and verifies exact byte equality and the raw identity again.
Output is assembled in a sibling staging directory and renamed only after all
packs pass. A controlled `ingestion-receipt.json` records identities but contains
no sequence content.

Do not copy raw or gzip sidecars into the source worktree. The ignore rules are a
defense in depth, not authorization to place controlled bytes there.

## Canonical manifest

`references/manifest.json` is the tracked, canonical UTF-8/LF, recursively
sorted-key `cdr3po.reference-manifest/1` document. It records exact package and
pack identities, profile scope, upstream TRUST4 identity, the
`qualification-natural-v1` corpus ID, required notices, research-only status,
and the controlling publication value:

```text
APPROVED_FOR_PUBLIC_NPM
```

It maps IMGT-derived V/D/J, human coordinate-derived C, and mouse C as distinct
components. Both exact packs carry the accepted public npm review ID
`trust4-npm-rights-review-2026-12-03`. Keep the approved `NOTICE` and `LICENSES.md`
with them. Package publication still requires qualification of the exact tarball.

## Controlled candidate assembly

Build and validate the software-only worktree with the pinned Pixi environment.
Run the pre-release comparison offline on a local machine or private runner.
Keep its inputs, temporary files, and results under `/data/tmp/opencode`, outside
Git, the npm package, and public CI artifacts. Use that same workspace for #13
and #14. The commands check its filesystem identity and the hashes of the test
inputs and release tarball. No signed storage record or separate storage
approval is required.

After source review and integration, use the clean, committed source and its
generated package graph to assemble the approved inventory under controlled
storage. Here `$NODE` is the absolute pinned Node executable and `$NPM_CLI` is
the absolute `npm-cli.js` from the same environment:

```bash
"$NODE" scripts/stage-controlled-package.mjs \
  --source-root "$PWD" \
  --assets-root "$CONTROLLED_REFERENCE_ASSETS" \
  --contract qualification/reference-packs/axonflux-wasm-package-inventory.json \
  --output "$STAGE_ROOT" \
  --receipt "$STAGE_RECEIPT"
```

The staging command copies exactly the contract paths, sources the two sidecars
only from the controlled asset root, verifies every pinned digest, and writes no
sequence content to logs. It also copies digest-pinned lifecycle-check helpers
listed as `stagingPaths`; npm's package allowlist excludes those helpers from the
tarball. The inventory gate requires the exact allowlist and rejects corpus,
oracle, query, source-download, research-capture, and other unapproved data.
Choose disjoint controlled paths for staging, candidate, receipts, and
qualification workspaces.

Seal the candidate through the claim-enforcing command below. Supply the
reviewed commit and tree, the archived-source build receipt and its SHA-256,
the measured toolchain identity file, and distinct controlled outputs.
`$CONTROLLED_INVENTORY` is a controlled copy byte-identical to the staging
inventory in the reviewed commit. First run the same command with `--preflight`
appended to verify the staged inventory, archived WASM, tool bytes, and confined
pack invocation without spending the claim. Run the command without
`--preflight` only after review. The absolute npm CLI packs the exact stage
offline with lifecycle scripts disabled. Starting `npm pack` spends the
content-keyed claim even if the process fails or its outcome is ambiguous.
Preserve the claim, both receipts, and exact pack stdout.

```bash
"$NODE" scripts/stage-controlled-package.mjs pack-candidate \
  --stage-root "$STAGE_ROOT" \
  --stage-receipt "$STAGE_RECEIPT" \
  --contract "$CONTROLLED_INVENTORY" \
  --candidate-directory "$CANDIDATE_DIRECTORY" \
  --actual-pack-json "$ACTUAL_PACK_JSON" \
  --candidate-receipt "$CANDIDATE_RECEIPT" \
  --node "$NODE" \
  --npm-cli "$NPM_CLI" \
  --toolchain "$PACK_TOOLCHAIN_IDENTITY" \
  --reviewed-commit "$REVIEWED_COMMIT" \
  --reviewed-tree "$REVIEWED_TREE" \
  --build-receipt "$ARCHIVED_BUILD_RECEIPT" \
  --build-receipt-sha256 "$ARCHIVED_BUILD_RECEIPT_SHA256"
```

Pass the sealed `.tgz`, exact pack stdout, and stage and candidate receipts to
`qualification/candidate/prepare.mjs` with the frozen production qualification
suites. Then run:

```bash
"$NODE" qualification/candidate/qualify.mjs \
  --contract "$QUALIFICATION_CONTRACT" \
  --preparation-receipt "$PREPARATION_RECEIPT" \
  --evidence-root "$QUALIFICATION_EVIDENCE_ROOT"
```

Use the prepared `qualification-contract.json` and `preparation-receipt.json`
at their bound paths and a fresh evidence root. Retain the resulting
`qualification-report.json` and `SUMMARY.md` with their checksums. Distribution
Qualification (#14) takes the accepted #13 handoff as-is and tests clean npm,
Bun, and localhost browser consumers offline, with frozen locks and lifecycle
scripts disabled. See `docs/browser-example.md` in the matching source checkout
for the localhost example and the #14 invocation. None of these checks rebuilds
or repacks the candidate.

## Built-in Direct and Worker initialization

With the 1.4.0 SDK and its packs installed, run this module with Node.js or
Bun. Expect `human-bcr@1`.

```js
import { createDirectAnnotator } from "@axonflux/cdr3po-wasm/direct";

const annotator = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
});

try {
  const record = annotator.annotate("CAGGTGCAGCTGGTGGAGTCTGGG");
  console.log(record.provenance.reference.packId);
} finally {
  annotator.dispose();
}
```

Defaults resolve package-relative WASM and Reference Pack assets. `locateAsset`
may relocate both through the same public seam. JavaScript transports bytes;
Rust verifies deterministic gzip, exact compressed/raw identities, strict FASTA
content, profile binding, and limits before annotation.

`createWorkerAnnotator()` accepts the same profile source and `locateAsset`
contract. The host resolves WASM and the selected pack once, then the module
worker owns one Direct Annotator and returns asynchronous records equivalent to
Direct.

In v1.4.0, `human-bcr` and `mouse-bcr` use `cdr3po.compatibility-profile/2`
revision 5. Both retain the same `@1` pack bytes. The `cdr3po.annotation/3`
record identifies the selected pack by `provenance.reference.packId` and
`provenance.reference.rawSha256`. A custom FASTA has `reference.kind: "custom"`,
its own raw digest and a null `packId`, even if the bytes match a built-in pack.

## Release comparisons

Release qualification compares 300 natural, forward-oriented human and mouse
BCR `IGH`/`IGK`/`IGL` queries and 264 human `IGH` ambiguity cases with forward
TRUST4 results. The comparison covers only those cases and exact references.
You assess the suitability of a reference and interpret each annotation.

The frozen v1.2.0 release used revision 4 and
evidence ID `cdr3po-1.2.0-bcr-qualification-2026-12-20`. The release record binds
evidence to an exact archive.

## Cleanup and continuing gate

Retain only the final controlled candidate and its approved receipts/evidence.
Remove obsolete staging roots, smoke workspaces, unpacked copies, and invalidated
tarballs with ordinary access-controlled local procedures. Never delete the
source inputs or accepted evidence solely because a smoke workspace is cleaned.

Any change to a packed source or generated package byte, a qualification-relevant
native source or dependency, the pinned build/qualification toolchain, reference,
corpus, oracle, manifest, notice, metadata, or package inventory invalidates the
candidate and dependent evidence. Post-candidate browser tooling, repository
governance, and native diagnostic-only changes may be reviewed and validated
against the immutable tarball when source reconciliation proves that they do not
change any packed or tested annotation path. Public or private npm upload of a
newly packed candidate tarball requires every
item in `docs/reference-publication-gate.md` to be accepted and bound to that
exact tarball SHA-256.
