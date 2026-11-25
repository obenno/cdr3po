# cdr3po Product Record

## Purpose

cdr3po is a product-neutral Rust reimplementation of the TRUST4 standalone V(D)J annotation path. It is designed for the same annotation core to run natively and as WebAssembly without host applications carrying or duplicating the biological algorithm.

## Safety and Claim Boundary

- cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
- The `1.0.0` compatibility-qualified scope contains two profiles: `human-bcr` and `mouse-bcr`.
- Each profile qualifies natural nucleotide queries in their original forward orientation for IGH, IGK, and IGL only.
- TCR, other organisms, reverse-oriented queries, synthetic or reference-derived qualification fixtures, and custom references remain unqualified.
- A query outside a selected profile's organism or receptor scope fails with `PROFILE_SCOPE_MISMATCH`; it must not silently produce a compatibility-qualified result.
- First-release qualification is measured against TRUST4 `v1.1.10` at commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c` with exact reference, invocation, corpus, and compared-field identities.

## Supported Targets

- Native Rust library use.
- A native command-line interface for annotation and compatibility validation.
- Browser-compatible WebAssembly behind a typed asynchronous JavaScript interface.
- A versioned ESM package published to the npm registry and verified for installation and use with both npm and Bun.

The npm registry artifact is the distribution unit for JavaScript and Bun consumers; a separate Bun-specific engine or registry release is not required unless a future compatibility decision proves otherwise.

### Delivery Status — November 26, 2026

The typed Rust library, native CLI, checked result/provenance contracts, TRUST4 comparator, retained low-level WebAssembly transport, side-effect-free ESM package root, Direct Annotator, and Worker Annotator are implemented. Controlled local assembly adds deterministic exact `human-bcr@1` and `mouse-bcr@1` sidecars plus a canonical reference manifest without placing the bytes in Git or public build locations. Built-in Direct and Worker initialization resolve either pack through the same `locateAsset` policy and delegate integrity, FASTA, profile, and annotation behavior to the shared Rust runtime. Worker creation and annotation are asynchronous, accepted work is FIFO and bounded, and synchronous disposal settles pending and future work deterministically. A tracked localhost browser example and controlled validation harness install one exact retained tarball into a clean project, copy assets only from that installed package, exercise package-relative and relocated Direct/Worker profile behavior, verify MIME/fetch/CSP/network/cleanup contracts, and create no hosted preview. The private annotation implementation is source-aligned to TRUST4 `v1.1.10` as recorded in `TRUST4_PORT.md`, including a complete reviewed delta from the inherited `v1.1.9` boundary. This source reconciliation and controlled browser/package evidence are necessary but not sufficient for compatibility qualification or publication: the controlled oracle, corpus, invocation, compared fields, full cross-surface qualification, Distribution Qualification, and Publication Gate remain authoritative.

No external distribution of the exact sidecars is authorized yet. Implementation, local package construction, and controlled internal qualification may proceed, but public or third-party-accessible distribution is deferred until the reference-rights gate below is satisfied.

## Distribution Contract

- Native and WASM adapters invoke one shared Rust annotation implementation.
- Native and WASM output must pass the same conformance corpus and contract checks.
- JavaScript and Bun consumers receive one ESM-only package named `@obenno/cdr3po`; `1.0.0` has no CommonJS build, Bun-specific engine, crates.io publication, or distributed native binary.
- The package root exports metadata, types, and profile/reference descriptors without loading WASM, references, networks, or workers.
- `@obenno/cdr3po/direct` initializes asynchronously, annotates synchronously after initialization, and disposes synchronously and idempotently.
- `@obenno/cdr3po/worker` initializes and annotates asynchronously through a FIFO queue, defaults to `maxPending=64`, and disposes synchronously and idempotently with deterministic rejection of pending and future work.
- `locateAsset(asset: "wasm" | ReferencePackId)` is the public relocation seam for WASM and reference assets.
- The package candidate includes its JavaScript loader, TypeScript declarations, `cdr3po.wasm`, exact reference sidecars, and `references/manifest.json`.
- Rust owns reference decompression, compressed and decompressed limits, digest verification, FASTA parsing, profile validation, and annotation. JavaScript remains a transport and lifecycle adapter.
- Package releases are inspected as packed artifacts and smoke-tested from clean npm, Bun, and browser consumers.
- Cargo and npm versions remain in lockstep. A release candidate is built once with `npm pack`; qualification, controlled local retention, and eventual publication operate on that exact `.tgz` without rebuilding.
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
- A caller-provided `custom` reference is hash-identified but always unqualified; it cannot inherit either bundled profile's qualification.
- Internal implementation, local packaging, and controlled qualification of the exact packs may proceed only on local, self-hosted, or organization-controlled systems whose authorized users, provider access, retention, backups, logs, and artifacts cannot expose the bytes beyond the approved project boundary.
- Before clearance, the candidate and sidecars must not be uploaded to public or private npm, `npm stage publish`, public Git or Git LFS, release hosting, third-party CI artifacts, OCI registries, package mirrors, CDNs, hosted previews, static-hosting buckets, shared object-storage URLs, issue attachments, chat, email, paste, or file-transfer services accessible to unapproved recipients. A hosted private service is not presumed internal.
- External distribution is prohibited until authorized written clarification confirms that the exact historical transformed reference bytes may be hosted, copied, cached, backed up, analyzed, downloaded, used, and redistributed through the intended public npm package by unrestricted public, private, and commercial recipients.
- The clarification must identify the exact raw files and hashes, historical 2020–2021 scope, transformations and composite components, downstream redistribution rights, any CNRS agreement or payment condition, the conflicting GENE-DB private-company language, and required attribution, modification, trademark, and no-endorsement wording.
- The clarification must be retained in its original form and come from a named person or office with documented authority for the rights it addresses. A generic license statement, contributor opinion, silence, technical provenance, oracle parity, internal qualification, informal risk acceptance, or counsel risk memorandum does not satisfy this gate.
- Clarification is necessary but not automatically sufficient: each component outside the responder's authority needs an independently adequate rights basis. The human coordinate-derived records and the 51 separately sourced mouse C records must be expressly covered by an authorized source or closed separately in the release evidence.
- Release approval must bind the accepted rights evidence, component-scope mapping, required notices, package inventory, reference manifest, and exact packed-tarball SHA-256. If satisfying the gate changes any reference, compression, manifest, notice, metadata, package content, or qualified byte, the prior candidate is invalid and the package must be rebuilt and fully requalified.
- Replacing the exact packs with a no-bundle design or independently rebuilt current-source packs is a new product decision and cannot retain the exact TRUST4-reference parity claim without fresh qualification.

## Qualification Contract

- `qualification-natural-v1` contains exactly 300 unique, DOI-traceable natural BCR nucleotide queries: 50 for each human/mouse IGH, IGK, and IGL stratum.
- Synthetic or reference-derived sequences may support ordinary tests but cannot satisfy qualification quotas.
- The inherited TRUST4 `v1.1.9` source boundary has been reconciled with the pinned `v1.1.10` source by porting the active J-side CDR3 endpoint fix and recording reviewed evidence for every other changed path. Formal qualification still requires the complete controlled oracle contract and all declared target surfaces; source reconciliation is not a parity waiver.
- The oracle runs one query per isolated job under a locked environment with `LC_ALL=C`, `TZ=UTC`, `--fasta`, `--noImpute`, `--outputFormat 1`, and one thread.
- Every row must match all 20 declared AIRR comparator fields. Missing or extra rows, field mismatches, crashes, nondeterminism, unknown warning text, or identity drift fail qualification; mismatches cannot be waived.
- The same expected results must pass the Rust library, CLI, direct WASM, and worker WASM surfaces using one Rust annotation core.
- The complete oracle is repeated in clean workspaces, and per-row outputs, canonical aggregate output, and normalized stderr must be byte-identical.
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
- The reference manifest records a publication-blocked rights decision, component-to-evidence mapping, and retained clarification evidence identifiers; it must not imply that one authority speaks for components outside its control.
- Qualification corpora, oracle output, full source downloads, and rights-research captures remain outside the npm artifact.
- README, API documentation, browser example, qualification report, package notices, and release notes carry the research-only and non-clinical-use limitation.

## Compatibility Claims

- Compatibility claims must identify the exact upstream TRUST4 version and commit, reference identity, invocation, corpus, and compared fields.
- Partial implementation or partial fixture agreement must be described as partial.
- Native/WASM agreement is a cdr3po implementation claim; it does not by itself prove TRUST4 compatibility.
- Internal qualification does not imply that a package is authorized for registry upload, hosted staging, public source inclusion, release hosting, preview deployment, or any other external distribution.

## Non-Goals

- Owning downstream application review state, privacy policy, manifests, provenance envelopes, or user-interface lifecycle.
- Publishing the exact historical reference packs while their written redistribution clarification is unresolved.
- Claiming parity with the complete TRUST4 suite when only the standalone annotation path is implemented and validated.
- Claiming qualification for TCR, other organisms, reverse-oriented queries, custom references, or synthetic/reference-derived qualification quotas in `1.0.0`.
- Maintaining separate biological implementations for native, npm, or Bun consumers.
