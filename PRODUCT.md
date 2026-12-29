# cdr3po Product Record

## Purpose

cdr3po is a product-neutral Rust reimplementation of the TRUST4 standalone V(D)J annotation path. It is designed for the same annotation core to run natively and as WebAssembly without host applications carrying or duplicating the biological algorithm.

## Safety and Claim Boundary

- cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
- The `1.0.0` compatibility-qualified scope contains two profiles: `human-bcr` and `mouse-bcr`.
- Each profile qualifies natural nucleotide queries in their original forward orientation for IGH, IGK, and IGL only.
- TCR, other organisms, reverse-oriented queries, synthetic or reference-derived qualification fixtures, and custom references remain outside the compatibility-qualified scope.
- Selecting the right profile or custom reference for a sample is the caller's responsibility; cdr3po does not accept per-query organism or locus metadata or infer sample origin from hits.
- First-release qualification is measured against TRUST4 `v1.1.10` at commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c` with exact reference, invocation, corpus, and compared-field identities.

## Supported Targets

- Native Rust library use.
- A native command-line interface for annotation and compatibility validation.
- Browser-compatible WebAssembly behind a typed asynchronous JavaScript interface.
- A versioned ESM package published to the npm registry and verified for installation and use with both npm and Bun.

The npm registry artifact is the distribution unit for JavaScript and Bun consumers; a separate Bun-specific engine or registry release is not required unless a future compatibility decision proves otherwise.

### Delivery Status — December 4, 2026

The `1.0.0` typed Rust library, native CLI, checked result/provenance contracts, TRUST4 comparator, retained low-level WebAssembly transport, side-effect-free ESM package root, Direct Annotator, and Worker Annotator are implemented. Controlled local assembly adds deterministic exact `human-bcr@1` and `mouse-bcr@1` sidecars plus a canonical reference manifest without placing the bytes in Git or public build locations. Built-in Direct and Worker initialization resolve either pack through the same `locateAsset` policy and delegate integrity, FASTA, profile, and annotation behavior to the shared Rust runtime. Worker creation and annotation are asynchronous, accepted work is FIFO and bounded, and synchronous disposal settles pending and future work deterministically. A tracked localhost browser example and controlled validation harness install one exact retained tarball into a clean project, copy assets only from that installed package, exercise package-relative and relocated Direct/Worker profile behavior, verify MIME/fetch/CSP/network/cleanup contracts, and create no hosted preview. The private annotation implementation is source-aligned to TRUST4 `v1.1.10` as recorded in `TRUST4_PORT.md`, including a complete reviewed delta from the inherited `v1.1.9` boundary.

On December 3, 2026, the project requester approved both pinned reference packs (`human-bcr@1` and `mouse-bcr@1`) for public npm distribution with the reviewed `NOTICE` and `LICENSES.md` (`trust4-npm-rights-review-2026-12-03` in `references/manifest.json` and `docs/reference-publication-gate.md`). On December 4, 2026, the `1.0.0` candidate completed formal Distribution Qualification into a private local freeze (`docs/browser-example.md`). Public or third-party-accessible distribution remains blocked (`PUBLICATION_BLOCKED_PENDING_QUALIFICATION`) until final qualification and release acceptance of the exact candidate tarball are completed; any change to release inputs or tarball bytes invalidates the prior freeze.

## Distribution Contract

- Native and WASM adapters invoke one shared Rust annotation implementation.
- Native and WASM output must pass the same conformance corpus and contract checks.
- Through `1.2.0`, JavaScript and Bun consumers used the ESM-only SDK named `@obenno/cdr3po`. The `1.0.0` release had no CommonJS build, Bun-specific engine, crates.io publication or distributed native binary.
- The SDK root exports metadata, types, and profile/reference descriptors without loading WASM, references, networks, or workers.
- Starting in 1.3.0, `@obenno/cdr3po` became the native CLI launcher and the SDK moved to `@obenno/cdr3po-wasm`. Starting in 1.4.0, all six npm packages publish under the `@axonflux` org scope (`@axonflux/cdr3po`, `@axonflux/cdr3po-wasm`, and `@axonflux/cdr3po-{linux-x64,linux-arm64,darwin-arm64,win32-x64}`). The launcher depends on the exact SDK for Reference Packs and selects one of four exact optional native packages. See [ADR-0011](docs/adr/0011-npm-package-split.md) and [ADR-0015](docs/adr/0015-axonflux-npm-scope.md).
- `@axonflux/cdr3po-wasm/direct` initializes asynchronously, annotates synchronously after initialization, and disposes synchronously and idempotently.
- `@axonflux/cdr3po-wasm/worker` initializes and annotates asynchronously through a FIFO queue, defaults to `maxPending=64`, and disposes synchronously and idempotently with deterministic rejection of pending and future work.
- `locateAsset(asset: "wasm" | ReferencePackId)` is the public relocation seam for WASM and reference assets.
- The SDK candidate includes its JavaScript loader, TypeScript declarations, `cdr3po.wasm`, exact reference sidecars, and `references/manifest.json`.
- Rust owns reference decompression, compressed and decompressed limits, digest verification, FASTA parsing, profile validation, and annotation. JavaScript remains a transport and lifecycle adapter.
- The packed SDK is tested from clean npm, Bun and browser consumers. The CLI is installed with npm on each native target and tested with its matching platform dependency.
- Cargo and all npm packages remain in version lockstep. Qualification, controlled local retention and publication use one sealed SDK `.tgz`. The four platform packages reuse the executables from verified native archives. Publish the platform packages and SDK before the launcher.
- Package consumers should not manage WASM memory pointers directly during ordinary use.

## Reference Packs and Publication Gate

The intended first-release package carries two immutable exact-TRUST4 reference packs:

| Reference pack | Raw uncompressed SHA-256 | Qualified loci |
|---|---|---|
| `human-bcr@1` | `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2` | IGH, IGK, IGL |
| `mouse-bcr@1` | `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2` | IGH, IGK, IGL |

- Reference-pack identity is the exact raw uncompressed byte identity; compression is a transport identity only.
- Exact TRUST4 bytes are preserved after decompression. Packaging must not rewrite headers, reorder records, deduplicate records, or normalize sequence content.
- Any raw-byte change creates a new immutable pack identity and requires fresh qualification.
- A caller-provided `custom` reference is hash-identified. It has no built-in profile or reference pack ID. The release comparison tests only the pinned packs.
- Internal implementation, local packaging, and controlled qualification of the exact packs may proceed only on local, self-hosted, or organization-controlled systems whose authorized users, provider access, retention, backups, logs, and artifacts cannot expose the bytes beyond the approved project boundary.
- Before clearance, the candidate and sidecars must not be uploaded to public or private npm, `npm stage publish`, public Git or Git LFS, release hosting, third-party CI artifacts, OCI registries, package mirrors, CDNs, hosted previews, static-hosting buckets, shared object-storage URLs, issue attachments, chat, email, paste, or file-transfer services accessible to unapproved recipients. A hosted private service is not presumed internal.
- A release approver may authorize redistribution of the exact historical bytes on published licenses, provider reuse policies and documented provenance. Separate correspondence is optional. The [publication checklist](docs/reference-publication-gate.md) covers npm hosting and downstream public, private and commercial redistribution.
- Record the basis and notices for IMGT-derived V/D/J, the human coordinate-derived records and all 51 mouse C records separately. Address the older IMGT download notices and document material uncertainties and why they do or do not affect the rights decision. A known incompatible term or an unsupported component blocks the complete pack.
- Release approval must bind the accepted rights evidence, component-scope mapping, required notices, package inventory, reference manifest, and exact packed-tarball SHA-256. If satisfying the gate changes any reference, compression, manifest, notice, metadata, package content, or qualified byte, the prior candidate is invalid and the package must be rebuilt and fully requalified.
- Replacing the exact packs with a no-bundle design or independently rebuilt current-source packs is a new product decision and cannot retain the exact TRUST4-reference parity claim without fresh qualification.

## Qualification Contract

- Starting in 1.3.0, [qualification applies to the software release](docs/adr/0013-release-only-qualification.md) and caller scope metadata is removed ([ADR-0014](docs/adr/0014-remove-caller-scope-and-cli-engine.md)). Annotation records report software and reference identity only. The caller assesses input quality and interprets the result.
- `qualification-natural-v1` contains exactly 300 unique, DOI-traceable natural BCR nucleotide queries: 50 for each human/mouse IGH, IGK, and IGL stratum.
- Synthetic or reference-derived sequences may support ordinary tests but cannot satisfy qualification quotas.
- The inherited TRUST4 `v1.1.9` source boundary has been reconciled with the pinned `v1.1.10` source by porting the active J-side CDR3 endpoint fix and recording reviewed evidence for every other changed path. Every release compares all declared surfaces with both suites of the [pinned golden oracle](docs/adr/0012-golden-oracle-qualification.md).
- The oracle runs one query per isolated job under a locked environment with `LC_ALL=C`, `TZ=UTC`, `--fasta`, `--noImpute`, `--outputFormat 1`, and one thread.
- Every row must match all 20 declared AIRR comparator fields. Missing or extra rows, field mismatches, crashes, nondeterminism, unknown warning text, or identity drift fail qualification; mismatches cannot be waived.
- The same expected results must pass the Rust library, CLI, direct WASM, and worker WASM surfaces using one Rust annotation core.
- Generate the oracle once per TRUST4 version. When upgrading TRUST4, repeat generation in clean workspaces and require byte-identical per-row outputs, canonical aggregate output and normalized stderr. Each cdr3po release runs twice against the saved outputs without regenerating them.
- Qualification emits immutable machine-readable and human-readable evidence tied to the exact source, toolchains, TRUST4 executable, references, corpus, package tarball, and target results.
- Technical qualification and redistribution authorization are independent: a package may be internally qualified while its publication gate remains open.

## Web Integration Contract

The public documentation must contain a runnable web example showing:

1. Installation with npm and Bun.
2. Importing the ESM package.
3. Asynchronous engine initialization.
4. Loading or supplying a reference with integrity and provenance information.
5. Annotating a sequence and handling typed failures.
6. Running annotation off the UI thread when work can affect responsiveness.
7. Serving or bundling the WASM asset in development and production.
8. Disposing worker and engine resources when the host application no longer needs them.

A release is not complete when the packed package cannot build and run that example in a clean browser project.

## Licensing and Notices

- `package.json` uses `"license": "SEE LICENSE IN LICENSES.md"` for the mixed software/data distribution.
- `LICENSE` contains the cdr3po MIT license. `NOTICE` and `LICENSES.md` separately identify cdr3po software, adapted TRUST4 software, IMGT-derived records, GENCODE/GRCh38/INSDC-derived records, and OAS qualification data.
- The TRUST4 software license must not be presented as relicensing biological reference data.
- Required attribution, license, modification, provenance-uncertainty, and no-endorsement notices travel with the applicable components.
- The reference manifest records the publication decision and the accepted evidence identifiers for each pack. The release record maps them to components; it must not imply that one authority speaks for components outside its control.
- Qualification corpora, oracle output, full source downloads, and rights-research captures remain outside the npm artifact.
- README, API documentation, browser example, qualification report, package notices, and release notes carry the research-only and non-clinical-use limitation.

## Compatibility Claims

- Compatibility claims must identify the exact upstream TRUST4 version and commit, reference identity, invocation, corpus, and compared fields.
- Partial implementation or partial fixture agreement must be described as partial.
- Native/WASM agreement is a cdr3po implementation claim; it does not by itself prove TRUST4 compatibility.
- Internal qualification does not imply that a package is authorized for registry upload, hosted staging, public source inclusion, release hosting, preview deployment, or any other external distribution.

## Non-Goals

- Owning downstream application review state, privacy policy, manifests, provenance envelopes, or user-interface lifecycle.
- Publishing the exact historical reference packs before the release approver has accepted the component evidence and the candidate has passed qualification.
- Claiming parity with the complete TRUST4 suite when only the standalone annotation path is implemented and validated.
- Claiming qualification for TCR, other organisms, reverse-oriented queries, custom references, or synthetic/reference-derived qualification quotas in `1.0.0`.
- Maintaining separate biological implementations for native, npm, or Bun consumers.
