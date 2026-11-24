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

## November 24, 2026: Adapted AbStitcher Baseline Review

### Scope

- Performed the source-aware adversarial review in #2 against AbStitcher commit `71105c308ebff1a711f6b348ee6fe9dee29a4ec0`, using a local checkout verified at that exact commit.
- Inventoried annotation, contract, CLI, comparator, C/WASM ABI, fixture, build, documentation, and test areas in `docs/adapted-baseline-review.md` and classified intentional changes versus unexplained drift.
- Reviewed correctness, determinism, normalization, FASTA behavior, malformed input, integer and coordinate assumptions, allocation/resource exposure, panic paths, ABI ownership, comparator strictness, target configuration, historical prototype code, public interface depth, and missing tests.

### Source Comparison

- `src/trust4/align_algo.rs`, `src/trust4/port.rs`, and `src/trust4/mod.rs` are byte-identical to the pinned AbStitcher source.
- `src/trust4/seq_set.rs` differs only in the comment that records `annotate_read` as active rather than unwired; executable behavior is unchanged.
- The comparator implementation is source-equivalent after its intentional extraction from the upstream binary into a crate-private native module and crate-path normalization.
- cdr3po-specific behavior is concentrated in the Rust-owned contract, retained `Annotator`, serde serialization, renamed/documented allocator ABI, private comparator bridge, product-neutral package configuration, and native/WASM conformance tests.

### Behavior-Preserving Fix

- Restored AbStitcher's public query-preparation behavior: the exact ECMAScript whitespace set used by JavaScript `\s`, including a byte-order mark but excluding Unicode separators outside that set, is removed before DNA normalization. Previously cdr3po converted formatting whitespace into `N`, changing query length, coordinates, junction output, and complete-VDJ state.
- Added one shared public-boundary normalizer used by `Annotator`, checked-result validation, the segment/database JSON path used by the CLI, and the low-level WASM path.
- Restored AbStitcher's required-sequence check so a query that is empty after canonical whitespace removal fails rather than returning a successful zero-length annotation.
- Added focused regression tests proving exact canonical-query equivalence through Rust library, native CLI, native C/WASM ABI, and compiled native/WASM seams. The source-aligned TRUST4 modules were not changed, and no new biological parity claim was made.

### Findings and Follow-up

- No additional Blocking finding was introduced beyond the existing release dependency chain #3–#14.
- Required follow-up issues were created as sub-issues of #1: strict verified-reference FASTA validation (#15), target-independent input and memory limits with checked arithmetic (#16), low-level WASM ownership/lifecycle qualification and encapsulation (#17), and broader negative, determinism, lifecycle, and mutation coverage (#18).
- The final spec review identified one additional parity-sensitive drift: AbStitcher preserves IUPAC query symbols `RYSWKMBDHVN`, while inherited Rust normalization collapses them to `N`. No ambiguity behavior changed in this ticket; the runtime alphabet, oracle comparison, and cross-target tests are tracked in #19.
- Architecture and migration tickets #3 and #4 were updated with the review consequences: one deep runtime must own query preparation, reference validation, limits, context construction, result checks, and typed failures; adapters must not retain independent construction or normalization paths.
- Excluded the internal baseline-review record from the published Rust crate alongside the existing development and agent-governance documents.
- Strict Clippy remains outside the release gate. Rust 1.98 reports inherited source-shape lints in parity-sensitive TRUST4 and prototype code; broad lint-only rewrites require oracle evidence.

### Architectural Consequences

- Make the TRUST4 implementation, permissive legacy parsers, JSON construction helpers, and raw pointer ABI implementation details private behind the planned Annotation Runtime.
- Separate exact reference-byte identity from strict parsed biological content; normalization must not conceal malformed controlled packs.
- Define shared native/WASM resource limits and stable typed limit/lifecycle failures before accepting untrusted package inputs.
- Keep repository-safe regression/conformance tests separate from controlled TRUST4 oracle qualification evidence.

### Validation Performed

- Executed the complete pinned `validate` task command set in declared dependency order: formatting, all-target checking, all-target tests, optimized native build, optimized `wasm32-unknown-unknown` library build, and native/WASM parity.
- Validation used Rust/Cargo 1.98.1 and the installed `wasm32-unknown-unknown` target. The Pixi environment installer was concurrently owned by another repository worktree, so the exact task commands were run directly rather than waiting on or terminating unrelated work. Node 24.19.0 ran the parity script; the manifest permits Node 24.x, while the current lock resolves 24.22.3.
- All 112 Rust tests passed: 92 library tests, 9 annotation-contract tests, 5 CLI tests, and 6 native C/WASM ABI tests; the two binary unit-test targets contain no tests.
- Native and WASM release builds passed. The WASM build emitted 80 inherited dead-code warnings from the native-only historical prototype surface; strict Clippy and warning cleanup remain outside this parity-sensitive change.
- Exact native/WASM result parity, canonical whitespace equivalence, normalized-empty-query rejection, and the deliberate one-field mutant gate passed with digest `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
- Reconfirmed the local integration source `integration/spec-1-cdr3po-1.0` at `ce8b55a6b1294a6a8aac0b54b9e29f055ca47fe1`, already an ancestor of this ticket branch. The GitHub remote currently advertises no branch refs, so there was no newer remote integration ref to merge.
