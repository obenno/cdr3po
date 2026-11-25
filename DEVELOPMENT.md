# Development Notes

## November 22, 2026: Repository Initialization

### Scope

- Initialized cdr3po as the standalone, product-neutral Rust home for the TRUST4 annotation-path reimplementation.
- Configured the Matt Pocock engineering workflow with GitHub Issues, canonical triage labels, and a single-context domain-document layout.

### Key Decisions

- Native Rust and browser WASM are equal product targets backed by one Rust annotation core.
- The WASM distribution will be one versioned ESM package published through the npm registry and verified with both npm and Bun consumers.
- Runnable web-app integration guidance is part of the release contract, including asynchronous initialization, reference loading, worker use, asset delivery, typed errors, and cleanup.
- Reference data remains a separately governed input with explicit provenance, licensing, identity, and integrity requirements.

### Current State

- No annotation implementation, package interface, release artifact, or compatibility claim was added by this setup.
- Future implementation must establish exact native, CLI, JavaScript, WASM, package, and parity contracts through specification and ADR work before release.

## November 22, 2026: Initial AbStitcher Engine Adaptation

### Scope

- Adapted the Rust TRUST4 annotation-path implementation, native CLI, low-level WASM ABI, synthetic toy fixture, and `compare-trust4` diagnostics from AbStitcher's `packages/annotator-rs` package.
- Renamed the crate, executable, imports, and exported C ABI from AbStitcher-specific names to `cdr3po`.
- Kept AbStitcher's browser lifecycle, reference manifest, release tooling, Human BCR product policy, and TypeScript contracts outside this repository.

### Interface Decisions

- Added a product-neutral `Annotator` interface that loads a combined V/D/J/C FASTA once and annotates multiple queries through one retained TRUST4-port context.
- Added a Rust-owned, serde-backed `AnnotationResult` contract shared by the library, CLI, and WASM ABI.
- Moved AbStitcher's result checks into the cdr3po contract: exact root, AIRR, and junction JSON fields; engine identity; normalized query length; AIRR query equality; valid flags; and bounded 1-based gene/junction coordinates.
- Kept the low-level C ABI as an adapter seam for the future npm/Bun package; it is not the intended direct browser interface.
- Kept the historical assignment-first implementation crate-private by moving comparator logic into a private native-only library module and leaving `src/bin/compare-trust4.rs` as a thin process/error adapter through one hidden bridge function. The module is excluded from `wasm32` builds.
- Clarified in `PRODUCT.md` that the JavaScript/npm/Bun distribution remains an accepted target rather than an already delivered artifact.

### Validation

- Added public-seam tests for typed library annotation, JSON round trips, malformed result rejection, CLI output and failure behavior, low-level WASM ABI output/errors/allocation, compiled native/WASM exact parity with a pinned canonical SHA-256 and deliberate one-field digest mutant, and existing TRUST4 comparison behavior.
- Preserved the imported internal Rust tests from the source-aligned implementation.
- Added pinned Rust, WASM standard-library, and Node.js tooling plus Pixi tasks for formatting, native checks/tests/builds, a library-only `wasm32-unknown-unknown` release build, and native/WASM parity. Building only `--lib` avoids the native CLI and `cdylib` colliding at the same `cdr3po.wasm` output path.
- Recorded TRUST4 `v1.1.9` commit `40373e451152750c8bd4371bc6458685223f1800` and AbStitcher source commit `71105c308ebff1a711f6b348ee6fe9dee29a4ec0` as the migration provenance boundary. Omitted inherited oracle pass counts until cdr3po imports and reruns a complete, redistributable evidence corpus.
- Recorded the synthetic toy reference/query provenance, redistribution status, and SHA-256 identities in `tests/fixtures/README.md`.
- Completed the direct locked validation gate: formatting, all-target checks, 92 library/comparator tests, 6 contract tests, 3 CLI tests, 4 ABI tests, native release build, library-only `wasm32-unknown-unknown` release build, `wasm-tools validate`, exact native/WASM parity at SHA-256 `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`, deliberate-mutant rejection, and verified `cargo package` assembly.
- Strict Clippy is not yet a release gate: Rust 1.98 reports an imported baseline of source-shape lints across the source-aligned TRUST4 and historical prototype code. Avoid broad lint-driven rewrites of parity-sensitive code; address that baseline separately with oracle comparison.

