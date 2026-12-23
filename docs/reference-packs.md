# Exact Reference Packs and Controlled Package Assembly

`@obenno/cdr3po` is for research use only and is not validated for clinical
diagnosis or treatment.

The intended package candidate contains the immutable `human-bcr@1` and
`mouse-bcr@1` Reference Packs. Their exact raw and compressed bytes are
controlled biological assets: they are not tracked in Git and must not be sent
to a registry, hosted CI artifact, release service, preview, CDN, object store,
issue attachment, chat, email, or any other unapproved external system while the
Publication Gate remains open.

## Frozen identities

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
  --contract qualification/reference-packs/package-inventory.json \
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

```js
import { createDirectAnnotator } from "@obenno/cdr3po/direct";

const annotator = await createDirectAnnotator({
  reference: { kind: "profile", profile: "human-bcr" },
});

try {
  const record = annotator.annotate({
    sequence: query,
    scope: { kind: "known", organism: "human", locus: "IGH" },
  });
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

In v1.3.0 both profiles advance to revision 5 (`pending` / `PROFILE_NOT_QUALIFIED`
until fresh qualification completes), dropping required `organism`+`locus` pairing
and retiring `SCOPE_UNVERIFIED` per ADR-0008 while retaining identical `@1` pack
bytes. Coverage remains limited to natural, forward-oriented BCR `IGH`/`IGK`/`IGL`
queries; ambiguous inputs require `human-bcr` with locus `IGH` and a forward
result (`revComp: "F"`). Reverse results, uncovered ambiguity, and custom
references remain unqualified. The frozen v1.2.0 release used revision 4 and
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
change any packed or qualified annotation path. Public or private npm upload of a newly packed candidate tarball requires every
item in `docs/reference-publication-gate.md` to be accepted and bound to that
exact tarball SHA-256.
