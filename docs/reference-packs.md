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
PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION
```

It maps IMGT-derived V/D/J, human coordinate-derived C, and mouse C as distinct
components. Empty `rightsEvidenceIds` means accepted Written Redistribution
Clarification and Component Rights Closure have not been recorded; it does not
mean that no evidence is required.

## Controlled candidate assembly

First build and validate the software-only worktree. Then assemble the approved
inventory under controlled storage:

```bash
node scripts/stage-controlled-package.mjs \
  --source-root "$PWD" \
  --assets-root /data/tmp/opencode/cdr3po-reference-assets \
  --contract qualification/reference-packs/package-inventory.json \
  --output /data/tmp/opencode/cdr3po-ticket9-package-root \
  --receipt /data/tmp/opencode/cdr3po-ticket9-stage-receipt.json

node scripts/check-package-inventory.mjs \
  --package-root /data/tmp/opencode/cdr3po-ticket9-package-root \
  --contract qualification/reference-packs/package-inventory.json
```

The staging command copies exactly the contract paths, sources the two sidecars
only from the controlled asset root, verifies every pinned digest, and writes no
sequence content to logs. It also copies digest-pinned lifecycle-check helpers
listed as `stagingPaths`; npm's package allowlist excludes those helpers from the
tarball. The inventory command inspects `npm pack --dry-run
--json --ignore-scripts`, requires the exact allowlist, and rejects corpus,
oracle, query, source-download, research-capture, or other uncontrolled data.
Destructive workspaces are required to remain disjoint from controlled inputs,
the staged package, query roots, receipts, and the candidate tarball.

After final integration, review, and green validation, run `npm pack` exactly
once from that controlled package root with scripts enabled; its non-mutating
`prepack` gate rechecks declarations and inventory but does not rebuild. Inspect
the returned JSON and unpacked
tarball with the same inventory contract. Use that exact `.tgz` for local npm
and Bun smoke tests; do not rebuild between testing and retention. Run the pack
through the repository's pinned Pixi environment because `prepack` invokes the
pinned TypeScript compiler rather than an ambient host installation.

```bash
node scripts/check-package-inventory.mjs \
  --package-root /data/tmp/opencode/cdr3po-ticket9-package-root \
  --contract qualification/reference-packs/package-inventory.json \
  --tarball /data/tmp/opencode/CONTROLLED/cdr3po-0.2.0.tgz

node scripts/smoke-packed-consumer.mjs npm \
  /data/tmp/opencode/CONTROLLED/cdr3po-0.2.0.tgz \
  /data/tmp/opencode/cdr3po-ticket9-npm-smoke \
  --exact-query-root /data/tmp/opencode/cdr3po-candidate-natural-v1-762

node scripts/smoke-packed-consumer.mjs bun \
  /data/tmp/opencode/CONTROLLED/cdr3po-0.2.0.tgz \
  /data/tmp/opencode/cdr3po-ticket9-bun-smoke \
  --exact-query-root /data/tmp/opencode/cdr3po-candidate-natural-v1-762
```

The smoke harness verifies the pinned human/mouse IGH query-file hashes before
reading one safe query from each controlled file. It exercises both Direct and
Worker profile initialization, default/relocated assets, and exact record parity
without printing query or reference sequence content.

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

The profile descriptors currently remain `pending`; successful initialization
does not itself create a compatibility-qualified result or authorize external
distribution.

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
change any packed or qualified annotation path. Public or private npm
upload—including `npm stage publish`—remains prohibited until every item in
`docs/reference-publication-gate.md` is accepted and bound to the exact tarball.