### Follow-up

- Keep the historical assignment-first prototype private behind the `compare-trust4` library module, whose binary entry point is only a thin process/error adapter. Remove the prototype once comparison coverage no longer needs it.
- Design and publish the high-level ESM/WASM package with npm and Bun clean-install tests and a runnable worker-based browser example.
- Move approved TRUST4 oracle/reference fixtures only through explicit provenance and licensing review.

## November 23, 2026: Pinned Environment Validation and Repository Cognition

### Scope

- Completed the lockfile-defined Pixi installation and ran the full `validate` task after relocating the local environment and package cache off a nearly full root filesystem.
- Added formal AOCI repository-cognition assets and LF checkout enforcement so byte-based cognition fingerprints remain stable across platforms.

### Validation

- Verified that the environment contains exactly all 27 packages pinned by `pixi.lock`, with no missing or extra packages: Rust/Cargo 1.98.1, Node.js 24.22.3, and the Rust 1.98.1 `wasm32-unknown-unknown` standard library.
- `pixi run validate` passed formatting, all-target checks, 92 library/comparator tests, 6 contract tests, 3 CLI tests, 4 ABI tests, native release build, library-only WASM release build, and exact native/WASM parity at SHA-256 `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
- The WASM build retains the documented inherited dead-code warnings from the native-only historical prototype; no parity-sensitive lint rewrite was performed.

### Operational Notes

- The `/data` cache and environment relocation was host-local recovery for storage and slow-transfer constraints, not a repository requirement. `.pixi` remains ignored local state.
- Formal AOCI cognition and governance assets are tracked; machine-local runtime ledgers, generated host configuration, and agent backup files remain ignored.

## November 24, 2026: First-Release Architecture and Publication Gate Approved

### Scope

- Approved the consolidated `1.0.0` architecture for native Rust, CLI, direct WASM, and worker WASM over one Rust annotation core.
- Closed the technical reference-provenance frontier for the exact TRUST4 human and mouse inputs and selected deferred public publication as the rights path.
- Recorded the compatibility boundary, package interface, reference identities, qualification rules, mixed-license handling, and release stop in `PRODUCT.md`, `GLOSSARY.md`, and ADRs 0003–0004.

### Key Decisions

- `1.0.0` qualifies only natural forward/original-orientation human and mouse BCR queries for IGH, IGK, and IGL. TCR, other organisms, reverse-oriented queries, synthetic/reference-derived qualification quota rows, and custom references remain unqualified.
- The compatibility baseline is TRUST4 `v1.1.10` commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c` with immutable `human-bcr@1` and `mouse-bcr@1` packs identified by exact raw bytes.
- The current implementation remains source-aligned to TRUST4 `v1.1.9`; first release qualification is blocked until relevant `v1.1.10` paths are ported or reviewed evidence proves them behaviorally irrelevant.
- `qualification-natural-v1` contains 300 DOI-traceable natural queries, 50 per human/mouse IGH, IGK, and IGL stratum. All 20 declared AIRR fields must match without waivers on the Rust library, CLI, direct WASM, and worker WASM surfaces.
- JavaScript consumers receive one ESM-only `@obenno/cdr3po` package. Its root is side-effect-free; direct annotation is synchronous after asynchronous initialization; worker annotation is asynchronous FIFO with bounded pending work; Rust owns reference decompression, integrity checks, parsing, profile checks, and annotation.
- The exact package tarball is the release unit: build once with `npm pack`, qualify and stage those bytes, and never rebuild during promotion. Any package, source, toolchain, reference, corpus, or generated-output change invalidates qualification.

### Reference Rights and Release Rule

- Exact bundled TRUST4 reference parity is non-negotiable for the approved first-release design.
- Internal implementation, package assembly, and qualification may proceed with the exact sidecars.
- Public npm publication remains blocked until written clarification from IMGT/CNRS and, where needed, TRUST4 confirms redistribution of the exact historical transformed files through a public package available to private and commercial users.
- Technical provenance, current license text, oracle parity, internal qualification, or informal risk acceptance does not clear this gate.
- If clarification requires changing any reference, notice, manifest, or package byte, create a new candidate and rerun full qualification.
- Switching to caller-supplied references or independently rebuilt current-source packs requires a new product decision and cannot preserve the exact TRUST4-reference parity claim without fresh qualification.

### Licensing and Safety Rules

- Mixed software/data distribution uses `SEE LICENSE IN LICENSES.md`, an MIT `LICENSE`, and component-specific `NOTICE` and `LICENSES.md` records; TRUST4's MIT software license must not be represented as licensing biological data.
- Qualification corpora, oracle outputs, full source downloads, and rights-research captures remain outside the npm artifact.
- All public surfaces must state research-only use and that cdr3po is not validated for clinical diagnosis or treatment.

### Validation and Current State

- Record-level archive comparisons, exact reference hashes, human coordinate-source equivalence, OAS corpus provenance, and two deterministic exploratory 300-query oracle runs informed the approved design. They remain design evidence rather than formal release qualification until reproduced by committed, locked tooling.
- This change records architecture and governance only. It does not implement package adapters or qualification tooling, add biological data, contact rightsholders, publish an artifact, commit, push, or open a pull request.

## November 24, 2026: Reference Publication Gate Tightened

### Scope

- Incorporated the independent rerun of the reference-rights audit without changing the exact-sidecar architecture or deferred-publication decision.
- Added `docs/reference-publication-gate.md` as the canonical minimum acceptance checklist and controlled-handling matrix.
- Corrected supporting audit/design evidence to use the authoritative archive comparison and separate C-record provenance rather than the superseded lineage index.

### Release Controls

- "Internal" now means local, self-hosted, or organization-controlled handling whose access, provider terms, logs, artifacts, retention, and backups cannot expose the exact sidecars beyond authorized personnel.
- Public and private npm, `npm stage publish`, public Git or release assets, third-party CI artifacts, registries, mirrors, CDNs, hosted previews, static hosting, shared object storage, and unapproved file-transfer channels are blocked while the gate is open.
- Written clarification must identify an authorized responder, exact raw hashes, historical and transformed scope, npm's platform role, public/private/commercial recipients, downstream redistribution, the live GENE-DB conflict, and required notices.
- Clarification is necessary but cannot authorize components outside the responder's authority. Human coordinate-derived records and all 51 separately sourced mouse C records require express coverage or independent component rights closure.
- Final approval binds the evidence and component map to the exact tarball and notices. Any clarification-driven packed-byte change invalidates the candidate and requires full requalification.

### Evidence Corrections

- The authoritative mouse comparison is 1,095 exact TRUST4 V/D/J tuples, zero TRUST4-only V/D/J tuples, 48 archive extras, and 51 separate C records.
- Human C provenance is 31 of 33 exact same-commit tuples plus two strong trim/prefix inferences, not 33 unqualified exact matches.
- `imgt-lineage-index.json` is retained only as superseded historical evidence because its generator used overbroad sequence normalization and an incorrect mouse C classifier; release findings use `comparison-summary.json`, `compare_trust_archives.py`, and `constant-provenance-summary.json`.
- TRUST4's current MIT license remains software evidence, not a data sublicense; the release record must preserve its no-root-license, GPLv3, and later MIT chronology where relevant.

## November 25, 2026: `qualification-natural-v1` Replay Contract

### Scope

- Replaced the exploratory scratch selector with committed deterministic replay
  tooling in `qualification/corpus/replay.mjs` and pinned source/output contracts
  in `qualification/corpus/sources.json` and `identity.json`.
- Kept all complete OAS downloads, selected natural sequence rows, donor values,
  row-level generated manifests, and oracle artifacts outside Git and npm.
- Added repository-safe synthetic analogue tests at the replay CLI seam and
  documented controlled acquisition/placement without automating downloads or
  external redistribution.

### Provenance and Selection Decisions

- Human rows bind to Mor et al. 2021, DOI
  `10.1371/journal.ppat.1009165`, BioProject `PRJNA670581`, and 15 exact
  OAS paired files/runs `SRR12875348`–`SRR12875362`.
- Mouse rows bind to Alsoussi et al. 2020, DOI
  `10.4049/jimmunol.2000583`, BioProject `PRJNA624801`, and exact OAS paired
  file/run `SRR11528762_paired.csv.gz` / `SRR11528762`.
- OAS attribution and CC BY 4.0 notice travel with the corpus contract. The
  modification notice records filtering, uppercase/whitespace normalization,
  sequence-digest deduplication, the human donor cap, and deterministic order.
- Eligible rows must be natural OAS BCR observations, have a nonempty normalized
  `A/C/G/T/N` sequence, match heavy `H` or light `K`/`L`, and have
  `productive=T`, `stop_codon=F`, `vj_in_frame=T`, and `rev_comp=F`.
- Selection globally deduplicates by normalized-sequence SHA-256, sorts by
  ASCII digest then source filename, one-based source data row, side, and source
  ID, applies a cap of five human rows per donor per locus stratum, and takes
  exactly 50 rows in each human/mouse IGH/IGK/IGL stratum.
- Stable IDs are assigned in fixed stratum order as
  `natural-v1-<organism>-<locus>-NNN`. The controlled manifest retains source
  file, source row/ID, sequence digest, organism, locus, study, DOI, BioProject,
  OAS attribution, filter evidence, exact source identities, and selection
  implementation identity. Donor values and unrelated OAS metadata are omitted.

### Canonical Identity and Release Status

- The frozen corpus is 300 globally unique rows, exactly 50 per each of six
  strata. The canonical FASTA SHA-256 identities are:
  `human-igh` `2bee3e236d1a01f66b55b644a94c5da4ef37b4699896d34b17ae18973ddf56d1`,
  `human-igk` `ece148f4cdb882143311d9ffe0c1f2695ddb256f98457cb7db83f0742a4bad82`,
  `human-igl` `37f164ae9d3d50ba9100719dba692d42419b5f3f5dfbeeb9edff8e103058898d`,
  `mouse-igh` `95b5811017138235ccf64cc116bd2eed573fdb026a7fca538b1fe29c4c1e00d7`,
  `mouse-igk` `42295de0e6c113cd50a271b66065c018748d5b1f91683dc29f7d951a6ef027f1`,
  and `mouse-igl` `3687165fbdfe59aa6f3129be001dd61e9b47eb850c9b8f86ae5f41587252b614`.
- The canonical sanitized row-level manifest is 412,264 bytes with SHA-256
  `43df2e16b59ca389c438fee5b122b200dfb5565194efd339b060a982adcaf5a3`.
  It is retained only in controlled storage; `identity.json` tracks its digest,
  count, strata, source-contract identity, implementation identity, and release
  status without exposing rows.
- Ordinary replay must verify `identity.json`; `--review-new-identity` is an
  explicit review-only bypass for approved identity changes and is not a
  qualification pass. Outputs are assembled in a sibling staging directory and
  published atomically only after frozen-identity verification succeeds, so a
  rejected replay leaves no partial output directory.
- The selected corpus remains
  `CONTROLLED_ONLY_PENDING_CORPUS_RELEASE_REVIEW`. Technical replay success and
  internal qualification do not authorize committing or externally publishing
  selected rows. This status is separate from the exact-reference Publication
  Gate.

### Validation Performed

- `node --test tests/qualification_corpus_replay.test.mjs` passed 15 public
  CLI tests covering every frozen filter, uppercase/whitespace normalization,
  expected locus/orientation, global digest deduplication, human donor cap,
  exact quotas, stable IDs/order, source hash and row-count drift, natural-source
  enforcement, malformed rows, empty source IDs, nonempty-output rejection,
  qualification-mode enforcement, donor-data omission, retained row-level audit
  fields, the tracked 300-row/six-stratum contract, canonical identity drift
  with cleanup, complete identity verification, and two-clean-workspace byte
  determinism.
- The final full controlled replay verified all 16 exact source hashes and row
  counts, produced 300 rows, and ran twice in clean output directories against
  the committed frozen identity with byte-identical FASTA and manifest files.
- All six controlled FASTA outputs are byte-identical to the approved exploratory
  candidate files. The committed replay intentionally produces a new canonical
  sanitized manifest rather than retaining the exploratory donor-bearing
  manifest.
- `pixi run corpus-replay-test` is part of `pixi run validate`; the ordinary
  repository validation path uses only generated synthetic analogues and does
  not require or expose controlled inputs.

### Important Limitations

- The tool does not acquire OAS data and has no upload, registry, release,
  preview, or redistribution action. Inputs must already exist in approved
  controlled storage.
- Row-level controlled outputs are required by later oracle work but remain
  intentionally untracked until corpus-specific release review authorizes a
  different status.
- This work establishes corpus reproducibility only. It is not TRUST4 Oracle
  Parity, Distribution Qualification, clinical validation, or publication
  authorization.

## November 25, 2026: Deterministic TRUST4 `v1.1.10` Oracle Evidence

### Scope

- Added `qualification/oracle/contract.json` and `replay.mjs` as the locked,
  repository-safe contract and public CLI for the standalone TRUST4 oracle.
- Bound formal execution to TRUST4 `v1.1.10` commit
  `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`, the Bioconda
  `trust4-1.1.10-h5814d7d_0` package, Pixi lock, executable SHA-256
  `cb4618bb6287b98731a3e20e0a8f2c277bf06a8735dea9908893dfb6fb76df10`,
  package/build receipts, compiler and flags, linked libraries, and the
  controlled Ubuntu 26.04.1/glibc 2.43 host identity.
- Bound references to raw `human-bcr@1` SHA-256
  `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2`
  and `mouse-bcr@1` SHA-256
  `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2`,
  and bound the query input to ticket #11's canonical
  `qualification-natural-v1` manifest SHA-256
  `43df2e16b59ca389c438fee5b122b200dfb5565194efd339b060a982adcaf5a3`.

### Oracle Contract and Safety Rules

- Each row runs in a new job directory through an absolute, hash-checked
  executable with `LC_ALL=C`, `TZ=UTC`, `--fasta`, `--noImpute`,
  `--outputFormat 1`, `-t 1`, and an isolated output prefix. The child process
  receives only the two pinned environment variables; caller variables are not
  inherited.
- The contract also freezes the Node runtime executable/version, replay-source
  bytes, and the approved controlled evidence-root boundary. The CLI rejects
  destinations outside that boundary, including symbolic-link escapes, before
  writing query or result bytes, and verifies the executing Node/script bytes
  rather than copying unverified contract claims into evidence.
- Every job must produce exactly the pinned 21-column AIRR header and one result
  row as valid UTF-8. `sequence_id` is retained as stable row identity; the
  remaining 20 fields form the frozen comparator mapping.
- Empty AIRR fields map to typed `null`. `v_identity` and `j_identity` are
  parsed as plain nonnegative decimals and serialized without leading or
  trailing zero ambiguity; no floating conversion or tolerance is used.
- Stderr normalization converts line endings and removes exactly one pinned
  leading TRUST4 timestamp from every nonempty line. Line content and order are
  otherwise retained. The final two lines must be the start/finish progress
  lines; preceding lines must match the commit/reference-specific allowlist.
- Output is assembled in a sibling staging directory and atomically published
  only after two complete runs agree on every per-row raw AIRR, canonical
  comparator, normalized stderr, and aggregate/index identity. Both runs build
  their own canonical evidence identity before literal byte comparison.

### Formal Controlled Replay

- Executed the formal replay against
  `/data/tmp/opencode/cdr3po-ticket11-final-controlled/run1` and retained the
  complete controlled evidence at
  `/data/tmp/opencode/cdr3po-ticket12-formal-oracle-v4`.
- The replay ran 300 rows twice (600 isolated jobs) with zero process failures,
  malformed/missing/extra rows, unknown warnings, or identity drift.
- Both runs have canonical deterministic evidence SHA-256
  `fa56605f63fd5aee32e462fddbec174248fd4a6c585aa8cf84eeb351ddf1460d`.
  The canonical comparator aggregate is
  `8021bedd8192affa4d8fffb51a8ef3e33d0484b39d2fee56abcca1a69d5843a7`,
  the per-row AIRR/comparator/stderr index is
  `831eb47712dd131a679353cd16db74ed8d8b4eb824863bde923014cea5009693`,
  and the normalized-stderr index is
  `689fbb2056fd95ab07d35f183336d9e16357c6b9026f7423a1342e8d998fcf50`.
- The only warning payload was the pinned mouse-reference IMGT additional-gap
  warning, observed in the expected first position for all 150 mouse jobs in
  each run. Human jobs had only the two required progress lines.
- Machine evidence `oracle-manifest.json` is 122,315 bytes with SHA-256
  `903cc37b421ebcc7eec6f875fda5a9a2db1a13f2958df494b995128eac9030af`;
  human evidence `SUMMARY.md` is 6,585 bytes with SHA-256
  `7dc1350f9370503cc74de9635083c54ca6bde62ed38a890dbf7d3baaa3db3efc`.
  The result indexes are byte-identical to the earlier pre-hardening run; this
  superseding evidence changes only the manifest/summary bindings.

### Repository-safe Validation and Limitations

- Added `tests/qualification_oracle.test.mjs` at the public CLI seam with fourteen
  generated-synthetic tests covering the frozen contract, one-row validation,
  typed absence, canonical decimals, timestamp-only normalization, warning
  allowlist/order, controlled-root and symbolic-link enforcement, exact
  invocation pairing, environment isolation, replay runtime/source drift,
  malformed UTF-8, clean atomic staging, input identity drift, and deliberate
  AIRR/stderr nondeterminism.
- `pixi run validate` passed on November 25, 2026: formatting and all-target
  checks; 105 Rust tests; 15 controlled-corpus replay tests; fourteen oracle replay
  tests; locked release builds for native and `wasm32-unknown-unknown`; and
  native/WASM parity with result SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
- `pixi run oracle-replay-test` is part of `pixi run validate`. Ordinary
  validation does not require or expose exact references, selected natural
  rows, TRUST4 builds, or controlled oracle output.
- The full controlled source/builds, exact references, selected corpus rows,
  one-query FASTAs, AIRR output, comparator output, and stderr remain outside
  Git and npm. The tracked contract and documentation contain only identities,
  rules, safe synthetic fixtures, and aggregate execution metadata.
- This establishes deterministic upstream oracle evidence only. It is not yet
  cdr3po TRUST4 Oracle Parity, Cross-target Conformance, Distribution
  Qualification, clinical validation, or publication/redistribution
  authorization. The exact-reference Publication Gate and separate corpus
  release review remain open.
