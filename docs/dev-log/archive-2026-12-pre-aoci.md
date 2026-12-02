# Development Notes

## December 1, 2026: Final 1.0.0 Candidate Source Qualification

### Scope

- Advanced the current Cargo, Pixi, npm, runtime metadata, reference manifest,
  browser lock template, package inventory, documentation examples, and
  current-version tests to the release identity `1.0.0`.
- Preserved every historical `0.2.0` candidate, receipt, report, browser
  binding, and qualification statement as immutable historical evidence. The
  consumed historical candidate SHA-256
  `42490fd14c79a425d02201984471b65746963f4214af69e72a5f1920e622fa5a`
  was neither rebuilt nor repacked.
- Added the final candidate preparation, four-surface/two-run qualification,
  independent Direct/Worker mutation gate, installed npm/Bun consumer checks,
  candidate-bound browser evidence, and unchanged-byte Distribution
  Qualification implementation.
- Rebuilt the generated WASM and JavaScript package graph with pinned Pixi
  tools. The current 951,053-byte WASM SHA-256 is
  `6e5771eecef095fbf50736119431d36107b0cae2fe32512a4741b8c24392e0ee`.

### Key Decisions

- Version or packed-source changes create a new candidate. Both exact inventory
  contracts pin the complete 41-file `1.0.0` package graph; the controlled
  stage additionally pins three validation-only helpers that cannot pack.
- Bounded HTTP asset loading treats `Content-Length` as a preflight hint only.
  Every response is consumed through `response.body`; no declared length can
  bypass the streamed byte ceiling. Overflow cancels the reader. The localhost
  browser server emits exact response lengths and runs fetch-completion checks.
- Browser installed-inventory validation receives version and identities from
  the explicit candidate binding. Historical ticket #19 browser contracts
  remain bound to their exact `0.2.0` candidate and are rejected as final #13
  or #14 input.
- The sealing tool permits one real `npm pack --json` invocation per
  content-keyed stage claim after the source is committed, clean, reviewed, and
  staged. Starting the process spends the claim even on failure or ambiguous
  exit. The tool retains exact stdout, checks one terminal JSON array, and
  rejects nonempty stderr on a successful exit. Preparation, qualification,
  and the npm/Bun/browser checks consume the sealed bytes unchanged.
- Candidate preparation builds the native CLI, Rust library and harness, and
  release WASM from the archived commit in a fresh Cargo target directory. The
  production build takes an absolute Pixi executable and uses the pinned
  environment without installing or resolving dependencies. The preparation
  contract and receipt bind the native/WASM build receipt; #13 rechecks all
  four artifacts before and after execution, and #14 independently verifies
  that the rebuilt WASM matches the packed bytes.
- Distribution Qualification may not rebuild or repack. It fails closed without
  an approved `cdr3po.controlled-storage-authorization/1`, re-attests the final
  #13 binding around each phase, retains stored candidate mode `0444`, and
  publishes no evidence root after a failed orchestration. Evidence freezing,
  immutable-mode verification, writable rollback, recursive removal, and stored
  candidate rollback use descriptor-anchored `O_NOFOLLOW` traversal. Path or
  symlink swaps fail closed without touching the substituted target.
- The terminal scans cover the report, summary, freeze record, post-freeze
  attestation, re-attestations, evidence inventory, final manifest, completion
  core, and their checksum sidecars. The earlier generated-evidence audit file
  is the sole exclusion because rescanning and rewriting that self-describing
  file would create a digest cycle.
- The acyclic terminal-evidence order is explicit. The immutable pre-freeze
  `cdr3po.distribution-qualification/1` report uses
  `DISTRIBUTION_CHECKS_PASSED_FREEZE_PENDING`; it records passing technical
  checks and the freeze plan without claiming a completed freeze. The later
  `cdr3po.distribution-completed-evidence/1` file is a completion core. Only the
  outer `cdr3po.distribution-terminal-evidence-envelope/1` is terminal
  authority; it uses `DISTRIBUTION_QUALIFIED_CONTROLLED_PUBLICATION_BLOCKED`
  after binding the completion core, evidence inventory, freeze record,
  post-freeze attestation, final artifact manifest, all three terminal leak
  audits, and every relevant checksum sidecar. It is reverified after promotion
  and again after immutable modes are applied.
- Authoritative candidate/distribution JSON, declarations, summaries, tar
  headers, traces, configuration, rights text, and checksum sidecars use fatal
  UTF-8 decoding. Malformed bytes cannot be normalized through replacement
  characters before validation.
- Distribution and browser subprocesses execute pinned Node, npm, Bun,
  TypeScript, Python, and Chrome files from descriptor-bound private paths below
  `/run/cdr3po-pinned`. Required runtime support trees are mounted read-only at
  matching private-relative locations; original executable and script paths are
  excluded from declared readable-path evidence. The browser Python relocation
  also maps Playwright's conda Node-driver lookup into the descriptor-bound Node
  file, while reported toolchain identities remain the canonical opened source
  identities.

### Validation Performed

- An earlier sequential `pixi run validate` passed on December 1, 2026 after the
  private-runtime hardening: Rust
  format/check/tests, architecture contracts, corpus/oracle/ambiguity replay
  tests, candidate preparation/qualification/surface-runner tests, Distribution
  Qualification tests, native/WASM builds and parity, compiled-WASM lifecycle,
  598 Direct/Worker package tests, exact package inventory, and local browser
  Worker smoke. The complete graph includes the exact 155-case production
  mutation-count guard and the then-current Distribution Qualification
  regressions. That run included the terminal-envelope,
  fatal-UTF-8, descriptor-swap, immutable verification, and rollback tests. The
  retained 161,321-byte, 2,561-line log is
  `/data/tmp/opencode/cdr3po-ticket13-final-source-validate-private-runtime-20261201.log`
  with SHA-256
  `8967e8d5b6271541ac979177e250d29b88842dd662944c69ac0e11dcc17e3846`.
- The generated package graph passes exact dry-run inventory with 39 packed
  files and 1,162,625 unpacked bytes. The package graph includes the
  951,053-byte WASM identified above and remains the source input to the one
  later controlled real pack operation.
- A manually archived synthetic browser probe, explicitly marked non-candidate
  and produced without `npm pack`, passed the complete candidate-bound browser
  workflow with lock-derived offline npm cache seeding, Vite build, real
  Playwright/Chrome smoke, 313 retained strace files, and zero confinement
  violations. The Playwright report SHA-256 is
  `867176cd5aac98dba686bc8f2ee140feb5d7def80904b03d79e005bd01d9ead4`;
  the browser-validation evidence SHA-256 is
  `4723d04c6d1932c9154e3688759d9cf2432c36c9de24c7614213b5a102000602`.
  Its minimal cache selected 21 lock/current-platform entries, copied 42
  integrity-verified files totaling 14,254,252 bytes, and has SHA-256
  `0985fc36b36389327950e05e0038e0ad60f6ba715060fb856f48910ae26b3004`.
  The probe candidate SHA-256
  `02ba5c70c838176a5ca804232181b6e4429ab2237c39b569d0702e7f8846e3b0`
  was unchanged before and after the run. This is source-validation evidence,
  not final candidate or Distribution Qualification evidence.
- After private-runtime hardening, a fresh no-pack synthetic browser probe passed
  again through offline npm install, Vite, Playwright 1.58.0, Python 3.14.4,
  Node 22.22.3, and Chrome 156.0.8078.47. All runtime `execve` evidence uses
  `/run/cdr3po-pinned` paths, including the Playwright Node driver and Chrome
  helper processes. The 314 retained trace files report zero confinement
  violations. The Playwright report SHA-256 is
  `f06a51ab455da7699fdf2b27ebea390b6eaa23af3d1e022eb924def0d64f1e5e`;
  browser-validation evidence SHA-256 is
  `8356c29bb38021c3d3f468cd64152bfa38cc20d28cb0de7798a91df0c29789ea`.
- The focused Distribution Qualification suite passes 55/55 after adding real
  descriptor-substitution and private-runtime probes. The browser setup/contract
  suite passes 16/16. The complete validation run above passed after an earlier
  harness-limited attempt was terminated at 120 seconds without a product-test
  failure.
- A subsequent frozen, offline `pixi run validate` passed on December 1, 2026
  with no environment install. This run covered 68 candidate-qualification
  fixture tests, 58 Distribution Qualification tests, and 598 Direct/Worker
  tests. Its read-only, 162,197-byte source-validation log is
  `cdr3po-ticket13-source-validate-20261201.8dHwyM.log`, SHA-256
  `912e112f4051b3869626f60c5ddce874aceb7cd753c053714a188647fac266d3`.
  This predates the final review fixes and does not qualify a packed candidate.
- No real `npm pack` was run during source validation. Controlled reference,
  corpus, oracle, candidate, sidecar, and qualification payloads were not added
  to Git or printed to logs.

### Invalidation Rules

- Any source, dependency, toolchain, reference/compression, manifest, notice,
  metadata, declaration, WASM, corpus, comparator, package inventory, browser
  harness, qualification logic, mutation set, or packed-byte change invalidates
  the final source freeze and requires a new clean commit, stage, real pack, and
  complete #13 qualification.
- Any final-candidate byte, receipt, stage, actual-pack JSON, #13 report/summary,
  consumer lock, browser contract/inventory, storage authorization, or #14
  evidence drift invalidates Distribution Qualification for that binding.
- Technical qualification never clears Written Redistribution Clarification or
  Component Rights Closure. External publication and distribution remain
  prohibited.

### Files to Check for Future Changes

- `Cargo.toml`, `Cargo.lock`, `pixi.toml`, `package.json`
- `npm/src/assets.ts`, `npm/src/metadata.ts`, Direct/Worker validation modules
- `qualification/candidate/`, `qualification/distribution/`
- `qualification/reference-packs/package-inventory.json`
- `qualification/reference-packs/packed-inventory.json`
- browser setup, serving, validation, and Playwright files

## November 28, 2026: Ticket #18 Request-Aware Annotation Record Validation

### Scope

- Added one production validator in `npm/src/record-validation.ts` and routed
  both Direct and Worker results through it before resolving public calls.
- Added a private Rust/WASM result-binding envelope carrying the engine,
  prepared-query length and digest, raw-request digest, normalized scope, and
  runtime-loaded raw-reference digest. Runtime creation separately returns an
  immutable Rust-authored validation contract for package, algorithm, policy,
  profile, reference, and TRUST4-baseline correlation. Per-result qualification
  stays Rust-authored and is correlated between the record and binding.
- Added independently executed synthetic Direct and Worker mutants covering
  record/result/provenance/AIRR/gene-call/junction/binding/warning families.

### Key Decisions

- Rust remains the sole owner of `iupac-query-preparation/1`. JavaScript checks
  only the Rust-produced prepared-query digest/length and hashes the raw request
  for correlation; it does not remove whitespace, map symbols, or reproduce the
  accepted alphabet or preparation policy.
- Runtime creation returns a Rust-authoritative validation contract with the
  private handle envelope. Direct binds every later private result envelope to
  that initialization identity, including decompressed custom gzip identity,
  without using JavaScript package metadata as a second policy authority. The
  contract also carries the exact Rust-authored qualification values for
  unspecified and verified-known scope, preventing coordinated record/binding
  qualification forgery without moving qualification policy into JavaScript.
- The initialization contract is also anchored to the selected package
  metadata and profile descriptor: package version, algorithm/source baseline,
  query-preparation policy, runtime-limit policy, selected profile revision,
  selected pack/raw digest, and selected TRUST4 baseline must match before the
  annotator becomes ready. Qualification values are accepted only from the
  Rust-authored initialization contract and correlated with each Rust-authored
  result binding; JavaScript does not reconstruct expected qualification
  reasons or evidence from package descriptors. Worker startup
  derives that identity independently through a validation-only host WASM
  instance over the same fixed asset locations. It never constructs or retains
  a second annotation runtime; the worker remains the sole owner of one Direct
  Annotator and one retained annotation context.
- For custom references, the validation-only host instance obtains the
  Rust-decoded raw-reference digest through a separate binding export before it
  accepts the runtime-validation contract. This prevents a coordinated forged
  validation contract and Worker initialization response from substituting a
  different custom-reference identity.
- Direct snapshots custom-reference bytes synchronously before its first
  asynchronous asset-resolution step and reuses that one owned copy for runtime
  creation and validation identity, so later caller mutation cannot change the
  initialized runtime.
- Direct contract failures expose only `{ path, category }`, throw
  `RESULT_CONTRACT_VIOLATION`, dispose all retained runtime state, and make the
  instance terminal. Worker converts the same malformed result to terminal
  `WORKER_PROTOCOL_ERROR`; the triggering, pending, and future requests share
  that same error object and preserve only the sanitized path/category detail.
- The validation-only host WASM instance has its own ready/terminated/disposed
  lifecycle. A trap or malformed Rust result contract terminalizes that
  instance; Worker retires both host validator and worker, preserving the
  triggering `RUNTIME_TERMINATED` error while pending/future work receives the
  shared terminal `WORKER_TERMINATED` error. The trapped instance is never
  invoked again.
- JavaScript error-envelope validation accepts every safe Rust detail key,
  including the `organism` field in locus-only `PROFILE_SCOPE_MISMATCH`
  failures, so Direct and Worker preserve Rust `code`, `operation`, and details
  instead of falling back to adapter errors.
- AIRR identities are empty or the exact Rust/TRUST4 fixed-two-decimal form.
  Nonempty values are bounded to 0.00–100.00. Coordinates are positive safe
  integers, inclusive, ordered, and bounded by the prepared query length.
  Warning strings use the closed public allowlist. These semantic invariants
  are enforced by the Rust checked-result contract; the shared JavaScript
  validator repeats their public-seam rejection without becoming an alternate
  authority.
- Closed JavaScript transport objects reject inherited properties, accessors,
  symbols, non-enumerable extras, missing fields, and enumerable extras. Arrays
  likewise require the exact dense own-data index set; JSON transport naturally
  produces enumerable own-data properties, while scripted Worker tests exercise
  hostile in-memory object descriptors directly.
- The bound result transport is paired with a second, take-once Rust/WASM
  binding export. Direct compares the envelope binding with that independently
  retained per-request binding before validating the record, so a coordinated
  record-plus-binding mutation cannot substitute a different prepared query.
  The Worker-owned Direct path carries only the accepted retained binding to
  the host protocol.
- Private Direct-to-Worker binding access is enabled only for the worker-owned
  Direct instance and transferred through module-private weak-map state; it is
  absent from the public `DirectAnnotator` type and returned object keys.
- Before a Worker request is posted, the host-side validator obtains a
  Rust-authored prepared-query attestation for that exact raw sequence. The host
  retains it by request ID and supplies the decoded Worker runtime contract for
  provenance validation while using its own WASM only for prepared-query,
  reference, and semantic attestations. Prepared-query-limit failure therefore
  produces zero annotation posts.
- Contract-diagnostic sanitization, result/runtime identity comparison, and
  Rust runtime-validation assembly each have one shared implementation. Direct,
  Worker, worker runtime, and validation-only creation call those shared seams
  rather than maintaining parallel field lists or policy-sensitive assembly.
- Rust record revalidation now receives the exact initialized
  `cdr3po.runtime-validation/1` contract and result-binding scope. It checks raw
  JSON object fields and scalar forms before typed deserialization, then binds
  package/algorithm/policy, custom or packed reference identity, profile,
  TRUST4 baseline, qualification branch, prepared-query length/digest, AIRR,
  warnings, flags, and coordinates to that authority. This preserves safe
  field-level diagnostics for malformed enums and required nullable fields.

### Validation Performed

- `pixi run package-build` succeeds and emits the shared validator module and
  declarations into `npm/dist`.
- Focused Direct and Worker mutation matrices execute every mutant as its own
  test, require terminal failure, and use repository-safe `ATGC`/synthetic
  records only. Worker settlement additionally proves triggering, pending, and
  future rejection ordering.
- Focused validation after the latest review fixes passes the complete Direct
  suite 338/338 and Worker suite 252/252 (590/590 package tests), runtime
  architecture 5/5, Rust WASM ABI 19/19, compiled WASM lifecycle 14/14, and the
  local browser Worker smoke. The
  semantic mutant families execute through the real Rust validator on Direct
  and through the real worker-owned Direct runtime where applicable. Public
  regressions also preserve Rust profile-scope details and prove a trapped host
  validator is never reused.
- Rust/WASM tests cover private bound transport, validation-only reference
  identity, and the guarantee that validation-only custom-reference inspection
  leaves the retained-runtime count unchanged. Public Worker construction now
  also measures zero caller-thread runtime creations and exactly one
  worker-owned retained Direct runtime. Architecture checks remain limited to
  stable adapter/runtime ownership and JavaScript query-policy boundaries.
- The closing source-tree dry-run inventory passes at 39 files and 1,160,520
  unpacked bytes. Both controlled inventory contracts pin 41 packed paths,
  including the two controlled reference sidecars that remain absent from the
  source tree, and the stage contract additionally pins three staging-only
  helpers.
- Final sequential `pixi run validate` passed on November 28, 2026 after the
  adversarial review corrections. Its retained log is
  `/data/tmp/opencode/ticket18-validate-final-source-20261128-v2.log`, 153,060
  bytes and 2,466 lines, SHA-256
  `2bbc106a0a26c13a1203de0cc752457f0918e461337be40d42ab496ac72feb80`.
  The gate includes all 60 candidate-qualification mutation tests, all four
  candidate surface-runner tests, 590 package tests, 14 compiled-WASM lifecycle
  tests, exact package inventory, and real browser Worker smoke.
- No real `npm pack` command was run; inventory validation used only
  `npm pack --dry-run --json --ignore-scripts`. No controlled candidate,
  reference sidecar, corpus row, oracle output, sequence, or qualification
  payload was added or logged.
- Final-tree validation exposed a pre-existing browser-smoke cleanup race: when
  Chrome had already exited, cleanup subscribed to a past `exit` event and could
  wait indefinitely after a successful smoke. Cleanup now observes the child
  state before signaling, subscribes before each bounded wait, escalates only
  for a still-live child, and awaits localhost-server closure. A fake-Chrome
  regression proves an already-exited child cannot hang validation.

### Files to Check for Future Changes

- `src/runtime.rs`, `src/wasm.rs`
- `npm/src/record-validation.ts`, `npm/src/direct.ts`, `npm/src/worker.ts`
- `npm/src/worker-runtime.ts`, `npm/src/worker-protocol.ts`
- `tests/support/annotation_record_mutants.mjs`
- `tests/direct_package.test.mjs`, `tests/worker_package.test.mjs`
- `qualification/reference-packs/package-inventory.json`
- `qualification/reference-packs/packed-inventory.json`

## November 28, 2026: Ticket #19 Review-Gap Replacement

### Scope

- Corrected `QueryPreparationPolicyId` Serde identity to the exact public value
  `iupac-query-preparation/1`; the incidental kebab-case spelling is rejected.
- Added one validated `cdr3po.reverse-result-unavailability/1` object to the
  controlled ambiguity contract, oracle evidence, candidate preparation,
  qualification report, and human summary.
- Invalidated the November 27 candidate/source binding and began one complete
  replacement `0.2.0` candidate cycle. The historical tarball and dependent
  evidence remain immutable records for their exact pre-correction source only.

### Key Decisions

- The ticket #13 Serde deferral was stale. Policy identity is a public typed
  contract, so serialization and deserialization now use only the slash spelling
  before the replacement candidate is sealed.
- Two controlled searches checked 600 default-invocation and 600
  `--needReverseComplement` original/reverse-complement inputs. Both found zero
  `rev_comp=T` results. Qualification therefore retains only
  `forward-result` coverage and binds the search evidence rather than claiming
  unsupported reverse-result or reverse-oriented behavior.
- Controlled ambiguity contract v9 is 13,064 bytes with SHA-256
  `66c050ec68833d73a201a837c19a7d0b08d9113990470c3798b2d710b98ba196`.
  Oracle evidence v10 is 143,263 bytes with SHA-256
  `b4130988c142a6e6ea91ae210574b4866be09a5dd3f7095c7afa0e79132944d1`;
  its deterministic 264-row aggregate remains
  `bc3c7932bad4fee30f7739c7db47c20c1d66b2d16aafa471e4ad780cacfe0bb9`.
- The reverse-result searches cover 1,200 inputs total. Their cases identity is
  SHA-256
  `be0f74f1e9a5bb7af08e1816f2339c71fa881d4b3c14bf25053f77098140caee`.
- A clean rebuild produced the same 672,290-byte package WASM SHA-256
  `d9a698e3cc71efd247b4e112d9840ae04104981c38970b3be2027a45d1b5126b`;
  the policy enum's derived Serde implementation is exercised by Rust callers
  but is not retained in the exported WASM graph. Inventory bytes therefore do
  not change, while the corrected Rust source still requires a new source
  binding and complete four-surface qualification.

### Candidate and Evidence State

- Replacement source was committed before packing as
  `6a4aad7b7cdc347d158f514c9b0d729e76a89105` with tree
  `6ac9c1b43b09970bdc19d6c332ee24170ab6ddcf`. The complete pre-pack
  validation log is 96,164 bytes with SHA-256
  `e9ec245b2bb2923ecf931ac72286f872b64fd6544d0993083d863b1ef90b0742`.
- Controlled staging bound 35 packed files and three staging-only gates. The
  7,514-byte stage receipt has SHA-256
  `7edfcaaa76774b3310c74ef1aaaccacf343ea8860ff5ecc7839ab53a767ab7c5`.
  One first prepack attempt failed before creating an artifact because its
  minimal environment omitted `CONDA_PREFIX`; exactly one later successful real
  `npm pack --json` created the replacement candidate.
- The sealed replacement tarball is 339,211 bytes with SHA-256
  `42490fd14c79a425d02201984471b65746963f4214af69e72a5f1920e622fa5a`.
  Its directory is mode `0555`, the sole tarball is mode `0444`, and exact
  35-file unpacked inventory plus clean npm and Bun consumers passed. The npm
  and Bun logs have SHA-256
  `19faf4b8b95773ca76ffeafe71c3701dbc45f6822e262479116d6946b5d0bc7c`
  and
  `c284227ba38b63a0740988426fbdf442e326b73b791d665b844c88384ca2a775`.
- The final 8,137-byte candidate receipt has SHA-256
  `342fb3064777a61e4d586dd3dd2c01002939d5fcc902e583805f05d7f259e2f5`.
  Browser inventory now binds candidate bytes, this receipt, and the replacement
  source commit/tree, which distinguishes the corrected source chain despite
  byte-identical package content.
- A provisional-receipt localhost pass established browser evidence with zero
  failed requests, page errors, external URLs, or warning/error console
  messages. The first final-receipt pass then observed one intermittent Chrome
  `ERR_ABORTED` for the intentionally corrupted reference request after the app
  reached its passing state. A fresh final-receipt workspace passed cleanly;
  its 1,951-byte log has SHA-256
  `a778e652da1adef6d87a4159a819dce2a7fcc214715a590134c8b807e636238c`,
  its machine evidence has SHA-256
  `aa1d82a6af2f42a2186798ea747c4b1750f4e52d44646f270f0644867cf8186b`,
  and its Playwright report has SHA-256
  `ae1aa2f5c18d253fc1b05c2007d8fb22bd359f0b27a83e7d4d862489c8a3779e`.
  Candidate and receipt hashes were unchanged before and after every browser
  attempt.
- Exact-candidate preparation against fixed integration checkpoint
  `a4ba95c2bca90a5ca5bc02eebf46de61e2521788` passed with replacement source
  `6a4aad7b7cdc347d158f514c9b0d729e76a89105` as an ancestor, all eight
  package-source checks and three build-metadata checks passing, and zero
  qualification-relevant drift, unexpected integration paths, or
  packaging/tooling-only drift. The first invocation failed before output
  publication because the ignored worktree environment lacked the expected
  `.pixi/bin/pixi` launcher; an exact local copy of the installed Pixi `0.77.1`
  executable was measured by the successful build receipt. No candidate byte
  changed. The 6,790-byte preparation receipt has SHA-256
  `a3c87a163da7acc60a973d956f38a5881fccd0b00ca65b94850f45493a8f3d8a`;
  the 51,931-byte qualification contract has SHA-256
  `08dffcbeae6dc295cc8ef5bc9eecf39f235e49ef0e002f2ca12f04be500032b2`;
  and the 4,043-byte native build receipt has SHA-256
  `d5caf5d7a686928e2819177b9b72234615a86d1c5bdeb9451cca5de90b1d9782`.
- Exact-candidate qualification passed with status
  `QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED`. The 264-row ambiguity suite and
  300-row ACGT regression each ran twice across Rust library, native CLI,
  sealed Direct, and sealed Worker surfaces. All 564 rows and 90,240 frozen
  field comparisons had zero mismatches, known warnings, unknown warnings,
  lifecycle residue, or nondeterminism; complete records and provenance were
  byte-identical across targets. The 173,272-byte controlled report has SHA-256
  `a234a70f02aa56ef6a127b4bad04e6cbc4b308a519d3998b780cd97ddf86f517`;
  its 29,406-byte human summary has SHA-256
  `e761362a2ddcbf687cee1bb6f309096ea49c156422ed4fc378c3471626313cf1`.
  Candidate SHA-256 and final receipt SHA-256 remained unchanged before and
  after preparation and qualification.
- The first complete final-validation attempt exposed a test-fixture defect
  under host pressure: unchecked `git` subprocess failures could yield empty
  fixture commit identities, causing 26 mutation tests to fail before reaching
  their intended assertions. Fixture Git setup now fails immediately on spawn
  error, signal termination, or nonzero exit before consuming stdout. The
  corrected 60-test qualification-gate suite passed in two isolated runs; their
  logs have SHA-256
  `5b42199094da3808ad1e1a83590964b958623d7dc0e7f56116f0298e4d34705b`
  and `2ecf7a849cd442c61cd805104a1219609a26cd394f8aa854c43f6fc380b3c550`.
- Final-validation attempts v1 and v2 were environmental diagnostics rather
  than acceptance evidence. V1 exposed the unchecked fixture-Git failure and
  has log SHA-256
  `ad8ae77dc722f999995c56e58734fbaed5b838535ee1d299024f0cbee05338f1`.
  V2 then encountered repeated host-filesystem `ENOSPC` failures and a
  kernel-terminated Chrome process, ending with exit 143; its log SHA-256 is
  `8b9f00e5e194a782e5e2803e4016fea65f0ac258d5f9ff767867eb2bd853d64e`.
  A v3 invocation was terminated by an accidental one-second harness timeout
  during `cargo check` and is not qualification evidence.
- The authoritative final validation ran sequentially with an isolated
  controlled temporary root, `CARGO_BUILD_JOBS=2`, and
  `RAYON_NUM_THREADS=2`. All 20 Pixi gates exited zero: formatting, all-target
  checks and tests, architecture and runtime contracts, browser contracts,
  corpus/oracle/ambiguity replay, native build and candidate preparation,
  all 60 qualification mutations, all four candidate surface runners, all 41
  reference/package tests, native and WASM release builds, native/WASM parity,
  all 14 compiled-WASM lifecycle tests, exact package inventory, and real
  Chrome Worker smoke. The 89,053-byte, 1,858-line v4 log has SHA-256
  `46855e44d376e0db3305d2383e5d1fbc849e0591ef510750122ab51935a0b0f5`.
- All candidate, receipt, consumer, browser, preparation, and qualification
  evidence remains under controlled storage and outside Git.
- Publication, upload, external hosting, redistribution, push, merge, and issue
  closure remain unauthorized.

## November 27, 2026: Ticket #19 IUPAC Query Preparation (Historical Pre-Review Candidate)

The candidate and evidence in this section predate the exact Serde correction
above. They remain immutable historical evidence but do not satisfy final ticket
#19 acceptance.

### Scope

- Replaced the active collapse-to-`N` query boundary with the versioned
  `iupac-query-preparation/1` policy across Rust, CLI, native ABI, compiled
  WASM, Direct, Worker, diagnostics, result validation, provenance, and package
  metadata.
- Reconciled ambiguity-sensitive helpers with pinned TRUST4 `v1.1.10` source
  behavior and added repository-safe shared public-surface cases.

### Key Decisions

- The prepared alphabet is exactly uppercase `ACGTRYSWKMBDHVN`. Exact
  ECMAScript whitespace is removed; every other non-whitespace Unicode scalar
  maps one-for-one to `N`; formatting-only input remains `QUERY_REQUIRED`.
- `legacy-query-preparation/1` remains the immutable historical revision-1
  identity. Human, Mouse, and repository-test profiles bind revision 2 to
  `iupac-query-preparation/1`; no caller-selectable policy switch was added.
- `PreparedQuery` is produced once by the runtime and is the value used for
  execution, validation, provenance, prototype diagnostics, and diagnostic
  batches. Active and prototype paths no longer perform a second query
  normalization pass.
- Preserved ambiguity symbols do not gain generic IUPAC set, wildcard, or
  complement semantics. Literal `N` remains the only global-alignment wildcard
  and k-mer invalidator. Other ambiguity symbols use pinned numeric/k-mer,
  exact-comparison, contig, D-gene, complete-VDJ, translation, and diagnostic
  weighting behavior.
- Reverse-complement ambiguity uses a private zero-byte representation matching
  pinned zero-filled `numToNuc` behavior without exposing NUL-containing public
  Rust strings.

### Important Behavior Rules

- Raw length-bearing transport remains capped at 4,096 complete UTF-8 bytes;
  prepared queries remain capped at 1,024 bytes. Rust solely decides formatting
  removal, symbol preservation/mapping, and prepared length.
- Public success results preserve the prepared value in `airr.sequence` and
  `queryLength`. The checked result contract validates against that exact value.
- Local alignment and extension/anchor comparisons remain exact for
  `RYSWKMBDHV`; no ambiguity symbol inherits literal-`N` guards.
- The 300-row historical corpus is `ACGT`-only. Its prior report does not
  qualify the new policy; replacement ambiguity evidence and a fresh `ACGT`
  regression must be bound to exact replacement candidate bytes.
- Candidate qualification records exact Direct/Worker execution against sealed
  bytes, but does not call that result Distribution Qualification. Clean npm,
  Bun, and localhost-browser consumer validation establishes the separate
  distribution gate.
- Candidate source reconciliation treats file allowlist entries as exact paths,
  directory entries as slash-bounded prefixes, and validates both sides of
  rename/copy records. Packaging/tooling metadata is reported as changed only
  when the integration diff actually contains that path.
- Ambiguity-oracle child stdout/stderr is written to approved controlled staging
  before status/content validation. Public failures contain only status and
  digests; failed staging remains controlled for diagnosis and never copies raw
  child text into repository-safe logs.
- ADR 0006 records the durable query-preparation decision, revision-2 profile
  binding, controlled forward-result evidence scope, invalidation rules, and the
  explicitly unqualified reverse-result, reverse-oriented, Mouse-ambiguity, and
  IGK/IGL-ambiguity boundaries.

### Validation Performed

- Focused Rust library tests pass for policy preparation, single preparation,
  numeric/k-mer mapping, reverse complement, global/local alignment, exact
  extension/anchor comparison, contig splitting, D/complete-VDJ guards, low
  complexity, translation, and diagnostic weighting.
- Shared repository-safe preparation cases cover canonical/lowercase bases,
  uppercase/lowercase ambiguity classes, the mixed supported alphabet,
  unsupported ASCII and non-ASCII scalars, every ECMAScript whitespace class,
  a non-ECMAScript separator, formatting-only input, repeated calls, and
  cleanup across Rust, CLI, native one-shot/retained ABI, compiled WASM,
  Direct, and real Worker seams.
- The nested no-default-feature CLI regression build is serialized with
  `CARGO_BUILD_JOBS=1`; this keeps its isolated target from failing under host
  temporary-space pressure without changing the binary or test contract.
- Final post-review source validation passed in the pinned environment before
  candidate sealing: 150 library tests, 36 contract tests, 30 CLI tests, eight
  comparator tests, 21 ABI tests, 15 retained-runtime tests, all repository-safe
  Node qualification/oracle tests, native and WASM builds/parity/lifecycle, 68
  package tests, exact inventory, and browser Worker smoke. The retained log is
  92,142 bytes with SHA-256
  `19502f4011102a442bfb44902ef5e2e15fc66f5c36b9bd89292f6a000c1ea850`.
- The first committed sealing attempt at `6993368` failed closed before staging
  or any real `npm pack`: both controlled inventory contracts still pinned WASM
  SHA-256 `309d074d...`, while a clean pinned rebuild deterministically produced
  672,290-byte SHA-256 `d9a698e3...`. Both contracts now bind that actual output,
  and the package-stage contract also binds the changed packed-inventory digest.
  Replacement source validation passed the same complete graph; its retained
  92,148-byte log has SHA-256
  `fb1190f6036606f8100f27536bc80b9cb4b21d5331918d665bf886d8c1ff3a60`.
- The now-superseded source `1006e78` produced one immutable 339,211-byte candidate
  with SHA-256
  `42490fd14c79a425d02201984471b65746963f4214af69e72a5f1920e622fa5a`.
  One earlier invocation failed in `prepack` before creating any artifact because
  its clean Pixi `PATH` omitted `sh`; the successful invocation added only the
  pinned environment plus `/usr/bin:/bin`. Exact unpacked inventory and clean npm
  and Bun consumers passed without changing the tarball bytes.
- Exact native preparation then exposed a qualification-only harness defect:
  successful pinned Cargo and rustc builds emit ordinary progress and warnings
  on stderr, while `build-native.mjs` required empty stderr. The builder now
  permits stderr only for successful Cargo/rustc build invocations; version and
  other qualification subprocesses retain the empty-stderr rule. Source
  reconciliation explicitly permits this builder and its regression test as
  native diagnostic-only integration changes, so the sealed package remains
  valid only when reconciliation proves zero package or qualified-engine drift.
  The complete pinned validation graph then passed; its retained 92,239-byte
  log has SHA-256
  `7d884d1b4808c46132e7f1e545f6da5ea3a4f357741e57deb013208e69f58c96`.
- The historical repository-safe browser candidate contract and 35-file
  installed-package inventory bound that pre-correction `0.2.0` tarball. A localhost
  validation pass first established the browser evidence needed to finalize the
  controlled candidate receipt; the final receipt is 8,097 bytes with SHA-256
  `38549335e87ade0df66f20ebddab5eda215e415e13b5303cb8d26613afc7c81b`.
  A fresh validation against that final receipt then passed with candidate
  SHA-256 unchanged before and after, zero failed requests, page errors,
  external URLs, or console warnings/errors. The final 1,560-byte validation log
  and machine summary both have SHA-256
  `f773880709b382870b4b08fa64426a675229be1733428874245cb17034c0b7c8`;
  the Playwright report has SHA-256
  `70fc13aec159aafd6cd752556909f9d0c26f43aced7362af9b083d7e1764f7d0`,
  and the screenshot has SHA-256
  `1e8f354fd680fe1b05f966c59ddd7cd964d1834dd110f495fbeb256693b84517`.
  The complete pinned source-validation graph also passed after the tracked
  binding replacement; its retained 92,325-byte log has SHA-256
  `b646ca98f59172df7b4961f5512e8d5fb0933132d29972e9f18d0fffb98ebb58`.
- Historical exact-candidate preparation against integration commit
  `466a3772ca532ac354b26aa87eb490b526389885` passed with sealed source commit
  `1006e78112cb31fba8f4fcb72daf0a4a4f11b17c` as an ancestor and zero package,
  qualified-engine, or unexpected integration drift. The 7,028-byte preparation
  receipt has SHA-256
  `96f3e2ff1ba9bb150899e36f3328a5a02a02b359c5795a9a5a20b72797272013`;
  the 49,194-byte dual-suite qualification contract has SHA-256
  `9b266a2ead3f5de15e269fd20ac8527211c504f252d9d755a4730b48be629aa6`.
  Candidate SHA-256 remained
  `42490fd14c79a425d02201984471b65746963f4214af69e72a5f1920e622fa5a`
  before and after preparation.
- Historical exact-candidate qualification then passed across retained Rust library,
  native CLI, sealed Direct, and sealed Worker surfaces. Each surface ran twice;
  complete records and provenance were byte-identical across targets and runs.
  The ambiguity suite covered 264 rows and 42,240 exact 20-field comparisons;
  the fresh `ACGT` regression covered 300 rows and 48,000 comparisons. Across
  both suites, all 564 rows and 90,240 field comparisons had zero mismatches,
  known warnings, unknown warnings, or nondeterminism. Candidate SHA-256 remained
  unchanged before and after qualification. The 167,932-byte controlled report
  has SHA-256
  `e8832c5881e36b01a2e40e880bd5f319be069fd92d603f655da9b1c0b3b01408`;
  its 28,331-byte repository-safe summary identity is
  `af3a70914665a96aaefa741c434a06ef286bf8f8098647221864157f5feaa2be`.
  Qualification status is `QUALIFIED_LOCAL_BYTES_PUBLICATION_BLOCKED`;
  redistribution and publication remain unauthorized.
- The controlled ambiguity workflow uses a separate replay/contract rather than
  changing the frozen 300-row oracle replay. Its production contract requires
  264 rows in 88 complete control triplets: every one of the 11 supported
  ambiguity codes at each of eight placement classes, with raw-code,
  explicit-`N`, and unchanged-source controls. It is Human IGH and
  forward-result-only, accepts and attests only the Human reference, and
  reproduces the historical
  `natural-v1-human-igh-001` index-250 probe. That first evidence revision did
  not bind the later reverse-result source search; reverse-result ambiguity,
  reverse-oriented inputs, Mouse ambiguity, and IGK/IGL ambiguity remained
  explicitly outside its qualification scope.
- The accepted 264-row corpus was regenerated independently twice with
  byte-identical identity, manifest, and FASTA bytes. Pinned TRUST4 replay then
  produced byte-identical aggregate, command-index, row-index, stderr-index,
  and canonical-evidence bytes across both internal runs and both independent
  corpus roots, with zero unknown warnings. The repository-safe ambiguity
  contract records only the controlled contract, corpus, and evidence
  identities; upstream oracle evidence remains distinct from exact-candidate
  cdr3po parity.
- The final replacement workflow supersedes those first controlled identities.
  Current repository-safe identities are controlled contract
  `66c050ec68833d73a201a837c19a7d0b08d9113990470c3798b2d710b98ba196`,
  corpus identity
  `6720da1469919919ed0a45bbb36f853550dac7729ab79a0fca660561884f20d9`,
  corpus manifest
  `c786b112134bde7903864415094aaeee8223da9e1ea55ec7e09c5927815bad03`,
  deterministic aggregate
  `bc3c7932bad4fee30f7739c7db47c20c1d66b2d16aafa471e4ad780cacfe0bb9`,
  and evidence manifest
  `b4130988c142a6e6ea91ae210574b4866be09a5dd3f7095c7afa0e79132944d1`.
  The replay-source identity is
  `771ad112c70f1db03f9ac5ae06c3c1a9ac2035b27e0869a944d9618c446bbd1c`.
  The reverse-result search cases identity is
  `be0f74f1e9a5bb7af08e1816f2339c71fa881d4b3c14bf25053f77098140caee`;
  two searches checked 1,200 inputs and found zero reverse results.
- Post-qualification review added repository-safe coverage without rebuilding or
  repacking the sealed candidate. The shared four-case query-limit matrix now
  runs by ID through compiled bounded and retained WASM, Direct, and real Worker
  seams; the deprecated compiled NUL-terminated WASM export covers representable
  preparation cases, complete success/error responses, repeated allocation/free,
  and first-NUL behavior. Its raw transport ceiling remains unprovable by design
  because that legacy export must scan foreign memory before it knows a length.
- The controlled browser Pixi task now declares four required arguments and the
  browser documentation supplies candidate, receipt, workspace, and query-root
  paths explicitly. A bare invocation fails before the validation runner rather
  than selecting historical controlled inputs.
- Successful qualification Cargo/rustc stderr is now decoded as fatal UTF-8,
  classified to ordinary build progress/warning lines, and cryptographically
  bound in `build-receipt.json` by SHA-256, byte count, and line count. Unknown
  diagnostics fail with redacted public text and no receipt; all other
  qualification subprocesses continue to require empty stderr.
- Final review rejected the Serde deferral. `QueryPreparationPolicyId` now
  serializes and deserializes only as `iupac-query-preparation/1`; the incidental
  spelling `iupac-query-preparation-v1` is rejected. A clean rebuild reproduced
  the same 672,290-byte package WASM SHA-256
  `d9a698e3cc71efd247b4e112d9840ae04104981c38970b3be2027a45d1b5126b`,
  but the corrected Rust source invalidates the historical source binding and
  requires one replacement candidate plus complete evidence.
- Final source validation passed at integration checkpoint
  `5ec5bdd711ae0b4fdab54b36c6e3683761e83406`: `pixi run validate` completed
  the complete Rust, architecture, corpus/oracle replay, qualification mutation,
  package, compiled-WASM, Direct, Worker, inventory, and local browser-smoke
  graph. No real `npm pack` was invoked.
- Exact repreparation against that checkpoint retained candidate SHA-256
  `42490fd14c79a425d02201984471b65746963f4214af69e72a5f1920e622fa5a`,
  found zero qualification-relevant or unexpected integration drift, and
  recorded only `pixi.toml` as qualification-equivalent packaging/tooling
  metadata. Preparation receipt SHA-256 is
  `512b693fff26489038cd14c3eb6323b2f8f308b6252245ce8bdc22b645e0fd89`;
  qualification contract SHA-256 is
  `fe4f2fb3d6f1ed93f1514e43f3836cd6dfcb4650dacadf38140d962112e45b48`;
  native build receipt SHA-256 is
  `3fed79d890157ba11838a9c8e05cd7a3cb51490f20b1bf75e29a37254a61ad6c`.
  The build receipt binds 1,563 bytes/48 lines of classified Cargo diagnostics
  at SHA-256
  `46f050ba759c6397a2a9905736f6524d48eb389c3083b0ba71acd9dc89880bc3`
  and empty rustc diagnostics.
- Requalification against the new contract again passed 564 suite rows, two
  runs, four surfaces, and 90,240 exact field comparisons with zero mismatches,
  known warnings, unknown warnings, or nondeterminism. Complete records and
  provenance remained byte-identical. The controlled report SHA-256 is
  `fbe011f8f14ee573a7556d68858c92a64b94fcc56f60308e5b52d76140b5da40`;
  repository-safe summary SHA-256 is
  `25930cd2d7b42ebc1b586b3a2d0cb8b6c4275c782a57da591438a5ae457a575a`.
- The explicit four-argument Pixi browser phase passed against the unchanged
  tarball and confirmed identical candidate SHA-256 before/after. Its public log
  SHA-256 is
  `fc900dc0eb5950cd395732a73e6a12724d93d7127838c48993a3792e11554290`;
  the Playwright report SHA-256 is
  `1ccfc3f5e2fbde5898b36855cc7d9b777ecebfade05dc6612b92902b1500da44`.
  Existing clean npm and Bun consumer logs remain bound to the same candidate
  with SHA-256
  `2ced18356be0726e15a3f80e124a4a998d151c08965b5633bb32482f2405df1a`
  and
  `cd3f9ed23f1eaab7429d36c13cb0d3c38db864fd9d0358422812c428d24fd21b`.
- Final pre-close `pixi run validate` passed the complete pinned graph:
  150 library tests, 37 contract tests, 30 CLI tests, eight comparator tests, 21
  ABI tests, 15 retained-runtime tests, 58 independent candidate-qualification
  mutation tests, eight surface-runner tests, 41 reference/package tests, 14
  compiled retained-WASM lifecycle tests, 70 Direct/Worker package tests,
  native/WASM parity, exact package inventory, and local browser Worker smoke.
  The 93,158-byte retained log has SHA-256
  `af7c79e511c06593ac5fa46d84ebc4b548744a1900c388253cddadbf79450e7b`.
  Candidate and generated WASM SHA-256 values remained unchanged.
- Final Spec review raised, then withdrew, a proposed compound-invalid
  precedence requirement for an oversized query carrying known mismatched scope.
  The approved order applies inside query preparation: `prepare_iupac_query`
  checks the 4,096-byte raw UTF-8 limit before allocating or iterating the
  prepared value. Length-bearing WASM checks before foreign-memory dereference,
  and Direct/Worker check before allocation, object projection, or posting. The
  Rust scope value is an already-decoded `Copy` enum, and the approved shared
  matrix defines single-fault limit cases rather than an oversized-plus-scope
  precedence contract. No product or sealed-candidate byte changed.

### Invalidation and Release State

- The prior `0.1.0` candidate SHA-256
  `60669f7a37f864942af915b0dced1a18fe1f64c7dda7274923b1b94522994d0a`,
  its receipt/inventories, and its profile-revision-1 qualification remain
  historical evidence only and cannot qualify ticket #19 bytes.
- Replacement inventory and browser identities were generated from the exact
  committed source and bind the final controlled receipt. External publication
  and redistribution remain blocked independently by Written Redistribution
  Clarification and Component Rights Closure.

### Files to Check for Future Changes

- `src/runtime.rs`, `src/contract.rs`, `src/lib.rs`, `src/trust4/`, and
  `src/wasm.rs` own preparation, execution, validation, pinned helper behavior,
  provenance, and low-level metadata.
- `tests/support/query_preparation_cases.*` is the shared repository-safe case
  source for Rust and JavaScript public seams.
- `qualification/candidate/` owns exact-candidate preparation and controlled
  four-surface qualification; its contracts must remain policy/profile-aware.
- `docs/compatibility-profiles.md`, `docs/adapted-baseline-review.md`, and
  `TRUST4_PORT.md` define the public claim boundary and source mapping; ADR 0006
  records the durable policy and qualification-scope decision.

## November 27, 2026: Ticket #16 Adapter Limit Follow-up

### Scope

- Corrected two late adapter defects in the merged #16 implementation before
  resuming Query Preparation Policy work in #19.
- Kept the 4,096-byte raw UTF-8 transport ceiling in JavaScript while restoring
  Rust as the sole owner of ECMAScript-whitespace removal and the 1,024-byte
  prepared-query ceiling.

### Key Decisions

- `npm/src/query-transport.ts` is the shared Direct/Worker raw-transport helper.
  It scans the complete JavaScript string without allocating an encoded copy,
  then reports the full UTF-8 byte length in `details.actual`; it never stops at
  the first overflowing byte.
- Direct runs that helper before `TextEncoder.encode()` and WASM allocation.
  Worker runs it before pending-capacity admission and `postMessage`, preserving
  raw transport rejection independently of queue saturation.
- Direct and Worker no longer count prepared bytes or reproduce the
  ECMAScript-whitespace table. Oversized prepared queries reach the retained
  Rust Annotation Runtime and preserve its typed `query_bytes` error contract.
- Direct and Worker share one request projection before transport. Worker posts
  only `{ sequence, scope }`, and the nested scope is reconstructed from its
  declared discriminant fields after validating their primitive values.
  Undeclared or invalid caller properties therefore cannot create an unbounded
  structured-clone surface or make Worker diverge from Direct. Raw transport
  validation uses the sequence before reading nested scope, preserving limit-
  error precedence for hostile scope getters.
- The emitted helper is a private package module required by the Direct/Worker
  graph. Exact package inventories include both transport/request helper
  JavaScript and declarations without adding public exports.
- Retained-runtime creation prepares fallible handle output before registry
  insertion. Output-allocation failure returns a typed resource error without
  leaking an unreachable live runtime.
- Final adversarial review found that the first implementation still converted
  a spare-capacity `Vec<u8>` into `CString`; Rust 1.98.1 implements that
  conversion through `Vec::into_boxed_slice()`, which performs an infallible
  shrink `realloc` after the checked reservation. A counting-allocator probe
  reproduced one hidden reallocation for the short handle `1`, and a second-
  allocation injection regression failed before the correction. Runtime handle
  output now reserves an exact NUL-included boxed byte slice through the checked
  allocation seam, copies the prepared JSON into it, and commits the handle only
  after both output allocations have succeeded. Both first- and second-
  allocation failures are typed, atomic, and retryable.
- Comparator diagnostic batch admission occurs inside AIRR parsing immediately
  after header validation and row counting, before `Vec<OracleRow>` or
  identifier-set reservation and before any row-field copying. The 2,048-row
  ceiling therefore applies identically to Trust4Port and prototype diagnostic
  modes without constraining singleton oracle comparison. AIRR and
  singleton-query evidence streams each have exact and +1 tests at the
  independent 16 MiB transport ceiling.

### Validation Performed

- TDD regression coverage retains exact and `+1` raw-query boundaries and adds
  5,000-byte queries so an early-overflow implementation returning `4,097`
  cannot pass.
- Direct coverage verifies rejection before WASM allocation; Worker coverage
  verifies rejection before posting and while pending capacity is already full.
- Public-seam tests verify prepared-query errors originate from the runtime, and
  an architecture test prevents JavaScript adapters from regaining prepared-
  query or ECMAScript-whitespace policy. Projection tests reject non-primitive
  scope fields before posting and verify oversized queries fail before nested
  scope traversal.
- Final Standards review removed the architecture test's assertions on private
  Rust helper names; adapter ownership remains enforced through public behavior
  and by proving the JavaScript sources do not implement prepared-query policy.
- The same review exposed an overbroad sentence in the candidate-handling guide.
  The guide now matches the established source-reconciliation contract: packed
  or qualification-relevant source/toolchain/input drift invalidates a candidate;
  repository governance, browser harness, and native diagnostic-only changes may
  retain immutable candidate bytes only when reconciliation proves no qualified
  annotation or package path changed.
- Allocation-failure injection verifies retained-runtime creation remains
  atomic and retryable; process tests verify prototype batch rejection and both
  comparator evidence transports at exact/+1 boundaries.
- Final `pixi run validate` passed 225 Rust tests (136 library, 31 contract, 26
  CLI, 8 comparator-process, 13 ABI, and 11 retained-runtime), 62 package tests,
  native/WASM parity, compiled-WASM lifecycle, package inventory, and local
  browser Worker smoke. The retained log is
  `/data/tmp/opencode/cdr3po-ticket16-followup-final-source-validate-20261127-v3.log`
  with SHA-256
  `277492169a901afeb349d7191ea97270d46a731fb5600d1224c86762a9902952`.
- Independent Spec review found that the diagnostic row limit still occurred
  after complete AIRR row and identifier allocation. A focused allocation-
  injection regression first failed with resource `comparator_airr_rows`, then
  passed with resource `diagnostic_batch_size` after moving mode-aware admission
  to the parser's preallocation boundary. All 20 comparator unit tests and all
  eight comparator process tests pass; the process suite still proves singleton
  mode accepts more than 2,048 AIRR rows without the diagnostic limit.
- Post-review `pixi run validate` passed 226 Rust tests (137 library, 31
  contract, 26 CLI, 8 comparator-process, 13 ABI, and 11 retained-runtime), 62
  package tests, architecture checks, native/WASM parity, compiled-WASM
  lifecycle, package inventory, and local browser Worker smoke. The retained
  log is
  `/data/tmp/opencode/cdr3po-ticket16-post-review-fix-validate-20261127.log`
  with SHA-256
  `194807f33bd460e9c3cca86a2d135877b897b0c315a457ca9554d217d42b85a1`.

### Candidate Invalidation

- The historical #16 candidate from source `1baf66b` remains immutable evidence
  for its own bytes but is superseded by these adapter source changes.
- The replacement candidate from source `2e61a45` is also invalidated after the
  final retained-output review found the hidden `CString` shrink allocation in
  its packed WASM source. Its tarball, receipt, 24,000-comparison qualification,
  and browser evidence remain immutable historical evidence for those exact
  bytes, but they cannot satisfy corrected #16 acceptance. A new committed
  packed-byte source, exactly one new successful real `npm pack`, and complete
  four-surface qualification are required after this correction.
- Replacement source commit `10a6ef8` includes the retained-output correction,
  the private-helper test decoupling, and the clarified source-reconciliation
  rule. The generated WASM digest changed from `4230c4ab...` to `1bfb97dc...`;
  both controlled package inventories were refreshed before final source
  validation and candidate creation.
- Replacement packed-byte source commit
  `2e61a45e2a9842c05efe441a6ce0fc80f44ecd02` / tree
  `e982a50aaccc8a21565b2210333da7bb1d1f6120` was staged with 35 packed
  files plus three staging-only gates. The stage receipt is 7,514 bytes with
  SHA-256
  `5788127d3a4b67915a4923b6ef0c073d1e30a2a3ffc424db7d35ccb3b4fa3685`;
  dry-run and exact-tarball inventories both passed at 35 files and 861,819
  unpacked bytes.
- Exactly one successful real `npm pack --json` created the immutable
  338,287-byte tarball
  `/data/tmp/opencode/cdr3po-ticket16-candidate-2e61a45/obenno-cdr3po-0.1.0.tgz`.
  Its SHA-256 is
  `f2e4e4081ed5b298017ba18dceb118bd513b51040a713fb098f5915e28b524e9`,
  SHA-1 is `facb2f76f889371a0622b187e8d64a05cb4e6152`, and npm integrity is
  `sha512-p0vIiXSuIG+LaDYIHupbfobAiTIrnEJ+p8iiTME3oTsHW3pE5oL/OerwOk/qkyWFY/I7txbPR33r1sX4R6X+yA==`.
  The tarball is mode `0444` in a mode-`0555` single-entry directory. Its
  candidate receipt is 5,582 bytes with SHA-256
  `6a395a1ea3a3daaec671491885d0b2d1553f8520601b027d76292b98304b0475`.
- Clean installs from that exact tarball passed with npm and Bun. Preparation is
  retained at `/data/tmp/opencode/cdr3po-ticket16-prepared-2e61a45-v1`;
  preparation receipt SHA-256 is
  `a5068d5649414f2d6bfc24f502db3281d29a1bcad038c31dc2015bf658638c20`
  and qualification contract SHA-256 is
  `ae9e005ed54aa795931920087fbebb8b6f2cc458378178ba2a194dfcdd8854f3`.
- Controlled qualification is retained at
  `/data/tmp/opencode/cdr3po-ticket16-qualification-2e61a45-v1`.
  `qualification-report.json` SHA-256 is
  `1b8555306205769e0ade864abf6095d2a4d7074ab43608276fb2bdac6c3ed93b`;
  `SUMMARY.md` SHA-256 is
  `5304d62fcced4ead4909eebd95a989bd173d699129d8f7ef92dad3be759a1ecc`.
  Rust library, native CLI, sealed Direct, and sealed Worker each ran all 300
  rows twice. All 24,000 exact comparisons across the frozen 20 fields passed
  with zero mismatches, known or unknown warnings, nondeterminism, or lifecycle
  residue. Every surface/run produced canonical record aggregate SHA-256
  `7ba55a9b0478404bb9214409be6a6692e96859d8ba4ffdac2c13343a5680ea87`.
- Localhost browser validation passed against the unchanged tarball after one
  non-qualifying transient Chrome `net::ERR_ABORTED` observation on a 200
  mouse-pack response; the immediate fresh controlled rerun passed with zero
  failed requests, page errors, or console warnings/errors. Passing evidence is
  retained at
  `/data/tmp/opencode/cdr3po-ticket16-browser-validation-2e61a45-rerun`.
  Machine-summary SHA-256 is
  `e1a071d80e234deb0245da3d698b35d8c355e03fcc3971fb38b9893596df9e75`,
  Playwright-report SHA-256 is
  `dd0023dc718c80fca42bc78507d53a6ea97ccae1012e3f10b723fa3e97b7351a`,
  and screenshot SHA-256 is
  `87b48c9ffb48fa7b3f7f8fd06ae81fb60e4df94efb5af748c40c2b5d49001a39`.
- Post-qualification integration review found the no-argument
  `browser-example-validate` task still defaulted to the superseded ticket #8
  candidate and receipt, so the documented command failed against the corrected
  tracked candidate contract. The unpaced browser harness and
  `docs/browser-example.md` now default to this replacement candidate, receipt,
  and a fresh controlled workspace. This tooling/documentation-only repair does
  not alter any packed source or candidate byte; the exact sealed tarball is
  rerun rather than rebuilt. The repaired no-argument task passed with candidate
  SHA-256 unchanged; its log SHA-256 is
  `b76b2b68a5c611cc419a86eb341420625439644f020c8943e0fc075730dc3860`,
  machine-summary SHA-256 is
  `79804579373d58929f7708d39cee4ece0428553a47910eaba68f996c920ee163`,
  Playwright-report SHA-256 is
  `8fc2c840eae76e07cb1551c09dd7f225e30d9cf5b5050d8c6125ed1b4cedc73b`,
  and screenshot SHA-256 remains
  `87b48c9ffb48fa7b3f7f8fd06ae81fb60e4df94efb5af748c40c2b5d49001a39`.
- Final Standards review required a focused regression for that repaired
  no-argument binding. The browser harness now exposes one pure option resolver,
  and the repository-safe browser contract test asserts the replacement
  candidate, receipt, contract, workspace, and controlled query defaults without
  reading or copying controlled bytes. The runtime architecture guard was also
  narrowed to stable ownership boundaries; public Direct/Worker behavior tests
  remain the authority for transport precedence and request projection rather
  than private helper names or source expressions.
- The post-review comparator correction is confined to the native-only private
  diagnostic module and its unit regression. It does not alter the Annotation
  Runtime, TRUST4 annotation core, native CLI annotation path, WASM, npm source,
  package inventory, or any packed byte. The sealed tarball remains SHA-256
  `f2e4e4081ed5b298017ba18dceb118bd513b51040a713fb098f5915e28b524e9`;
  no additional real `npm pack` or qualification run was performed.
- The final corrected packed-byte source is commit
  `58290e17b2401e191562593e373065ee4024e4f7` / tree
  `12b9e7a3652bd74c500528333bfa40085b89973e`. Its controlled stage contains
  35 packed files plus three staging-only gates. The 7,514-byte stage receipt is
  `/data/tmp/opencode/cdr3po-ticket16-stage-receipt-58290e1.json` with SHA-256
  `12b4ef02f90f7e576d3b8f654fe0aba06c2c06221cbd9e3ed372bbfd7186d09c`.
- Exactly one successful real `npm pack` created the immutable 339,515-byte
  tarball
  `/data/tmp/opencode/cdr3po-ticket16-candidate-58290e1/obenno-cdr3po-0.1.0.tgz`.
  It contains 35 entries and has SHA-1
  `ac121f45dbb4f44e42d563d080c710bc105f47da`, SHA-256
  `58967baaf7452bcde213f89b815fc357592ed30a2de2cd3707f1d5c2aca3b953`,
  SHA-512
  `b9b24ecd403fe053c8668c81a4e34b6be69d1613d9854848f6ad531ce3db20d83e73674189b72f9b8a31576d09d8c6ca422112ebabf8187fa18c903dfb96cc18`,
  and npm integrity
  `sha512-ubJOzUA/4FPIZoyBpONLa+adFhPZhUhI9q1THOPbINg+c2dBibcvm4oxV20J2MbKQiES66v4GH+hjJA9+5bMGA==`.
  The one-real-pack allowance is consumed; every later check installs or reads
  this exact tarball without rebuilding. The candidate receipt is 5,569 bytes
  with SHA-256
  `97640ba6b5fff7184d206cb3d6a8cbe3a77bb504a7d405688178f74504f81956`.
- Exact preparation is retained at
  `/data/tmp/opencode/cdr3po-ticket16-prepared-58290e1-v1`. The 6,623-byte
  preparation receipt has SHA-256
  `444f0647472a55dac528cc71a8d3cacff6b9326600f6ba49f91e4e147fc9814d`;
  the 43,200-byte qualification contract has SHA-256
  `ce3bcf4401f9c9c7080758ba7f2c40427636bf6bc26f899c415e089f77f3e420`.
  Source reconciliation found zero qualification-relevant drift and bound the
  native library/CLI artifacts and both sealed JavaScript surfaces to the same
  source commit and candidate.
- Controlled qualification is retained at
  `/data/tmp/opencode/cdr3po-ticket16-qualification-58290e1-v1`. Its report
  SHA-256 is
  `ad807b73dcc199bb9ca001d2972ef5c519515c3c39cc5d7974926fc169016665`;
  its summary SHA-256 is
  `ff8f8513d290d2ef39a90f35a6cd5b084189f447bbd1da13ec67884a67984fd0`.
  Rust library, native CLI, Direct, and Worker each ran all 300 rows twice.
  All 24,000 exact comparisons over the frozen 20 fields passed with zero
  mismatches, known or unknown warning occurrences, nondeterminism, malformed
  records, or cross-target record/provenance drift. Every surface/run produced
  the canonical record aggregate SHA-256
  `7ba55a9b0478404bb9214409be6a6692e96859d8ba4ffdac2c13343a5680ea87`.
- Final browser binding initially failed closed because the tracked lock still
  carried the superseded candidate's npm integrity. Rewriting only the `file:`
  path let `npm ci` reuse historical cached bytes, which the exact installed
  inventory rejected before any browser execution. The tracked lock now uses a
  reviewed candidate-integrity placeholder; the harness replaces both the path
  and integrity from the already-verified receipt before `npm ci`. A focused
  regression asserts both substitutions while preserving every registry
  dependency integrity value.
- The corrected no-argument localhost run passed against the unchanged final
  tarball at
  `/data/tmp/opencode/cdr3po-ticket16-browser-validation-58290e1-default`.
  Candidate SHA-256 was identical before and after. Machine-summary SHA-256 is
  `26b0ce33867c697b3986dace9d94cff5a58b45ef6c20d51b948be5925fe46765`,
  Playwright-report SHA-256 is
  `a610203fcbc0e60db5dedcc8a358c49d752de321107ce77b4c3ff92a9dc3d273`,
  and screenshot SHA-256 is
  `87b48c9ffb48fa7b3f7f8fd06ae81fb60e4df94efb5af748c40c2b5d49001a39`.
  Chrome `156.0.8078.47` and Playwright `1.58.0` reported zero failed requests,
  page errors, external URLs, or console warnings/errors. This post-candidate
  browser/evidence repair changes no packed or qualification-relevant byte.
- Final post-evidence `pixi run validate` passed 226 Rust tests, 62 package
  tests, architecture and repository-safe qualification contracts, native/WASM
  parity, compiled-WASM lifecycle, package inventory, and local browser Worker
  smoke. The retained 79,286-byte log is
  `/data/tmp/opencode/cdr3po-ticket16-final-evidence-validate-20261127.log`
  with SHA-256
  `00415d33d345eff51b4288ed8e7dcc80211391a6fa75c9e937634af874a788b3`.
- These exact replacement bytes establish Contract Validation, Cross-target
  Conformance, TRUST4 Oracle Parity for `qualification-natural-v1`, and local
  Distribution Qualification. Packed descriptors intentionally remain
  `pending`, and result provenance remains `PROFILE_NOT_QUALIFIED`; changing
  embedded metadata would create a new candidate requiring complete rerun.
- Publication and redistribution remain blocked pending Written Redistribution
  Clarification and Component Rights Closure. No candidate or controlled
  evidence may be uploaded, published, externally hosted, or attached.

### Retained-output ownership requalification

- Independent Standards review of candidate `58290e1` found a blocking ABI
  ownership mismatch: retained-runtime handle output was created with
  `Box<[u8]>::into_raw`, while the public `cdr3po_free_string` path reclaimed
  every returned string with `CString::from_raw`. That candidate and its
  qualification/browser evidence remain immutable historical evidence, but
  cannot satisfy corrected #16.
- Commit `2252d1cf37ac007dec562157f047f8911d4f619f` added a focused ownership
  regression and changed `runtime_handle_output` to return `CString`; only
  `CString::into_raw` now crosses the ABI. Commit
  `4de8ebd074bfc382e27a31deba35b65f3ecfd78b` / tree
  `16bad5f3856270560ee45858487926b8648c7fae` refreshed the changed WASM and
  controlled inventory digests. The final WASM is 674,444 bytes with SHA-256
  `2719ab4fb0848381e73df585b01f2435b6802eaf145d38625290f67632f63961`.
- Source validation at `4de8ebd` passed 227 Rust tests (138 library, 31
  contract, 26 CLI, 8 comparator-process, 13 ABI, and 11 retained-runtime), 62
  package tests, architecture/contracts, native/WASM parity, compiled-WASM
  lifecycle, package inventory, and browser Worker smoke. The 80,702-byte log
  is
  `/data/tmp/opencode/cdr3po-ticket16-ownership-fix-source-validate-4de8ebd.log`
  with SHA-256
  `4a8b41f4ee4bded6d7edeafb369bb0286a60572e163aec650f8952567ac289cd`.
- The controlled stage contains 35 packed files plus three staging-only gates.
  Its 7,514-byte receipt is
  `/data/tmp/opencode/cdr3po-ticket16-stage-receipt-4de8ebd.json` with SHA-256
  `8fe9af1ce6790fb2a9e6c62edae65419b0f44770df90550808ceb03e429f77a9`.
  Dry-run and exact-tarball inventories both passed at 35 files and 866,416
  unpacked bytes.
- One ambient `npm pack` invocation failed during `prepack` before producing an
  artifact because it could not resolve the pinned TypeScript compiler. The
  candidate directory remained empty. Exactly one later successful real
  `npm pack --json`, run through the pinned Pixi environment, created the final
  immutable 339,330-byte tarball
  `/data/tmp/opencode/cdr3po-ticket16-candidate-4de8ebd/obenno-cdr3po-0.1.0.tgz`.
  It has 35 entries, SHA-1
  `8d5965176815784a6bfa9c9528a025d331af2c08`, SHA-256
  `60669f7a37f864942af915b0dced1a18fe1f64c7dda7274923b1b94522994d0a`,
  SHA-512
  `046d39e0b3f15d2248c9a43f19ec4e394f6971a4e53e6ac3439f9a20f5df4972a2aeaf4a0989d8ebdbef598fd72316dc8fadbe328951cda9bce4e511960411c4`,
  and npm integrity
  `sha512-BG054LPxXSJIyaQ/GexOOU9pcaTlPmrDQ5+aIPXfSXKirq9KCYnY69vvWY/XIxbcj62+MolRzam85OURlgQRxA==`.
  It is mode `0444` in a mode-`0555` single-entry directory; every later check
  consumed these unchanged bytes. The 6,125-byte candidate receipt has SHA-256
  `23ac48399c04dfa5e3b14a49a01b5784bd3d567408d09e7964877e0ed97c197e`.
- Clean npm and Bun installs from that exact tarball passed the complete packed
  consumer smoke. Preparation is retained at
  `/data/tmp/opencode/cdr3po-ticket16-prepared-4de8ebd-v1`; preparation receipt
  SHA-256 is
  `5083b8dd8d9d3162235697d4f47fd9e8780bbfd4c9d6b961bf2eb10c7b6f4e19`
  and qualification contract SHA-256 is
  `00ae0bd5bf37e527748fe6e58020e7f3725428792bd4cce54301b5dad2dca56a`.
- Controlled qualification is retained at
  `/data/tmp/opencode/cdr3po-ticket16-qualification-4de8ebd-v1`.
  `qualification-report.json` SHA-256 is
  `0780c990579f0f34c4f4588f4cd27a76df9c1101eb862d327b3747d4dff81532`;
  `SUMMARY.md` SHA-256 is
  `771170cbadd3ff73d7988879c6176ec20fca3b692b819faeace81d3b4c9d2b7f`.
  Rust library, native CLI, sealed Direct, and sealed Worker each ran all 300
  approved rows twice. All 24,000 exact comparisons over the frozen 20 fields
  passed with zero mismatches, known or unknown warning occurrences,
  nondeterminism, malformed records, or cross-target record/provenance drift.
  Every surface/run produced canonical record aggregate SHA-256
  `7ba55a9b0478404bb9214409be6a6692e96859d8ba4ffdac2c13343a5680ea87`.
- The no-argument controlled localhost workflow passed against the unchanged
  tarball at
  `/data/tmp/opencode/cdr3po-ticket16-browser-validation-4de8ebd-default`.
  Candidate SHA-256 was identical before and after; all 35 installed paths and
  digests matched; the build contained no external URL. The harness log SHA-256
  is `cdd3253b799a45f7b6daf003009806e84f38470c580105d30d5e48d05d52ec4e`,
  machine-summary SHA-256 is
  `bb5c22ad3f04904d4ae9cf0930cda7167796317965aa9c3108a3d74e5828496c`,
  Playwright-report SHA-256 is
  `aa8b7c31978c9c05a0e3319f5c49144a4a31ea70bf7dc4675dfed5d88ca1c1cc`,
  and screenshot SHA-256 is
  `87b48c9ffb48fa7b3f7f8fd06ae81fb60e4df94efb5af748c40c2b5d49001a39`.
  Chrome `156.0.8078.47` and Playwright `1.58.0` reported 54 successful local
  requests/responses, zero failed requests or page errors, and only the expected
  informational pass message.
- Packed descriptors intentionally remain `pending`, and Annotation Provenance
  remains `PROFILE_NOT_QUALIFIED`; changing either would create new candidate
  bytes and require complete requalification. Publication and redistribution
  remain blocked pending Written Redistribution Clarification and Component
  Rights Closure. No candidate, sidecar, corpus row, oracle output, or
  qualification evidence was published, uploaded, externally hosted, pushed,
  or attached.
- Final post-evidence `pixi run validate` passed 227 Rust tests (138 library,
  31 contract, 26 CLI, 8 comparator-process, 13 ABI, and 11 retained-runtime),
  62 package tests, architecture and repository-safe qualification/browser
  contracts, native/WASM parity, compiled-WASM lifecycle, package inventory,
  and local browser Worker smoke. The retained 79,396-byte log is
  `/data/tmp/opencode/cdr3po-ticket16-final-validate-4de8ebd-20261127.log`
  with SHA-256
  `a3e9b808df5062d4314a20df9566a6367d70da78014c374ef59cbbb411b3a01f`.

### Files to Check for Future Changes

- `npm/src/query-transport.ts`
- `npm/src/request.ts`
- `npm/src/direct.ts`
- `npm/src/worker.ts`
- `src/wasm.rs`
- `src/compare_trust4.rs`
- `tests/compare_trust4_cli.rs`
- `tests/direct_package.test.mjs`
- `tests/worker_package.test.mjs`
- `tests/runtime_architecture.test.mjs`
- `examples/browser/package-lock.json`
- `qualification/browser/candidate.json`
- `qualification/browser/installed-inventory.json`
- `scripts/run-browser-example-validation.mjs`
- `tests/browser_example.test.mjs`
- `qualification/reference-packs/package-inventory.json`
- `qualification/reference-packs/packed-inventory.json`

## November 26, 2026: Ticket #16 Input and Memory Limit Completion

### Scope

- Closed the remaining allocation, conversion, comparator, batch, ABI,
  retained-memory, asset-loading, and cross-surface conformance gaps identified
  by the #15–#19 acceptance audit.
- Kept one target-independent `runtime-limits/1` policy in the Rust runtime and
  drove its generated rejection cases through Rust, CLI, bounded native ABI,
  compiled WASM, Direct, Worker, and comparator seams.
- Preserved Worker pending-work capacity as an adapter queue rule independent
  from reference, query, annotation, and retained-context limits.

### Key Decisions

- `src/runtime/checked.rs` is the crate-private authority for checked additions,
  products, `usize`/`isize`/`i32` conversions, fallible vector/string/hash-map
  reservations, and typed allocation failures. Alignment matrices and traces,
  indexing, overlap discovery, prototype diagnostics, normalization, retained
  copies, AIRR alignment construction, and diagnostic vectors use those helpers
  before public-size-derived work is allocated.
- `AnnotationRuntime::annotate_batch` enforces the public singleton contract.
  The comparator-only diagnostic seam has a separate private ceiling of 2,048
  rows so it cannot silently become an unbounded public batch path.
- `compare-trust4` reads AIRR and query FASTA evidence with ceiling-plus-one
  transport and a 16 MiB per-stream limit. Comparator references retain the
  shared 512 KiB decompressed-reference ceiling. Limit failures use
  `cdr3po.error/1`; mismatch output continues to expose identifiers and lengths,
  not sequence content.
- `cdr3po_annotate_json_bounded` is the normal one-shot low-level ABI. The
  historical NUL-terminated `cdr3po_annotate_json` remains explicitly
  deprecated and unsafe because foreign memory cannot be bounded before its
  first NUL. Direct and Worker continue through the retained length-bearing ABI.
- File assets use bounded `open`/incremental `read`; fetched assets preflight a
  valid `Content-Length` when present, then completely consume and post-check
  that response. Unknown or invalid lengths use bounded streaming and cancel
  the reader on overflow. Direct and Worker reject
  oversized custom-reference bytes and prepared queries before copying,
  resolving assets, constructing a Worker, transferring data, or entering WASM.
- Length-bearing WASM calls keep a separate 4,096-byte raw-query transport
  guard so malicious declared lengths fail before pointer dereference. The
  biological `query_bytes` ceiling remains 1,024 bytes after runtime-owned
  ECMAScript-whitespace removal, so formatting bytes do not consume that limit.
- `tests/fixtures/runtime_limits_v1.json` is the reusable cross-language policy
  source. It covers compressed/decompressed/manifest bytes, record/header/base
  limits, prepared and raw-transport query bytes, retained estimate, public and
  diagnostic batches, and comparator transport.

### Retained-Memory and Admission Rules

- The conservative estimate is `records × 1,024 + total_bases × 168`. The
  largest otherwise-legal input is therefore 65,937,152 bytes for 2,048 records
  and 380,000 total bases, below the 67,108,864-byte ceiling by 1,171,712 bytes.
  A direct fixture assertion binds the coefficients and admission value to the
  checked runtime implementation.
- This estimate is a pre-context admission rule for duplicated identifiers and
  sequences, wrappers, indexing, and related retained structures. It is not a
  measured resident-set peak, allocator guarantee, or promise that arbitrary
  host memory pressure cannot fail. Recoverable reservation failure is returned
  as a typed resource error.
- Approved exact profiles remain admitted by their observed maxima: 39,860
  compressed bytes, 369,194 raw bytes, 1,146 records, 2,751 bases in the longest
  record, and 348,279 total sequence symbols. The frozen qualification corpus
  has an observed maximum prepared query length of 845 bases, below the
  1,024-byte query ceiling.

### Final Candidate and Qualification

- The prior sealed candidate SHA-256
  `50c3183c9c23fb08133a9736ddfe55a462253fcede42378a3c3cee2b8339f941`
  and receipt SHA-256
  `9d3a9e4e04025069862179fbc289762353a9bf4891148091343037cb08b50f19`
  remain immutable but invalid for current release or qualification claims.
- Final packed-byte source commit
  `1baf66bed67e4f6ed80ed5c6a1a8fc09ea04b9e5` was staged once under
  `/data/tmp/opencode/cdr3po-ticket16-package-root-1baf66b`. The stage receipt is
  6,753 bytes with SHA-256
  `4cf61a3dc9ed59f5915603ee984789d15cefff781e892ab1d6b0ecf5cf0f2e37`;
  its dry-run and exact-tarball inventory reports both passed at 31 files and
  862,801 unpacked bytes. The exact-tarball inventory report SHA-256 is
  `72a85c425a694f5654605b29fd3b78953b991b1edb0b590444fb861f77966973`.
- Exactly one successful non-dry-run `npm pack --json` created the 337,811-byte
  controlled tarball
  `/data/tmp/opencode/cdr3po-ticket16-candidate-1baf66b/obenno-cdr3po-0.1.0.tgz`.
  Its SHA-256 is
  `f04f6022588327af1320c0a2f1deaa5f7e48873700875be30b351aa02a11eb79`,
  SHA-1 is `2aee9ce98b5a95b0801101a99ebfc317042f391b`, and npm integrity is
  `sha512-7M4YWvh+zK4k4TVx8Jz4nYnpghZfP1WWrLgYTp87L15+mkMv1hnTNVd1Lulq6vsG1s9Fvnsl2+W45HBcKUX5NQ==`.
  The final candidate receipt is 6,323 bytes with SHA-256
  `40968b64ee80a0cd62c9074e5ba85aee8d52a47dbd2ae56b82c2e54c41115568`.
  The tarball is mode `0444` in a mode-`0555` single-entry directory. One later
  attempted pack stopped in prepack because an ambient Pixi `tsc` wrapper lacked
  `CONDA_PREFIX`; it created no artifact and did not alter the sealed bytes.
- Clean exact-tarball npm and Bun consumers passed, as did the installed-package
  localhost browser path with Google Chrome `156.0.8078.47`. The browser run
  verified unchanged candidate identity, no external URLs, exact WASM/reference
  asset bytes, package-relative and relocated assets, Direct and Worker behavior,
  typed failures, disposal, zero failed requests, zero page errors, and zero
  console warnings/errors. The final browser Playwright report SHA-256 is
  `83e924ed711141c4803c1b11e9581ca6b6e1ec7cdf4506edf92996f9090e3806`;
  the screenshot SHA-256 remains
  `87b48c9ffb48fa7b3f7f8fd06ae81fb60e4df94efb5af748c40c2b5d49001a39`.
- Exact-candidate preparation is retained at
  `/data/tmp/opencode/cdr3po-ticket16-prepared-1baf66b-v1`. Its preparation
  receipt SHA-256 is
  `d12a40da2dc43aa563f3aa9ab9cf42c2f28db2c54846d745fdba88ecb1f1ff2f`
  and qualification contract SHA-256 is
  `6f976c6254785a5419ba647c8e83f9da5904a8061335432062690a5b2b6dead2`.
  Source/tree reconciliation passed against the same fixed commit with all eight
  package-source and three build-metadata checks passing, no
  qualification-relevant drift, and no unexpected integration paths.
- Controlled evidence is retained at
  `/data/tmp/opencode/cdr3po-ticket16-qualification-1baf66b-v1`.
  `qualification-report.json` is 55,341 bytes with SHA-256
  `272ef92a0030ce67b102a9208595735130ec1bbaf267a4909b3c8bf1fa61d174`;
  `SUMMARY.md` is 22,279 bytes with SHA-256
  `ea6571e15409e7bcca0a1d6f7191bb8687b60a861acf5d1755a86ee9be56b364`.
  Rust library, native CLI, sealed Direct Annotator, and sealed Worker Annotator
  each executed all 300 rows twice. All 24,000 comparisons across the frozen 20
  AIRR fields passed with zero mismatches, known or unknown warning occurrences,
  or lifecycle residue. Every run produced canonical record aggregate SHA-256
  `7ba55a9b0478404bb9214409be6a6692e96859d8ba4ffdac2c13343a5680ea87`.
- Together, the exact four-surface run plus clean npm, Bun, and localhost-browser
  consumers establishes Contract Validation, Cross-target Conformance, TRUST4
  Oracle Parity for `qualification-natural-v1`, and Distribution Qualification
  for these exact local bytes. The packed descriptors still say `pending` and
  result provenance still reports `PROFILE_NOT_QUALIFIED`; changing embedded
  qualification metadata would create different bytes and requires a new
  candidate and complete rerun. The controlled report is the authoritative
  technical evidence for this candidate.
- Publication and redistribution remain blocked under
  `PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION`, pending accepted
  Written Redistribution Clarification and separate Component Rights Closure.
  No artifact was uploaded, published, externally hosted, or committed to Git.

### Validation Performed

- Focused red/green slices covered checked matrix products, coordinate/score
  conversion boundaries, deterministic reservation failure, retained-estimate
  overflow/admission, all generated limit cases, public/diagnostic batches,
  comparator transport, repeated native/compiled-WASM calls, bounded ABI
  behavior, whitespace-heavy query transport, and Direct/Worker preflight and
  asset streams.
- Final sequential `pixi run validate` at source commit
  `1baf66bed67e4f6ed80ed5c6a1a8fc09ea04b9e5` passed formatting, all-target
  checks, 220 Rust tests (134 library, 31 contract, 26 CLI, 5
  comparator-process, 13 bounded/legacy ABI, and 11 retained-runtime), 7
  architecture tests, 8 repository-safe browser contract tests, 15 corpus
  replay tests, 15 oracle replay tests, 41
  reference/package safety tests, optimized native and
  `wasm32-unknown-unknown` builds, 10 compiled-WASM lifecycle tests, 59 package
  tests, package declarations, package inventory, and local browser Worker
  smoke. The retained log is
  `/data/tmp/opencode/cdr3po-ticket16-final-source-validate-1baf66b-20261127.log`
  with SHA-256
  `38f7c96cfa5197aa83dd614fb22084703b31d555e477bf8ea4cdee9d2469b700`.
- Native/WASM parity remained exact at SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
  The final release WASM is 671,809 bytes with SHA-256
  `e031f15b4fcae4b731b5c23a3d0434a225117486e2fa490da5dfef630c284acf`;
  target, generated package, staged package, and packed-tarball copies are
  byte-identical, and `wasm-tools 1.239.0 validate` accepted those bytes.
- `cargo package --locked --allow-dirty --no-verify --list` produced a 61-file
  source-package inventory including the checked runtime helper, generated
  runtime-limit fixture/support, comparator process tests, and compatibility
  documentation. The final software-only npm dry-run inventory is 29 files and
  787,010 unpacked bytes; the controlled package/candidate inventory is 31 files
  and 862,801 unpacked bytes after adding the two exact sidecars.
- The candidate, preparation, qualification, clean-consumer, and browser evidence
  described above remain outside Git. No merge, issue closure, upload,
  publication, or external hosting was performed.

### Files to Check for Future Changes

- `src/runtime/checked.rs`
- `src/runtime.rs`
- `src/runtime/reference_fasta.rs`
- `src/trust4/align_algo.rs`
- `src/trust4/seq_set.rs`
- `src/trust4/port.rs`
- `src/lib.rs`
- `src/compare_trust4.rs`
- `src/wasm.rs`
- `npm/src/assets.ts`
- `npm/src/direct.ts`
- `npm/src/worker.ts`
- `tests/fixtures/runtime_limits_v1.json`
- `tests/support/runtime_limit_cases.rs`
- `tests/support/runtime_limit_cases.mjs`
- `docs/compatibility-profiles.md`

## November 26, 2026: Ticket #15 Strict Reference Pack FASTA Completion

### Scope

- Replaced the remaining permissive combined, split, and comparator FASTA paths
  with one strict, bounded Rust parser owned by `AnnotationRuntime`.
- Added one repository-safe malformed FASTA contract matrix and drove it through
  the Rust runtime, combined CLI, split CLI where classification is applicable,
  Direct initialization, and real Worker initialization.
- Preserved the existing pack-specific Human and Mouse byte policies and
  source-aligned annotation behavior while removing obsolete parser helpers.

### Key Decisions

- `src/runtime/reference_fasta.rs` is the only FASTA syntax, transport,
  identifier, classification, duplicate, alphabet, record, and aggregate-limit
  authority. Callers provide bytes; split input additionally provides the
  explicit V/D/J kind implied by file position.
- Combined custom references require every identifier to classify as V, D, J,
  or C on a supported receptor chain. Split compatibility input deliberately
  accepts legacy untyped identifiers because the three CLI positions are the
  segment-kind contract; it does not bypass any other strict rule.
- Human duplicate identifiers remain accepted because they occur in the exact
  approved bytes. Mouse identifiers and strict custom/split identifiers remain
  unique. Mouse `IGLL1*01` remains the sole source-aligned omitted record, and
  verified Mouse loading requires exactly one such disposition; every other
  profile and custom mode requires zero omitted records.
- Parsed records retain the exact accepted raw sequence long enough to infer
  gapped V/J annotations before source-aligned normalization. Reference
  provenance continues to hash exact bytes before normalization. Split
  provenance hashes the exact `V || D || J` byte concatenation in argument
  order without allocating or inserting separators.
- The private `compare-trust4` adapter now uses bounded reads and
  `AnnotationRuntime::load`; `load_legacy_custom_reference`,
  `load_legacy_split_fastas`, `parse_fasta_segments`, and the permissive
  combined parser were removed.

### Important Behavior Rules

- Strict input requires valid UTF-8, no BOM or controls, LF-only line endings,
  a final LF, no blank/comment lines, nonempty identifiers and records, and the
  declared case-sensitive alphabet. Unsupported symbols are rejected before
  normalization rather than converted to `N`.
- Stable failures use the complete `cdr3po.error/1` envelope. Syntax/policy
  failures are `REFERENCE_FORMAT_INVALID` with exact line/field details; limit
  failures are `RESOURCE_LIMIT_EXCEEDED` with policy, resource, actual, and
  limit. The shared matrix pins these values across adapters.
- The native CLI keeps limit-plus-one file reads. Split files share the one
  decompressed-reference-byte budget, and the strict parser independently
  checks the aggregate for non-CLI callers.

### Candidate and Qualification Consequences

- These source and generated-package behavior changes invalidate sealed
  candidate SHA-256
  `50c3183c9c23fb08133a9736ddfe55a462253fcede42378a3c3cee2b8339f941`
  and qualification receipt SHA-256
  `9d3a9e4e04025069862179fbc289762353a9bf4891148091343037cb08b50f19`
  for any future release claim.
- This ticket does not rebuild, reseal, publish, upload, or qualify replacement
  bytes. Controlled qualification remains blocked pending tickets #16 and #19
  plus the required replacement #13 run. Repository-safe oracle replay tests
  may validate workflow contracts but do not create new controlled evidence.

### Validation Performed

- Targeted red/green coverage exercised the shared malformed matrix through the
  Rust runtime, combined and split CLI, Direct, and Worker seams; split raw-byte
  identity and strict comparator loading received focused regressions.
- Exact controlled Human and Mouse sidecars already present under approved
  local storage were loaded through the changed native profile path solely to
  verify existing pack policies; no bytes were copied into Git or rebuilt.
- `pixi run validate` passed on November 26, 2026: formatting; locked all-target,
  all-feature Rust checks and tests; architecture contracts; repository-safe
  corpus/oracle workflows; reference/package tests; native and WASM release
  builds, parity, and lifecycle checks; package build/type/public-seam tests;
  source-worktree inventory; and browser Worker smoke. The retained native/WASM
  parity digest remained
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
  The final validation log is
  `/data/tmp/opencode/cdr3po-ticket15-final-validate.log` with SHA-256
  `a05eb17d55e5021804eca5341f89f85b9e211623ab295d552506084fdcb3333f`.
- Final standards/spec review found no blocking issue after replacing the
  comparator test's shared temporary-file path with a repository fixture.
  Remote heads were fetched and listed; the integration branch has no remote
  publication and its current local tip remains
  `acdd7716dd793a915957dbb43405de1e978a0147`, which is the ticket base and an
  ancestor of the completed work.
- No controlled oracle replay, replacement candidate build, sealing,
  qualification, upload, publication, ticket closure, or ticket merge was
  performed. Those steps remain blocked as described above.

### Files to Check for Future Changes

- `src/runtime/reference_fasta.rs`
- `src/runtime.rs`
- `src/lib.rs`
- `src/cli.rs`
- `src/compare_trust4.rs`
- `TRUST4_PORT.md`
- `README.md`
- `tests/fixtures/strict_fasta_malformed.json`
- `tests/support/strict_fasta_cases.rs`
- `tests/support/strict_fasta_cases.mjs`
- `tests/annotation_contract.rs`
- `tests/annotator_cli.rs`
- `tests/direct_package.test.mjs`
- `tests/runtime_architecture.test.mjs`
- `tests/worker_package.test.mjs`
- `docs/compatibility-profiles.md`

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
- At this design checkpoint, the implementation remained source-aligned to TRUST4 `v1.1.9`; first release qualification was blocked until relevant `v1.1.10` paths were ported or reviewed evidence proved them behaviorally irrelevant. The later issue #5 record below closes that source-review prerequisite without claiming qualification.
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
- The initial review validation was against integration commit `ce8b55a6b1294a6a8aac0b54b9e29f055ca47fe1`. Before completion, the latest integration tip `759437809bb4204042975bc1baf9df7e60b2e47b` (including ticket #11) was merged into this branch; the combined tree was then revalidated through the updated locked Pixi gate.
- Final post-merge `pixi run validate` passed in the locked environment on the combined tree: all 112 Rust tests and all 15 repository-safe corpus replay tests passed, optimized native and `wasm32-unknown-unknown` library builds completed, and native/WASM parity retained digest `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`. One earlier post-merge attempt reached the release build after all tests passed but stopped on host `ENOSPC`; rerunning the unchanged tree after space was available completed successfully.
- Added root-local `.pixi` to AOCI's tracked `exclude_root_dirs` so the ignored Pixi toolchain remains outside Safe Inventory; this prevents case-colliding sysroot headers from blocking scope evaluation. With `.pixi` restored, AOCI scope activation, maintenance, verification, and pre-commit checks completed with governance aligned.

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
  bytes, explicit Pixi project-root layout, and the approved controlled
  evidence-root boundary. The CLI rejects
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
  only after two complete runs in separate empty run directories agree on every
  per-row raw AIRR, canonical command record, canonical comparator, normalized
  stderr, and aggregate/index identity. Both runs build their own canonical
  evidence identity before literal byte comparison.

### Formal Controlled Replay

- Executed the formal replay against
  `/data/tmp/opencode/cdr3po-ticket11-final-controlled/run1` and retained the
  complete controlled evidence at
  `/data/tmp/opencode/cdr3po-ticket12-formal-oracle-v11`.
- The replay ran 300 rows twice (600 isolated jobs) with zero process failures,
  malformed/missing/extra rows, unknown warnings, or identity drift.
- Both runs have canonical deterministic evidence SHA-256
  `d7960ff3fc26672f7af8cfd87408d27a01c33b7cde3476ab20e386d3c00833c3`.
  The canonical comparator aggregate is
  `8021bedd8192affa4d8fffb51a8ef3e33d0484b39d2fee56abcca1a69d5843a7`,
  the canonical per-job command index is
  `381a934c57328a0613016d0a2362b4e8a66010b4648f9825bdaab36e8b063348`,
  the per-row AIRR/comparator/stderr index is
  `831eb47712dd131a679353cd16db74ed8d8b4eb824863bde923014cea5009693`,
  and the normalized-stderr index is
  `689fbb2056fd95ab07d35f183336d9e16357c6b9026f7423a1342e8d998fcf50`.
- The only warning payload was the pinned mouse-reference IMGT additional-gap
  warning, observed in the expected first position for all 150 mouse jobs in
  each run. Human jobs had only the two required progress lines.
- Machine evidence `oracle-manifest.json` is 151,028 bytes with SHA-256
  `ff054ca220e374b4197443366c270991cd97942e3571e2719605568e5b50f5dc`;
  human evidence `SUMMARY.md` is 7,457 bytes with SHA-256
  `ca3592a609d2f2d4f6f9a0388bc8bb17fea38f4f32bbccb0fea20a448de373d5`.
  Replay source SHA-256
  `741adb1cf4e9e2eed3774f57e5a0e66c92afdee4a6a763ff1ccda1e4d246480b`
  and contract SHA-256
  `ded3adf054cdf7c8d21b61309d4de4569c7e16f140bce33ba27c3306726c6009`
  bind v11. The AIRR/comparator/stderr biological result indexes remain
  byte-identical to v5; v11 additionally binds the explicit environment layout,
  simplified canonical command records, fatal corpus FASTA decoding, and the
  documented machine-readable 16 MiB (16,777,216-byte) per-stream child-output
  safety cap. The machine manifest and human summary also enumerate all six
  corpus FASTA byte identities directly.

### Repository-safe Validation and Limitations

- Added `tests/qualification_oracle.test.mjs` at the public CLI seam with fifteen
  generated-synthetic tests covering the frozen contract, one-row validation,
  typed absence, canonical decimals, timestamp-only normalization, warning
  allowlist/order, controlled-root and symbolic-link enforcement, exact
  invocation pairing, environment isolation, replay runtime/source drift,
  malformed AIRR/stderr/corpus FASTA UTF-8, clean atomic staging, input identity
  drift, and deliberate AIRR/stderr nondeterminism.
- Synthetic fixture contracts deliberately bypass production host/runtime
  attestation, so their outputs use a separate fixture schema/status and an
  explicit warning that they are not TRUST4 oracle evidence.
- `pixi run validate` passed on November 25, 2026: formatting and all-target
  checks; 112 Rust tests; 15 controlled-corpus replay tests; the then-current 14
  oracle replay tests; locked release builds for native and
  `wasm32-unknown-unknown`; and
  native/WASM parity with result SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
- During implementation, merged integration tip
  `3c98d236a43afd68ac241bd9f5fc1a21f1dc95a3`, preserving ticket #2's public
  query-normalization and baseline-review changes. A subsequent independent
  review fix separated synthetic fixture evidence from production evidence and
  regenerated controlled replay v5; replay source SHA-256
  `439f44921d7aea3fcd26b99e68cfc430c9d2b1a7eb712ca3e529227afe991080`
  bound v5, whose biological result indexes remained byte-identical to v4.
- Before final landing, merged the required latest integration tip
  `4ccc62f8c91db43ae631077d62b53e3ccaabf1e5` (ticket #3 and accepted ADR 0005)
  as merge commit `c8ade6435491906d68879c58a30cf57a8b6e5e47`. Conflict resolution retained
  both architecture and oracle validation tasks and records; the ADR,
  architecture contract test, oracle replay source, oracle contract, and oracle
  test bodies were byte-preserved from their respective parents.
- The combined post-merge `pixi run validate` passed formatting and all-target
  checks; 112 Rust tests; 3 architecture contract tests; 15 controlled-corpus
  replay tests; the then-current 14 oracle replay tests; locked native and WASM
  release builds; and native/WASM parity SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
  Ticket #3 changed no oracle source, contract, or biological implementation,
  so no replay was needed solely for that merge. The later independent-review
  hardening did change the replay and contract bytes, so the full controlled
  oracle was rerun from the exact final replay bytes as v8 and supersedes v5-v7.
- A final Standards review reported four low-severity maintainability seams:
  repeated controlled-file writes, nonfatal corpus FASTA decoding, redundant
  command-record path placeholders, and an undocumented process-output cap.
  The replay now centralizes mode-0600 writes, decodes corpus FASTA fatally,
  records only canonical command semantics, and names/documents the 16 MiB cap.
  The exact changed replay/contract bytes required controlled replay v11, which
  supersedes v8-v10 without changing AIRR/comparator/stderr biological indexes.
- Final post-review `pixi run validate` passed on the v11-bound tree: formatting
  and all-target checks; 112 Rust tests; 3 architecture contract tests; 15
  controlled-corpus replay tests; 15 oracle replay tests; locked native and WASM
  release builds; and native/WASM parity SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
- Before finalizing, merged exact integration tip
  `37a02cad59f6d03772164a95a79537e1d79d41dc` (ticket #4 Annotation Runtime
  migration). Conflict resolution retained both runtime and oracle validation
  tasks. The merge changed no byte in `qualification/oracle/replay.mjs` or
  `qualification/oracle/contract.json`; their v11 SHA-256 values remain
  `741adb1cf4e9e2eed3774f57e5a0e66c92afdee4a6a763ff1ccda1e4d246480b`
  and
  `ded3adf054cdf7c8d21b61309d4de4569c7e16f140bce33ba27c3306726c6009`,
  exactly matching the controlled v11 manifest. Because the upstream TRUST4
  replay executable, references, corpus, invocation, replay source, and contract
  were unchanged, v11 remains the exact controlled evidence and no redundant
  600-job rerun was required solely for the downstream cdr3po runtime merge.
- The combined post-ticket-#4 `pixi run validate` passed formatting and
  all-target checks; 116 Rust tests; 3 ADR architecture tests; 3 runtime
  architecture tests; 15 controlled-corpus replay tests; 15 oracle replay tests;
  locked native and WASM release builds; and unchanged native/WASM parity
  SHA-256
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

## November 25, 2026: Deep Annotation Runtime Architecture

### Scope

- Accepted ADR 0005, which places all query preparation, verified Reference Pack
  loading, target-independent limits, retained TRUST4 context construction,
  annotation, checked result creation, deterministic Annotation Provenance, and
  typed core failures behind one deep Rust Annotation Runtime.
- Defined deliberate Rust library, CLI, comparator, low-level WASM, Direct
  Annotator, Worker Annotator, qualification, and publication-governance seams.
- Defined an expand–migrate–contract sequence for #4 through #8 that preserves
  current public behavior during migration and removes inherited bypasses only
  after every caller has moved.

### Key Decisions

- The final execution interface has one atomic `load` operation and one
  singleton `annotate` operation. Reference, profile, request, record, and error
  types cross that seam; parsing, normalization, context building, and raw
  TRUST4 output do not.
- The current exact-root result shape remains the legacy
  `cdr3po.annotation/1` contract. Provenance is introduced through an explicit
  `cdr3po.annotation/2` envelope rather than silently adding fields to the
  existing JSON.
- Verified packs and custom references share one Rust-owned bounded loader, but
  only immutable built-in descriptors may bind a Compatibility Profile. Custom
  references receive a raw SHA-256 identity and remain unqualified.
- Query organism/locus scope is supplied as Query Scope Evidence; organism is
  never inferred from a best hit. Known mismatch fails with
  `PROFILE_SCOPE_MISMATCH`, while insufficient evidence produces an explicitly
  unqualified record.
- One serializable `cdr3po.error/1` model spans Rust, CLI rendering, low-level
  WASM, Direct, and Worker adapters. Stable codes/details—not free-form message
  matching—are the machine contract.
- Qualification remains an external evidence producer. Publication rights,
  notices, controlled retention, approval, and upload policy remain outside the
  runtime and continue to be governed by the Publication Gate.

### Findings #15–#19

- #15 strict FASTA validation occurs against exact raw bytes before any
  normalization, classification loss, or source-aligned preprocessing. The
  exact pack alphabet/line-ending/duplicate policies must be derived from the
  controlled bytes during #6 rather than guessed here.
- #16 owns numeric `runtime-limits/1` values, but ADR 0005 fixes all required
  limit keys, enforcement order, checked conversions, target independence, and
  `RESOURCE_LIMIT_EXCEEDED` behavior. Public batch size is one; Worker pending
  capacity is a separate adapter rule with default 64.
- #17 requires an internal retained-runtime WASM handle, exact allocation
  cleanup, refreshed memory views after growth, terminal trap behavior, and
  packed Direct/Worker lifecycle qualification. Raw pointers remain absent from
  the ordinary consumer interface.
- #18 retains separate repository-safe contract/mutation tests, compiled
  target/lifecycle tests, and controlled oracle qualification. Each deliberate
  mutant must independently fail through a declared public seam.
- #19 owns the final IUPAC alphabet. Migration keeps the current ECMAScript
  whitespace and non-ATCG-to-`N` behavior under a legacy Query Preparation
  Policy until oracle evidence supports a new versioned policy.

### Deletion and Migration Rules

- `json_contract`, public TRUST4/parser/database exports, segment/database JSON
  construction, the one-shot pointer ABI, and the single-variant consumer engine
  selector are shallow or bypassing surfaces to replace, not wrap permanently.
- The assignment-first prototype remains private only while comparator or
  TRUST4 `v1.1.10` reconciliation work requires it; delete it instead of making
  it another public engine.
- A crate-private legacy custom-reference path may preserve existing behavior
  while #4 migrates callers, but it can never produce a verified or
  Compatibility-qualified result.

### Validation and Limitations

- Architecture review cross-checked ADR 0005 against every #3 acceptance
  criterion, the approved product records, ADRs 0001–0004, and baseline-review
  findings #15–#19.
- Added a repository-safe architecture contract test to the pinned validation
  workflow. It fails if ADR 0005 loses any accepted seam or the explicit
  Deferred Publication boundary; it does not couple tests to implementation
  decomposition that later tickets have not built yet.
- Excluded the internal architecture ADR and its repository-only contract test
  from the published Rust crate, matching the existing treatment of development
  and baseline-review records.
- Merged the latest local integration tip
  `3c98d236a43afd68ac241bd9f5fc1a21f1dc95a3` before final validation; the
  architecture branch was already based on that commit, so the merge was a
  no-op with no conflicts.
- Final `pixi run validate` passed formatting, all-target checks, all 112 Rust
  tests, all 3 architecture contract tests, all 15 repository-safe corpus replay
  tests, optimized native and `wasm32-unknown-unknown` library builds, and exact
  native/WASM parity at SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
  The WASM build retained the 80 documented inherited dead-code warnings from
  the native-only historical prototype; no parity-sensitive lint rewrite was
  performed.
- Local Markdown links passed, `git diff --check` passed, and `cargo package
  --locked --allow-dirty --no-verify --list` confirmed that ADR 0005 and its
  repository-only test remain absent from the 43-file Rust crate inventory.
- AOCI maintenance and alignment are completed after the final stable tree.
- No annotation implementation, exact sidecar byte, compressed asset, reference
  manifest rights value, qualification result, publication action, or rights-
  clearance decision is introduced by this architecture change.

## November 25, 2026: Annotation Runtime Migration Tracer

### Scope

- Introduced the approved retained `AnnotationRuntime` interface with atomic
  `RuntimeConfig` construction and singleton `AnnotationRequest` annotation.
- Routed the typed Rust library, native CLI, checked JSON serialization path,
  strict singleton comparator, diagnostic comparator, and low-level WASM C ABI
  through the runtime while preserving the exact `cdr3po.annotation/1` output.
- Applied the expand–migrate–contract sequence: the runtime first coexisted with
  inherited construction, adapters moved one seam at a time, and obsolete
  `json_contract` segment/database/context conversion paths were deleted only
  after no caller remained.

### Key Decisions

- The runtime exclusively owns legacy custom-reference interpretation, retained
  TRUST4 context construction, canonical ECMAScript-whitespace query
  preparation, singleton annotation, Rust result assembly, and Contract
  Validation. Adapters own only file or pointer transport, process behavior,
  comparator evidence parsing, and serialization calls.
- The first tracer reserves typed `ReferenceInput`, `ProfileSelection`,
  `RuntimeLimitPolicyId`, `QueryScopeEvidence`, `AnnotationRecord`, and
  `Cdr3poError` shapes without pretending later work is complete. Only the
  crate-private permissive custom FASTA path and public `LegacyUnbounded` policy
  placeholder are usable; a custom reference paired with a built-in profile
  fails closed.
- The existing `Annotator` remains as a documented compatibility adapter over
  `AnnotationRuntime`; it no longer constructs or calls TRUST4 directly. The
  exact legacy JSON shape and user-visible CLI/WASM string errors remain stable.
- The consumer CLI continues accepting the inherited split V/D/J form by
  passing raw file bytes and explicit legacy segment kinds through a private
  native adapter to one runtime-owned loader; no parser or biological
  classification decision remains in the binary/process adapter.
- Strict comparator mode now consumes checked runtime results. Diagnostic batch
  tie-breaking and overlap detail remain crate-private evidence seams. The
  assignment-first prototype remains private only because #5 still needs it for
  `v1.1.10` reconciliation diagnostics; it is not a public runtime engine and
  should be deleted when that evidence need ends.

### Removed and Retained Paths

- Removed `src/json_contract.rs`, public segment/database JSON constructors,
  direct adapter context construction, and public TRUST4/parser/database
  exports. TRUST4 ports, permissive parsers, germline types, options, and raw
  conversion helpers are now private implementation details.
- Retained the one-shot low-level pointer ABI and its allocation/string ownership
  contract for compatibility. It now constructs and invokes the runtime inside
  the call; replacement by an opaque retained-runtime handle remains #7/#17.
- Retained the legacy `AnnotationEngine::Trust4Port` selector only where needed
  to preserve current Rust/CLI/WASM contracts. No second consumer engine was
  introduced.

### Finding Boundaries

- #15 remains responsible for strict exact-byte FASTA validation. This tracer
  deliberately preserves the permissive custom parser and marks it legacy.
- #16 remains responsible for numeric, checked, target-independent limits. This
  tracer reserves the policy seam but does not invent ceilings.
- #17 remains responsible for retained WASM handles, lifecycle encapsulation,
  memory-growth handling, and package-level leak/stress qualification. Existing
  allocation and returned-string ownership are unchanged.
- #18 receives focused public-seam coverage for runtime construction, retained
  repeated annotation, typed failures, split/combined CLI equivalence, and
  low-level ABI/runtime equivalence; broader negative and mutation matrices stay
  in that issue.
- #19 remains responsible for the final IUPAC alphabet. The runtime preserves
  the legacy whitespace-removal then non-ATCG-to-`N` policy under the explicit
  `legacy-query-preparation/1` identity.

### Validation Performed

- Added public-seam tests for custom runtime load, checked singleton output,
  repeated A/B/A annotation isolation, typed invalid-reference/profile/query
  failures, split/combined CLI equivalence, and repeated low-level ABI equality
  with the retained runtime result.
- Committed the migration as `94a2767`, fetched the configured GitHub remote,
  and merged the latest local `integration/spec-1-cdr3po-1.0` tip
  `4ccc62f8c91db43ae631077d62b53e3ccaabf1e5`; the ticket branch already
  contained that tip, so the merge was a no-op with no conflicts.
- Final `pixi run validate` passed formatting, all-target checks, all 116 Rust
  tests (90 library/comparator, 12 contract, 7 CLI, and 7 low-level ABI), all 6
  architecture contract tests, all 15 repository-safe corpus replay tests,
  optimized native and `wasm32-unknown-unknown` library builds, and exact
  native/WASM parity at SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
  The parity script's deliberate one-field mutant was rejected as expected.
- Explicit `wasm-tools 1.239.0 validate
  target/wasm32-unknown-unknown/release/cdr3po.wasm` passed. The WASM build
  retains 92 documented dead-code warnings because native-only CLI/comparator
  and historical diagnostic paths are intentionally absent from the target;
  no parity-sensitive lint rewrite was performed.
- `git diff --check` passed. `cargo package --locked --allow-dirty --no-verify
  --list` produced a 44-file inventory and confirmed that `DEVELOPMENT.md`,
  `PRODUCT.md`, ADR 0005, the runtime architecture test, and the deleted
  `src/json_contract.rs` bypass are absent from the published crate.
- AOCI maintenance and alignment are completed after this final stable tree.

## November 25, 2026: Verified Compatibility Profiles Through Rust and CLI

### Scope

- Implemented the approved compressed Reference Pack plus canonical manifest
  interface behind `AnnotationRuntime`, with immutable Human BCR and Mouse BCR
  descriptors and a repository-owned synthetic verified-pack fixture for normal
  tests.
- Added deterministic Annotation Provenance and the explicit
  `cdr3po.annotation/2` envelope while preserving the exact checked
  `cdr3po.annotation/1` result projection for compatibility callers and default
  CLI output.
- Added native CLI verified-profile loading, caller-supplied Query Scope
  Evidence, typed `cdr3po.error/1` rendering, and `--record` for strict custom-
  reference provenance.

### Key Decisions

- Reference Pack Identity is the exact raw decompressed SHA-256. Deterministic
  gzip identity is a separate transport check. Verified loading validates the
  manifest against Rust-owned immutable definitions before decoding, then
  checks deterministic gzip metadata, exact compressed and raw length/digest,
  one-member/no-trailing-data decompression, strict FASTA bytes, record count,
  profile binding, and retained-context budget before context construction.
- `runtime-limits/1` uses target-independent ceilings: 65,536 compressed bytes,
  524,288 decompressed bytes, 65,536 canonical manifest bytes, 2,048 records,
  256 header bytes, 4,096 bases per record, 380,000 total reference symbols,
  1,024 prepared query bytes, public batch size one, and a 67,108,864-byte
  conservative retained-context estimate. Checked arithmetic precedes
  allocation-sensitive totals and integer-bound conversion.
- Merge review found that the CLI previously called whole-file reads before the
  runtime could enforce those ceilings. The adapter now reads at most limit plus
  one sentinel byte, never trusts file-size metadata as the enforcement source,
  applies the raw-reference ceiling to combined FASTA, shares it incrementally
  across split V/D/J FASTAs, and bounds verified gzip and manifest transport
  before allocation/parsing. Every breach renders the existing typed
  `RESOURCE_LIMIT_EXCEEDED` envelope; split errors report the aggregate actual.
  The shared Rust manifest parsers independently enforce the same ceiling, and
  native manifest I/O or UTF-8 failures use typed `REFERENCE_MANIFEST_INVALID`
  envelopes rather than an adapter-specific string taxonomy.
- Controlled exact-pack inspection established LF-only final-newline input,
  Human alphabet `ACGTN.`, Mouse alphabet `ACGTN.y`, Human duplicate identifiers
  and sequence content preserved as source bytes, and Mouse duplicate identifiers
  are unique. Strict custom references use `ACGTN.` and unique identifiers.
  Validation occurs before inherited preprocessing; the
  lower-case mouse `y` bytes and source-aligned IGLL pseudogene class are not
  hidden by loader normalization.
- Query scope is established only from caller-provided organism/locus evidence.
  Known organism or locus mismatch returns `PROFILE_SCOPE_MISMATCH`; unspecified
  scope returns an unqualified record with `SCOPE_UNVERIFIED`. Best hits never
  establish organism scope.
- Production profile descriptors remain pending. Provenance records both the
  TRUST4 `v1.1.10` comparator baseline and the implementation's actual
  source-alignment baseline after exact integration tip
  `219b27c9228925e2ec81a23ea2c6ce309d7ca706`; matching identities remove the
  temporary algorithm-baseline mismatch but do not imply qualification before
  the full evidence chain completes.
- Custom references use the same strict bounded loader under the current policy,
  receive their raw SHA-256, and always report `CUSTOM_REFERENCE`. The legacy
  split-FASTA migration adapter remains unqualified.
- Publication-rights fields remain canonical manifest shape only at runtime;
  release tooling, not biological loading, adjudicates their values. The
  repository synthetic profile is compiled only by the nondefault
  `repository-test-profile` feature and remains absent from production
  descriptors and default CLI builds.

### Validation and Safety Boundary

- Added Rust and CLI public-seam coverage for descriptors, verified loading,
  annotation/2 serialization, deterministic provenance, known and unspecified
  scope, custom-reference hashing, typed errors, and independent mutations for
  manifest digest/count/raw drift, truncation, compressed/query limit breach,
  malformed FASTA, invalid alphabet, CRLF, duplicate/header/comment policy, and
  wrong profile binding. Query preparation rejects the first normalized byte
  above the ceiling without first allocating the complete normalized query, and
  the exact Mouse `IGLL1*01` exclusion is accounted for one-to-one rather than
  silently dropped.
- Added process-level regression coverage for exact and one-byte-over combined,
  split, gzip, and manifest boundaries; split crossing in a later file; FIFO
  inputs that withhold EOF; and an 8 GiB sparse file. These tests prove bounded
  reads without dangerous allocations and without relying on metadata. Added
  shared-parser ceiling/UTF-8 coverage and CLI manifest I/O/UTF-8 error-contract
  coverage after independent review found those bypasses.
- Added deterministic `trust4_port_toy.fa.gz` generated with `gzip -n -9` from
  the repository-owned synthetic fixture. Its fixture-only profile is excluded
  from `compatibility_profiles()` and is permanently unqualified; it exercises
  the production loader without importing historical sidecars.
- No exact historical sidecar, selected qualification row, oracle output, or
  publication-rights evidence was added. The Publication Gate and controlled-
  data exclusions remain unchanged.
- The post-merge profile descriptor was reconciled with the merged oracle
  contract: it now binds the exact `-f`/`-a`/`-o` isolated invocation and all six
  controlled corpus FASTA byte/digest identities, not only the aggregate
  source/selection/manifest identities. Cargo package exclusions mirror the
  oracle controlled-evidence guards in `.gitignore`.
- Final combined validation passed on the reconciled tree: `pixi run validate`
  covered formatting, all-target/all-feature checks, 147 Rust tests (90
  library/comparator, 28 annotation-contract, 22 CLI, and 7 low-level ABI), 3
  ADR architecture tests, 3 runtime architecture tests, 15 controlled-corpus
  replay tests, 15 repository-safe oracle replay tests, locked native and WASM
  release builds, and exact native/WASM parity SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
  Separate no-default-feature and all-feature `cargo check`/`cargo test` runs,
  `wasm-tools 1.239.0 validate`, and `git diff --check` also passed. The final
  51-file crate inventory contains the repository-safe oracle contract and tests
  but none of the guarded controlled/generated oracle evidence.
- Independent standards/spec/test-quality review found no issue #6 spec gap.
  Focused follow-up tests now cover deterministic gzip-header rejection,
  manifest compressed-length and FASTA-policy drift, BOM/final-LF FASTA rules,
  selected-profile absence in the CLI manifest, and exact verified-vs-legacy
  result parity. The final bounded-read rereview identified and resolved shared
  manifest-parser and typed manifest-transport gaps; the subsequent independent
  standards and spec rereviews reported no actionable findings.

## November 25, 2026: TRUST4 `v1.1.10` Annotation Reconciliation

### Scope

- Reconciled the private Annotation Runtime implementation from exact TRUST4
  `v1.1.9` commit `40373e451152750c8bd4371bc6458685223f1800` to exact
  `v1.1.10` commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`.
- Reviewed the complete seven-file upstream diff, including shared helpers,
  shell/build effects, and post-annotation report scripts; no upstream source,
  exact reference, controlled corpus row, or oracle output was added to Git.

### Delta Classification and Decisions

- Ported the one active default-invocation annotation change: the J-side CDR3
  endpoint alignment now starts at the last real alignment operation and checks
  only the next two operations for a nearby indel, matching upstream commit
  `c9ee63bd161cf9cc64fdfb697c8a65dacc682bac`.
- Classified the `SeqSet::InputRefFa` additional-gap series as already
  equivalent for the approved human/mouse BCR profiles. Descriptor-based
  coordinate relocation is gated by non-null `--imgtAdditionalGap`, which the
  approved isolated oracle invocation omits. The ungated shifted-Y and
  motif-shift safeguards were checked by loading the exact approved pack bytes
  through pinned `v1.1.9` and `v1.1.10`: human meaningful V/J metadata was
  identical; mouse differed only by recovering CDR1/CDR2 for `IGHV6S4*01`,
  whose CDR3 anchor remains absent in both revisions and therefore cannot reach
  the qualified CDR3/junction path. Explicit additional-gap handling remains
  unsupported rather than implicitly claimed.
- Classified `ReadFormatter.hpp` initialization as pre-annotation read
  extraction/assembly behavior absent from cdr3po's assembled singleton-query
  runtime. Classified the wrapper version, Code of Conduct, and three Perl
  report-script naming changes as outside the Rust standalone annotation and
  AIRR output call stack. `Makefile`, `Annotator.cpp`, and `AlignAlgo.hpp` are
  unchanged between the pinned revisions.

### TDD and Evidence

- Added a repository-safe synthetic public-`AnnotationRuntime` regression for
  the J-anchor fix. The pinned `v1.1.9` annotator omits the junction for that
  fixture; pinned `v1.1.10` returns query coordinates `37..96`, amino acids
  `CFFFFFFFKKKKKKKKKKKW`, productive `T`, and complete VDJ `T`.
- The regression failed against the inherited Rust behavior before the two-line
  implementation change and passed afterward. Fixture and query SHA-256 values
  and synthetic provenance are recorded in `tests/fixtures/README.md`.

### Claim Boundary

- The implementation provenance is now TRUST4 `v1.1.10`. This source-bound
  reconciliation is not a broad biological parity or release-qualification
  claim. Controlled issue #12 evidence may qualify declared contracts only
  under its pinned identities; its queries, exact references, and generated
  outputs remain outside Git and ordinary repository-safe validation.

### Integration and Validation

- Committed the isolated reconciliation as
  `dbf4dee476479f0ca8a403628d0bceb2281374f1`, then merged exact integration tip
  `f440465c8b674a9c48d33b046bd673a1ea336ac3` as
  `d3eebf86481649c9c882b90a9e60c31c1f5d6fb2`. The merge was conflict-free and
  preserves ticket #12's deterministic upstream-oracle contract and
  repository-safe tests alongside the issue #5 runtime change.
- Pre-merge and post-merge `pixi run validate` passed. The final combined gate
  passed formatting, all-target checks, all 117 Rust tests (90
  library/comparator, 13 annotation-contract, 7 CLI, and 7 low-level ABI), 3
  ADR architecture tests, 3 runtime architecture tests, 15 controlled-corpus
  replay tests, 15 repository-safe oracle replay tests, locked native and
  `wasm32-unknown-unknown` release builds, and exact native/WASM parity at
  SHA-256 `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
- The parity script rejected its deliberate one-field result mutant. The oracle
  replay suite rejected deliberate between-run AIRR and stderr mutants, and the
  focused public-runtime J-anchor regression passed on the combined tree.
- Explicit `wasm-tools 1.239.0 validate
  target/wasm32-unknown-unknown/release/cdr3po.wasm` passed. `git diff --check`
  passed, and the final tree contains no tracked exact reference, selected
  natural query, one-query FASTA, AIRR, comparator, stderr, or generated oracle
  output.

### Remaining Qualification Risks

- No controlled cdr3po-versus-TRUST4 comparison was claimed or run by this
  source-reconciliation ticket. Ticket #12 supplies deterministic upstream
  oracle evidence only; formal TRUST4 Oracle Parity still requires comparing
  cdr3po against that pinned evidence across every declared target surface.
- Explicit `--imgtAdditionalGap` behavior remains unsupported and unqualified.
  The high-level Direct and Worker WASM package surfaces also remain future
  work, and exact-reference publication remains blocked by the Publication
  Gate.

## November 25, 2026: Installable Direct Annotator Tracer

### Scope

- Added the first ESM-only `@obenno/cdr3po` package tracer with explicit root
  and `./direct` exports, generated JavaScript and declarations, a packaged
  `cdr3po.wasm`, package notices, and local packed-consumer tooling.
- Added an opaque retained-runtime WASM handle ABI over `AnnotationRuntime` so
  one strict custom reference is loaded once and reused for synchronous
  singleton `cdr3po.annotation/2` calls.
- Kept this slice repository-safe: the package includes no exact historical
  Reference Pack sidecar, controlled qualification row, oracle output, upstream
  download, or rights-research capture. Worker implementation remains outside
  this ticket.

### Interface and Lifecycle Decisions

- The package root exports metadata, Compatibility Profile and Reference Pack
  descriptors, result/provenance types, and the stable typed error model. It
  performs no WebAssembly instantiation, asset access, network request, or
  worker creation on import. Every exported closed metadata array/object is
  recursively frozen at runtime, including nested profile, corpus, reference,
  limit, and error-code values; generated declarations expose the same graph as
  readonly. Error-envelope validation consults the exported frozen code list so
  validation and public metadata cannot diverge.
- `createDirectAnnotator()` is asynchronous because it resolves and loads
  `cdr3po.wasm`, instantiates the module, transfers reference bytes, and creates
  a fully loaded retained runtime before resolving. `annotate()` is synchronous
  afterward; `dispose()` is synchronous and idempotent; subsequent annotation
  fails with `ANNOTATOR_DISPOSED` before touching WASM.
- `locateAsset("wasm" | ReferencePackId)` is the sole relocation seam and
  accepts an absolute or module-relative string, `URL`, or promise. Defaults are
  package-relative. `file:` loading uses Node/Bun filesystem transport; non-file
  locations use `fetch`.
- Caller-provided custom FASTA/gzip bytes use the same Rust-owned strict bounded
  loader, receive an exact raw SHA-256 in provenance, and remain unqualified
  with reason `CUSTOM_REFERENCE`. Built-in descriptors remain inspectable but
  exact profile assets are absent from this tracer.
- Raw allocation, pointer, retained-handle, and returned-string ownership stays
  behind the Direct adapter. The adapter reacquires `memory.buffer` after every
  call that may grow memory and frees each successful input allocation and
  returned result exactly once on success and typed-failure paths.
- Retained handles are monotonic for an instantiated module and are not rebound
  after disposal, preventing a stale numeric handle from reaching a later
  runtime. A hidden dispose-all transport operation supports terminal cleanup of
  an instance without entering the ordinary consumer interface. Unexpected WASM
  exceptions and `RUNTIME_TERMINATED` envelopes latch the Direct Annotator into
  a terminal state, run best-effort instance cleanup, and prevent any reuse.
- Low-level numeric profile decoding rejects unknown wire values without
  fabricating a supported profile. `PROFILE_UNSUPPORTED` reports
  `operation: "reference.load"` and exact safe details containing the rejected
  `field` and numeric `value`; encoding and scope decoders use the same exact
  wire-detail shape rather than omitting the value or substituting a valid enum.
  Direct's runtime-invalid string guard uses the same operation and truthful
  `{ field, value }` detail convention, and its encoding/profile wire encoders
  reject unknown runtime values rather than mapping them to gzip or mouse BCR.

### Packaging and Validation Rules

- Cargo, Pixi, and npm versions remain `0.1.0`; TypeScript `5.9.3` is pinned in
  the Pixi environment. The build rejects Cargo/npm version drift, emits actual
  ESM plus declarations, and copies the release WASM bytes into `npm/dist`.
- Pre-pack validation uses `npm pack --dry-run --json --ignore-scripts` and
  requires an exact software-only inventory. The single final local tarball is
  created only after the stable tree, integration sync, full validation,
  independent review, and AOCI maintenance. That exact `.tgz` is then installed
  into clean npm and Bun consumers without rebuilding.
- The earlier local candidate with SHA-256
  `d00f94ce28272bb95324d26fc6321a6756288efa35185c3c654c00e592eb37e8`
  was invalidated by merger review and removed. It must not be reused as
  acceptance or distribution evidence; the replacement candidate identity is
  recorded only after the reviewed tree passes the complete validation gate.
- Packed-consumer smoke coverage exercises inert root import, default and
  relocated WASM loading, safe custom-reference annotation, deterministic
  repeated calls, typed query/asset failures, and idempotent disposal through
  the installed package exports.
- Compiled-WASM lifecycle coverage includes malformed UTF-8, empty queries,
  deterministic allocation failure, repeated success/error allocation and free
  cycles, stale-handle rejection, repeated construction/disposal, dispose-all
  cleanup, memory growth/view reacquisition, and a 2,000-call bounded linear-
  memory stress gate.
- Root-import mutation coverage attempts array push/splice/index replacement,
  top-level property replacement, and nested profile/corpus/reference mutation;
  it verifies deep freezing, stable repeated imports, readonly declarations,
  and agreement between exported error codes and runtime envelope validation.
  Native, compiled-WASM, and public Direct tests verify exact invalid-profile
  wire details.

### Replacement Candidate Evidence

- The reviewed source tree passed `pixi run validate`, including native/WASM
  parity identity
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`,
  18 Direct package tests, six compiled-WASM lifecycle tests, declaration
  checks, and the exact-inventory dry run. Independent standards and spec
  rereviews reported no findings, and AOCI returned an aligned terminal proof
  before artifact creation. Integration commit
  `02d51329f105fa719124d3f3426b3331e3f42738` remained an ancestor.
- At `2026-11-25 18:11:18 +08:00`, exactly one successful candidate was born
  with pinned Pixi npm via
  `pixi run npm pack --ignore-scripts --pack-destination package-candidates --json`.
  No other `.tgz` existed or was created. The local ignored artifact is
  `package-candidates/obenno-cdr3po-0.1.0.tgz`; its SHA-256 is
  `67c29c2e3a844a088e1631af42d8e61006ce5da7df65a7f2883da33e374a444e`,
  its packed size is 223,981 bytes, and its unpacked size is 632,787 bytes.
  This identity is distinct from the invalidated
  `d00f94ce28272bb95324d26fc6321a6756288efa35185c3c654c00e592eb37e8`
  candidate and is the only replacement candidate accepted by this ticket.
- Candidate creation and smoke validation used Node `24.22.3`, npm `11.19.1`,
  Bun `1.4.0`, TypeScript `5.9.3`, rustc `1.98.1`, and cargo `1.98.1` from the
  pinned Pixi environment.
- The exact 18-file candidate inventory is:

  ```text
  LICENSE
  LICENSES.md
  NOTICE
  README.md
  docs/direct-annotator.md
  npm/dist/build-info.json
  npm/dist/cdr3po.wasm
  npm/dist/contracts.d.ts
  npm/dist/contracts.js
  npm/dist/direct.d.ts
  npm/dist/direct.js
  npm/dist/errors.d.ts
  npm/dist/errors.js
  npm/dist/index.d.ts
  npm/dist/index.js
  npm/dist/metadata.d.ts
  npm/dist/metadata.js
  package.json
  ```

  Tar inspection and the inventory gate confirmed there are no Reference Pack
  sidecars, `references/`, qualification rows, oracle evidence, controlled
  inputs, upstream downloads, rights/legal research captures, or other
  prohibited biological artifacts.
- The same absolute tarball path was installed without scripts into separate
  clean npm and Bun workspaces by `scripts/smoke-packed-consumer.mjs`. Both
  consumers passed inert-root import, relocated and default WASM loading,
  deterministic custom-reference annotation, typed query/asset failures, and
  disposal checks. Their 18 installed file hashes were identical, and the
  candidate SHA-256 remained unchanged afterward. No package was published,
  uploaded, staged to a registry, or otherwise distributed externally.

### Claim Boundary

- This tracer proves the package and Direct lifecycle against repository-safe
  custom-reference fixtures. It does not claim formal TRUST4 Oracle Parity,
  Distribution Qualification, profile qualification, clinical validation, or
  authorization to upload any package externally.
- Exact Reference Pack publication remains blocked by the existing Publication
  Gate. `LICENSES.md` separates software licenses from unresolved biological-
  data rights; the MIT software license does not relicense reference data.

## November 25, 2026: Packed Worker Annotator Tracer

### Scope

- Added the `@obenno/cdr3po/worker` ESM subpath to the same installable package
  as the inert root and Direct Annotator. One browser module worker owns exactly
  one existing Direct Annotator; no second annotation implementation, query
  policy, reference loader, or asset-location policy was introduced.
- Extracted Direct's package-relative asset defaults, URL normalization, and
  byte loading into `npm/src/assets.ts`. The Worker host calls the caller's sole
  `locateAsset` once for each required asset before startup, sends only fixed
  absolute URLs to the worker, and copies custom reference views before
  transferring its private buffer.
- Kept the slice repository-safe. Worker tests and browser smoke use only
  `tests/fixtures/trust4_port_toy.fa`; the package still carries no exact
  historical Reference Pack, controlled corpus row, oracle output, upstream
  download, or rights-research capture.

### Interface and Lifecycle Decisions

- `createWorkerAnnotator()` is asynchronous. `annotate()` returns a promise,
  accepted work executes strictly FIFO, and `maxPending` counts every accepted
  request that has not settled, including the request executing in the worker.
  The default is 64; caller values must be positive safe integers no greater
  than 65,536. Exhaustion rejects before the request is posted with the stable
  `WORKER_CAPACITY_EXCEEDED` envelope.
- `dispose()` is synchronous and idempotent. It terminates the worker, rejects
  all accepted-unsettled requests with one shared `ANNOTATOR_DISPOSED` error
  object, and makes all future annotation promises reject with that same object.
  Terminal startup, protocol, deserialization, correlation, worker-error, close,
  and runtime-trap states are latched and never recovered or reused.
- The internal `cdr3po.worker/1` protocol uses monotonic request IDs. The host
  accepts replies only for the next unsettled ID, validates the complete
  annotation/provenance transport shape and the closed typed-error envelope,
  and treats duplicate, unknown, out-of-order, or malformed replies as terminal.
  A `RUNTIME_TERMINATED` request keeps its Direct error while a following
  `terminated` event rejects other pending and future work as
  `WORKER_TERMINATED`.
- Worker initialization now has a distinct in-progress latch. Duplicate
  initialization during asynchronous Direct construction retires the worker;
  if construction finishes after terminal closure, the newly created Direct
  Annotator is immediately disposed rather than leaked or made observable.
- Error-envelope validation now checks both the closed exported code set and the
  closed `Cdr3poOperation` set. Malformed low-level or worker operations fall
  back to the adapter's stable typed error instead of crossing a public seam.

### Packaging, Testing, and Browser Rules

- The packed inventory is exactly 27 software/documentation files, including
  `worker.js`, declarations, the private worker runtime/protocol modules, shared
  asset helpers, `cdr3po.wasm`, and Worker documentation. Worker-only docs and
  test harnesses remain excluded from the Rust crate package.
- Public package tests cover inert import, Direct record/provenance equality,
  FIFO settlement, default/custom capacity, immediate overload, custom-reference
  copy ownership, once-only asset resolution, typed Direct failures, stable
  pending/future disposal, startup failure, malformed response/error envelopes,
  response deserialization, duplicate initialization, request correlation,
  runtime-trap retirement, repeated construction, and repeated disposal.
- Node package tests use a small browser-worker compatibility harness only to
  exercise the public ESM seam. Bun packed-consumer smoke uses Bun's actual
  `Worker`; the Chrome smoke serves the emitted or installed package over local
  HTTP and uses an actual browser module worker under the documented CSP and
  asset-loading conditions.
- `pixi run validate` now includes package declarations, all Direct/Worker
  package tests, exact inventory, and Chrome worker smoke in addition to native,
  WASM parity, lifecycle, architecture, and replay gates. The integration branch
  `integration/spec-1-cdr3po-1.0` remained at
  `4c24afcafea6d2dadbae215cac8f9f50524912e6`; merging it immediately before
  final validation reported `Already up to date`, and the commit remains an
  ancestor of this branch.

### Validation and Candidate Evidence

- The final reviewed tree passed `pixi run validate`. The gate included all 153
  Rust tests (90 library/comparator, 28 annotation-contract, 22 CLI, 7 low-level
  ABI, and 6 doc tests), 3 ADR architecture tests, 3 runtime architecture tests,
  15 controlled-corpus replay tests, 15 repository-safe oracle replay tests, 6
  compiled-WASM lifecycle tests, 35 package tests, strict declaration checks,
  the exact 27-file dry-run inventory, Chrome module-worker smoke, locked native
  and `wasm32-unknown-unknown` release builds, and native/WASM parity SHA-256
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`.
- Candidate identity, packed/unpacked size, exact inventory, clean npm/Bun
  installs, installed-package Chrome results, tool versions, and post-smoke hash
  stability are recorded below only after one final `.tgz` is created from this
  stable tree. Any later packed-byte or managed-source change invalidates that
  evidence and requires a new candidate and full revalidation.
- AOCI maintenance reviewed the changed Direct test and all new Worker test and
  browser harness evidence, authored both issued Code batches, and returned an
  aligned terminal proof before artifact creation.
- At `2026-11-25 20:19:55 +08:00`, exactly one candidate was created with pinned
  Pixi npm via `pixi run npm pack --ignore-scripts --pack-destination
  package-candidates --json`. The ignored local artifact is
  `package-candidates/obenno-cdr3po-0.1.0.tgz`; its SHA-256 is
  `c1770d8c11a671e1cc1c397b62073803b5cad52dc20967e29c14320905280f79`,
  its packed size is 229,324 bytes, and its unpacked size is 661,452 bytes.
  Exactly one `.tgz` exists in `package-candidates/`.
- The exact 27-file candidate inventory is:

  ```text
  LICENSE
  LICENSES.md
  NOTICE
  README.md
  docs/direct-annotator.md
  docs/worker-annotator.md
  npm/dist/assets.d.ts
  npm/dist/assets.js
  npm/dist/build-info.json
  npm/dist/cdr3po.wasm
  npm/dist/contracts.d.ts
  npm/dist/contracts.js
  npm/dist/direct.d.ts
  npm/dist/direct.js
  npm/dist/errors.d.ts
  npm/dist/errors.js
  npm/dist/index.d.ts
  npm/dist/index.js
  npm/dist/metadata.d.ts
  npm/dist/metadata.js
  npm/dist/worker-protocol.d.ts
  npm/dist/worker-protocol.js
  npm/dist/worker-runtime.d.ts
  npm/dist/worker-runtime.js
  npm/dist/worker.d.ts
  npm/dist/worker.js
  package.json
  ```

- The same absolute tarball path was installed without package scripts into
  clean npm and Bun workspaces. npm/Node passed inert-root and Direct smoke and
  imported the Worker surface; Bun 1.4 additionally passed actual Worker FIFO,
  capacity, disposal, and parity behavior. Chrome module-worker smoke then
  passed against both independently installed package trees over local HTTP,
  without rebuilding or serving `npm/dist` from the source tree.
- The npm and Bun installs each contained 27 files with byte-identical SHA-256
  maps. The candidate SHA-256 remained unchanged after both installations and
  both browser runs. Validation used Pixi `0.77.1`, Node `24.22.3`, npm
  `11.19.1`, Bun `1.4.0`, TypeScript `5.9.3`, rustc/cargo `1.98.1`, and Google
  Chrome `156.0.8078.47`. No package was published, uploaded, staged, or copied
  to an externally accessible destination.

### Claim Boundary

- This Worker tracer proves local packaging, asynchronous transport, lifecycle,
  and browser/Bun execution with a repository-safe custom reference. It does not
  claim formal TRUST4 Oracle Parity, Distribution Qualification, qualified
  built-in profiles, clinical validation, completion of the runnable browser
  example, or authorization to publish or upload the package.
## November 25, 2026: Exact Reference Packs Under Controlled Internal Staging

### Scope

- Added deterministic controlled ingestion for the immutable `human-bcr@1` and
  `mouse-bcr@1` raw TRUST4 references. The production contract accepts inputs
  and outputs only under `/data/tmp/opencode`, validates raw byte length, FASTA
  record count, and SHA-256 before writing, and creates GNU `gzip -n -9`
  transports through an atomic sibling staging directory.
- Added canonical `cdr3po.reference-manifest/1` metadata, package/publication
  parsing through the Rust contract, built-in Direct profile asset defaults,
  controlled package assembly, exact inventory and digest contracts, exact-
  profile Direct smoke tooling, and packed npm/Bun smoke support.
- Updated package metadata, declarations, README, component notices, and
  controlled-operation documentation. The package remains research-only, not
  validated for clinical diagnosis or treatment, and licensed as `SEE LICENSE
  IN LICENSES.md`.

### Frozen Reference and Transport Identities

| Pack | Raw bytes | Records | Raw SHA-256 | Gzip bytes | Gzip SHA-256 |
|---|---:|---:|---|---:|---|
| `human-bcr@1` | 346,201 | 1,069 | `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2` | 35,931 | `81ec9f11362b52a24d74e79fc57e087014fe162eb5cf69132b4e174ecbcb7327` |
| `mouse-bcr@1` | 369,194 | 1,146 | `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2` | 39,860 | `f26e3ee7c4e61ace9962aa4a6803e006f6b51eda5a4b776ee7f6c5ce52c00a75` |

- Raw digest is Reference Pack Identity; gzip digest is a separately required
  transport identity. Equivalent decompression with different gzip bytes is
  rejected. The approved header is method 8, flags 0, mtime 0, XFL 2, OS 3.
- Preparation verifies decompression is byte-for-byte identical to the raw
  input and reruns the approved raw length, record-count, and digest checks.
- The first controlled reproduction receipt was retained at
  `/data/tmp/opencode/cdr3po-ticket9-working-assets/ingestion-receipt.json`;
  receipt and exact sidecars remain outside Git and package-source worktrees.

### Canonical Manifest and Rights Boundaries

- `references/manifest.json` is the tracked canonical UTF-8/LF recursively
  sorted-key source. Its SHA-256 is
  `ac8e41a9f0019dc78dff2f7242846c768406a814872af1adc75a60dc82edb585`.
- The manifest records exact package/pack identities, scope, TRUST4 `v1.1.10`
  commit and file commits, `qualification-natural-v1`, required notices, and
  `PUBLICATION_BLOCKED_PENDING_ACCEPTED_WRITTEN_CLARIFICATION`.
- IMGT-derived V/D/J, human coordinate-derived C, and mouse C remain separate
  component-rights entries. Empty rights evidence means closure is pending; it
  does not imply authorization or that one authority governs a complete file.
- Rust parses the complete package/publication/notice shape but deliberately
  keeps rights policy outside biological loading and Annotation Provenance.

### Controlled Assembly and Inventory Rules

- `scripts/stage-controlled-package.mjs` copies only paths declared by
  `qualification/reference-packs/package-inventory.json`, verifies every pinned
  file digest, sources exact sidecars only from the controlled asset root,
  rejects unsafe or symlink-escaping paths, and writes a metadata-only receipt.
- The staged package root and receipt must remain under `/data/tmp/opencode`.
  Exact raw/gzip files, intermediates, receipts, smoke workspaces, and tarballs
  are ignored and prohibited from Git or external systems.
- Every script that replaces or cleans a caller-selected directory first rejects
  overlaps with controlled inputs, the staged package, query roots, receipts, or
  candidate tarballs. This prevents a mistaken output/workspace argument from
  deleting the evidence it is meant to test.
- The inventory gate runs `npm pack --dry-run --json --ignore-scripts`, requires
  the exact allowlist, verifies package metadata and all pinned file digests,
  checks required notices/manifest content, and rejects corpus, oracle, query,
  source-download, rights-research, and other uncontrolled artifacts. It can
  also unpack and verify the single final tarball without rebuilding.
- The current controlled pre-pack root is
  `/data/tmp/opencode/cdr3po-ticket9-package-root`. Its package allowlist
  contains 22 approved files; three separately pinned staging-only helpers are
  present for lifecycle checks and excluded from the tarball. It passed dry-run
  inventory before final integration. This root is disposable and must be
  rebuilt after any tracked package-byte change.

### Direct Initialization and Smoke Behavior

- Direct defaults resolve `npm/dist/cdr3po.wasm` and package-root
  `references/human-bcr@1.fa.gz` or `references/mouse-bcr@1.fa.gz` through the
  existing `locateAsset("wasm" | ReferencePackId)` seam. JavaScript transports
  bytes only; Rust owns deterministic gzip verification, raw identity, strict
  FASTA validation, profile binding, limits, context construction, annotation,
  and provenance.
- Public tests prove each built-in profile requests the correct asset and uses
  the same relocation seam. Controlled smoke tests initialize and annotate one
  hash-verified natural IGH query for each profile through both default and
  relocated assets without printing sequence content.
- Packed-consumer tooling extends the existing clean npm and Bun installation
  checks to the exact human/mouse profiles. Those checks run only against the
  one final controlled `.tgz`; no pack/rebuild is permitted between consumers.
- `prepack` is intentionally non-mutating: it checks declarations and the
  controlled inventory but never runs the package build inside the staged root.
  This preserves the staged bytes and allows the single final `npm pack` to run
  with lifecycle scripts enabled without requiring Rust or TypeScript source in
  the candidate workspace. Because `tsc` is supplied by the pinned Pixi
  environment rather than the host PATH, the final pack command must run through
  that environment.
- The controlled stage includes three digest-pinned lifecycle-check helpers
  (`scripts/check-package-types.mjs`, `scripts/check-package-inventory.mjs`, and
  `qualification/reference-packs/packed-inventory.json`) as staging-only files.
  They are required for enabled `prepack` checks and are excluded from the npm
  tarball by the exact package allowlist; the packed contract remains the source
  of truth for tarball bytes while the stage contract governs both packed and
  staging-only inputs.

### Validation and Exclusions

- Focused ingestion, manifest, package inventory/staging, destructive-path
  overlap guards, tar-entry safety, Rust manifest/profile, and Direct public-
  seam tests passed. The focused reference/package suites contain 20 passing
  Node tests.
- `pixi run validate` passed on November 25, 2026 after the final safety review:
  formatting, all-target/all-feature Rust check and tests, architecture/runtime
  contracts, corpus/oracle replay contracts, 20 reference/package tests, native
  and WASM builds/parity/lifecycle, package declarations, 20 Direct package
  tests, and the software-only source-worktree inventory gate. The final retained
  validation log is `/data/tmp/opencode/cdr3po-ticket9-validate-final-3.log`
  (SHA-256 `8d90e8ba4de72c185f3449423cea127afe5107c306a4c53f465884869b8b271d`).
- A rebuilt controlled stage then passed its 22-file exact dry-run inventory,
  enabled non-mutating `prepack` in the pinned Pixi environment, and default and
  relocated exact-profile Direct smoke. Remote refs were refreshed; integration
  remains at `4c24afcafea6d2dadbae215cac8f9f50524912e6`, and ticket #8 still has only
  dirty uncommitted work, so there is no available Worker change to merge into
  this candidate.
- The single non-dry-run `npm pack --json` created controlled candidate
  `/data/tmp/opencode/cdr3po-ticket9-candidate/obenno-cdr3po-0.1.0.tgz`:
  307,299 bytes, 22 packed files, 729,246 unpacked bytes, SHA-256
  `d5b5b32ac9c36f5d9b6c9a5c0549a7e9534f14b46adb68056f5c842f90670719`,
  npm SHA-1 `cc1fc53c19a67afd632eaa17cc73ba1eafb792f0`, and integrity
  `sha512-kTScWABrqNMt0F08FPY2TWHpg7BVvodQuibYiTfCemMb7qZUgrK5hqSFU2f06mGXkzftZamhp8+uDtUAn65v5Q==`.
  The pack JSON is retained at
  `/data/tmp/opencode/cdr3po-ticket9-npm-pack.json` with SHA-256
  `d8be143dfccb35bbcfd66dde175d37fbd460396d275c4c9183ed5068d4afc78d`.
- The exact tarball passed pre-extraction entry safety, unpacked exact inventory,
  all packed-file digest and notice checks, and clean npm and Bun 1.4.0
  installs. Both consumers exercised inert root import, custom Direct lifecycle,
  and default and relocated Human/Mouse exact-profile initialization and safe
  annotation against pinned controlled query identities without rebuilding.
- The final stage receipt is
  `/data/tmp/opencode/cdr3po-ticket9-stage-receipt-final-check.json` (SHA-256
  `20572592aec727edcaf525a3a1070ca5a9444dd480351686e5d8de2ba8b911c7`),
  and the final dry-run report is
  `/data/tmp/opencode/cdr3po-ticket9-pack-dry-run-final-check.json` (SHA-256
  `b292b405c052252b9dbd591e99c965276a98a500d79a562cb29bf78d2f4376dc`).
- Qualification rows, oracle output, source downloads, rights-research captures,
  raw references, and publication evidence remain outside npm. Technical
  initialization and annotation do not establish TRUST4 Oracle Parity,
  Compatibility-qualified Results, Distribution Qualification, or publication
  authority.
- No upload, `npm stage publish`, public/private npm action, hosted artifact,
  issue attachment, release, deployed preview, or other external distribution is
  authorized. The Publication Gate and separate Component Rights Closure remain
  open.

### Files to Check for Future Changes

- `qualification/reference-packs/prepare.mjs`
- `qualification/reference-packs/contract.json`
- `qualification/reference-packs/package-inventory.json`
- `qualification/reference-packs/packed-inventory.json`
- `references/manifest.json`
- `scripts/stage-controlled-package.mjs`
- `scripts/check-package-inventory.mjs`
- `scripts/smoke-exact-profiles.mjs`
- `scripts/smoke-packed-consumer.mjs`
- `npm/src/direct.ts`
- `npm/src/metadata.ts`
- `docs/reference-packs.md`
- `LICENSES.md` and `NOTICE`

Any change to source, dependency, toolchain, WASM, declarations, reference,
compression, manifest, notice, metadata, inventory, or candidate bytes
invalidates the candidate and every dependent validation result.

## November 25, 2026: Combined Worker and Exact-Profile Candidate Reconciliation

### Scope and Decisions

- Merged exact integration tip `34fda413834c6b014ca99a948aabc9555fa2d7a0`
  into `ticket/8-worker-annotator`, preserving ticket #9's controlled exact-pack
  staging and ticket #8's Worker export, protocol, lifecycle, browser harness,
  and shared asset module.
- Direct and Worker continue to share `npm/src/assets.ts` as the single asset
  policy. Package defaults resolve the WASM beside emitted modules and exact
  packs at package-root `references/`; the Worker host resolves each required
  asset once before starting one worker-owned Direct Annotator.
- The exact inventory contracts now cover the combined package, including
  Worker/shared-asset modules and Worker documentation. Controlled smoke and
  clean installed-consumer smoke exercise both Direct and Worker against
  `human-bcr@1` and `mouse-bcr@1`, while retaining pending/unqualified
  provenance and the publication block.
- The provisional ticket #8-only tarball SHA-256
  `c1770d8c11a671e1cc1c397b62073803b5cad52dc20967e29c14320905280f79`
  is invalid after integration and is not valid combined-candidate evidence.

### Candidate and Validation Evidence

- Final combined validation, exact packed inventory, npm/Bun install smoke,
  installed-package Chrome smoke, byte identity, and retained candidate details
  are recorded here only after the merged source is stable and one final
  controlled tarball is packed. Any subsequent source or packed-byte change
  invalidates that evidence and requires a replacement candidate.

### Review Findings and Source Validation

- Independent pre-candidate review found that the Worker host depended on a
  nonstandard browser `close` event, duplicated the Rust-owned Annotation Record
  validator, allowed malformed reference options to escape as raw JavaScript
  errors, and forced Bun through the Node worker compatibility harness. Review
  also rejected a proposed response deadline because ADR 0005 promises bounded
  inputs and deterministic work, not target-dependent wall-clock latency.
- The Worker now keeps only protocol framing/correlation checks, validates public
  reference options into stable `Cdr3poError` envelopes, relies on standard
  browser worker error delivery without adding a target-dependent wall-clock
  annotation deadline, and lets Bun exercise its native `Worker`. The Node
  compatibility harness remains npm/Node-only.
- Focused tests now cover malformed Worker options and isolate reply-correlation
  mutants from record-shape validation. Direct now applies the same typed custom
  reference byte checks, including detached buffers, before loading WASM. For
  the subsequently invalidated first combined candidate, six real Chrome
  module-worker runs against the installed npm and Bun package trees covered
  custom references plus Human and Mouse exact profiles through the
  browser-standard lifecycle; the default Pixi Chrome command remains the
  source-tree custom-reference smoke only.
- The clean installed-tarball consumer now also asserts deterministic FIFO,
  default capacity 64, typed startup failure, and recovery-free terminal
  protocol failure through the packed `worker` export in both npm and Bun
  consumers; it never rebuilds package bytes.
- After these fixes, `pixi run validate` passed, including 38 package tests,
  native/WASM parity digest
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`,
  retained-runtime lifecycle/leak checks, the 29-file software-only inventory,
  declarations, and Chrome Worker smoke. `wasm-tools 1.239.0 validate` also
  accepted the release WASM, and `cargo package --allow-dirty --list` contained
  52 files with npm, exact-reference, controlled-package, and candidate assets
  excluded.

### Post-Candidate Standards Review

- The final independent standards review found two genuine blockers after the
  first combined candidate had passed the then-current candidate checks. The controlled ingestion tool
  accepted contract `output` values that could escape its sibling staging root,
  and Direct could expose raw JavaScript buffer errors where Worker returned a
  typed `Cdr3poError` for the same malformed custom-reference options.
- `qualification/reference-packs/prepare.mjs` now rejects absolute and
  parent-traversing pack output paths before reading or writing controlled
  reference bytes. `npm/src/direct.ts` now normalizes malformed custom
  `BufferSource` inputs and detached storage into typed failures, preserving
  Direct/Worker error equivalence without moving biological validation out of
  Rust.
- Public regression tests exercise both seams. The prior combined tarball
  SHA-256 `9a40764758f06cc4a4673053b2ea2b2a108e8d979778c44326ba17af6ab539c9`
  and all evidence derived from it are invalid. A replacement candidate must be
  built once and fully requalified after these source changes; its identity and
  evidence are recorded only after that process completes.
- Final source rereview also required literal Direct/Worker equivalence for
  malformed reference-option envelopes and failure precedence. Direct now
  validates unsupported profiles, encodings, malformed custom bytes, and
  detached storage before resolving any asset; Worker preflight returns the
  identical `code`, `operation`, `message`, and safe `details` for those shared
  options. Worker-only construction, timeout, protocol, and lifecycle failures
  retain their distinct Worker operations and codes.
- The same rereview tightened fail-closed ordering: all ingestion-contract pack
  output paths are now validated before staging creation or access to any
  controlled input, and a missing top-level Worker `reference` option exactly
  matches Direct before asset resolution. Multi-pack and full-options-envelope
  regressions bind both rules.
- Destructive controlled-path guards now compare both lexical and fully resolved
  candidate identities. Symlinked parent aliases can no
  longer bypass input/output, asset/stage, receipt/stage, package/workspace,
  query/workspace, or tarball/workspace disjointness before `rm` or `rename`.
  Regression fixtures preserve sentinels while proving each alias is rejected.
- The final freeze review found one further derived-path gap: the requested
  output was guarded, but the predictable sibling `.<name>.staging-$PID` path
  was recursively removed without proving it disjoint from caller-controlled
  inputs. Ingestion now protects output, contract, and each raw input from that
  temporary path; controlled package staging likewise protects output, source,
  assets, inventory contract, and receipt. The final output replacement also
  rejects a contract located within the directory it would remove. Fixed-PID
  and direct-overlap regressions prove every protected sentinel or contract
  survives the rejected operation.
- A final review then closed the write-side equivalent: the staging receipt is
  canonically and bidirectionally disjoint from the final output, source root,
  controlled asset root, and inventory contract before any package promotion or
  receipt write. Symlink-parent regressions prove none of those protected bytes
  can be overwritten and that an output nested under the receipt path is also
  rejected.
- Candidate resolution follows existing or dangling symlink leaves component by
  component instead of falling back to a lexical parent when the target is
  absent. Destructive or write targets additionally reject symlink leaves,
  because `rm` removes the link while later `mkdir`, `rename`, or `writeFile`
  would mutate its lexical location. This closes controlled-root and overlap
  bypasses for all ingestion, staging, exact-profile, packed-consumer, report,
  and inventory-workspace paths. The inventory checker preflights its report and
  derived `.inventory-$PID` workspace against the package root, contract,
  report, and tarball before any write or recursive removal.
- Ingestion also reserves `ingestion-receipt.json` and proves every declared
  pack output pairwise disjoint after normalization. Duplicate, equivalent,
  ancestor, or receipt-colliding paths fail before staging cleanup or controlled
  input access.
- A subsequent whole-tree mutation review found three paths outside the initial
  packaging-focused set: canonical manifest output, Chrome's temporary profile,
  and the fixed `npm/dist` rebuild target. All three now require the same
  lexical/resolved containment and reject every symlink component below their
  trusted root before writing, recursive cleanup, browser startup, or TypeScript
  invocation. Existing, dangling, and parent-link regressions prove protected
  targets remain unchanged and that the browser/compiler processes never start
  for rejected paths.
- The resulting final source gate passed with 41 reference/inventory tests, 41
  Direct/Worker package tests, the unchanged native/WASM parity digest
  `4a3da39e49678e64b3bcde0cdbd951638bd76b69e598e87a89d809aab16677b1`,
  retained-runtime lifecycle checks, declarations, the 29-file software-only
  inventory, and source-tree Chrome Worker smoke. `wasm-tools 1.239.0 validate`
  accepted the release WASM; `cargo package --allow-dirty --list` remained 52
  files with npm, exact-reference, controlled-package, and candidate assets
  excluded.

## November 26, 2026: Sealed-Candidate Localhost Browser Validation

### Scope

- Added a tracked Vite browser-example template plus a controlled harness that
  installs the exact retained `@obenno/cdr3po@0.1.0` tarball into a clean project
  under `/data/tmp/opencode`. It never imports repository `npm/src`, runs a
  package rebuild, packs, republishes, uploads, or deploys the candidate.
- Added a localhost-only static server and Playwright/Chrome smoke covering the
  package root, Direct Annotator, Worker Annotator, default and relocated assets,
  Human BCR and Mouse BCR profiles, Annotation Provenance, typed failures,
  FIFO/backpressure, pending/future disposal, cleanup, CSP, MIME, console, and
  network confinement.
- Added `docs/browser-example.md`, visible research-only/publication-blocked UI,
  repository-safe contract tests, controlled Pixi validation tasks, and candidate-
  bound browser inventory contracts. Generated projects, copied WASM/reference
  bytes, queries, mutants, screenshots, reports, and logs remain controlled and
  untracked.

### Key Decisions and Behavior Rules

- `qualification/browser/candidate.json` now binds the immutable 337,811-byte
  final candidate SHA-256
  `f04f6022588327af1320c0a2f1deaa5f7e48873700875be30b351aa02a11eb79`
  to candidate receipt SHA-256
  `40968b64ee80a0cd62c9074e5ba85aee8d52a47dbd2ae56b82c2e54c41115568`,
  package/version, npm integrity, source identity, research-only status, and the
  open Publication Gate. The harness rechecks that binding before and after
  setup, install, asset copy, build, and browser validation phases.
- `qualification/browser/installed-inventory.json` independently freezes all 31
  installed candidate paths and SHA-256 values. Installation output is rejected
  before copying if any file is missing, added, replaced, or drifted; the
  inventory itself is bound to the candidate SHA-256.
- Vite `8.3.5` uses `base: "./"` and copies `public/` bytes as-is. Its tracked
  npm lock freezes the complete bundler dependency graph; controlled setup
  rewrites only the candidate placeholder and installs with `npm ci`. The three
  public package specifiers are externalized and resolved by a generated import
  map to a package-layout-preserving `vendor/cdr3po/` tree. An explicit
  `assets/cdr3po/` tree demonstrates `locateAsset` relocation without rewriting
  sealed package modules, WASM, or exact Reference Packs.
- Browser build verification compares every copied `npm/dist` module plus
  default and relocated WASM/reference copies to the installed tarball, checks
  root/direct/worker import-map entries, rejects source-tree package imports,
  and rejects every HTTP(S) URL in textual output. Exact reference bytes are
  never fetched from an external source.
- The static server binds only `127.0.0.1`, uses explicit ESM/WASM/gzip/FASTA MIME
  types, disables caching, sets same-origin resource policy and `nosniff`, and
  computes the exact CSP SHA-256 needed by the generated inline import map. The
  policy retains `wasm-unsafe-eval`, `worker-src 'self'`, and `connect-src
  'self'` without general `unsafe-eval` or `unsafe-inline`.
- All recursive cleanup/write destinations must stay below
  `/data/tmp/opencode`, reject symlink components, and remain lexically and
  canonically disjoint from the repository, candidate, receipt, contract, query
  root, installed package, and derived staging workspace. Clean project setup is
  staged and atomically renamed; successful validation removes generated
  `node_modules` and copied `public/` bytes while retaining built/evidence output.
- The page does not print query or reference sequence content. It renders stable
  `cdr3po.error/1` envelopes for asset loading, Reference Pack integrity,
  profile-scope mismatch, Worker startup, Worker capacity, and disposed
  lifecycle failures. Disposal is idempotent and a final cleanup stack retires
  every created Direct/Worker instance even if a later assertion fails. The
  page cannot publish `passed` until that stack completes without exception.
- The exact browser phase uses a separate locked Pixi environment with Node
  `22.22.3`, Python `3.14.4`, and Playwright/Playwright Python `1.58.0`. The
  separately installed browser is fail-closed attested at
  `/opt/google/chrome/chrome` as Google Chrome `156.0.8078.47`, and the browser
  evidence records the attested path/version.
- `pixi run validate` includes only repository-safe browser contract tests.
  The four-argument `pixi run browser-example-validate ...` command is the
  separate controlled exact-artifact phase because the tarball, receipt,
  controlled queries, and copied exact sidecars intentionally remain outside
  Git.
- Root `package.json` and `README.md` remain byte-identical to the sealed
  candidate's copies because both belong to its frozen 31-file inventory.
  Browser-specific commands and documentation therefore live in `pixi.toml`,
  `examples/browser/`, and `docs/browser-example.md`, not in candidate-bound
  files.

### Validation Performed

- TDD public seams passed eight repository-safe tests for candidate/receipt
  binding and mutation rejection, explicit MIME mapping, exact import-map CSP
  authorization, lockfile candidate-only rewriting, exact full copied-module
  graph/no external URLs/no source imports, installed-inventory drift,
  controlled integrity-mutant creation, symlink-safe destructive setup, and
  workspace/query overlap rejection before npm starts.
- The complete clean install → Vite build → localhost server → Playwright Python
  `1.58.0` → Google Chrome `156.0.8078.47` path passed against the exact retained
  candidate. Direct initialized asynchronously and annotated synchronously;
  actual ESM module Workers annotated asynchronously with FIFO/backpressure and
  deterministic pending/future disposal. Direct and Worker records were exactly
  equal for controlled Human IGH and Mouse IGH queries.
- Browser evidence recorded successful package-relative and relocated fetches
  for WASM plus both gzip Reference Packs, `application/wasm` and
  `application/gzip` MIME, zero failed requests, zero page errors, zero console
  errors/warnings, and no non-local origin. Both profile records retain
  `PROFILE_NOT_QUALIFIED`; successful execution does not establish Distribution
  Qualification, clinical validation, or publication authority.
- The historical ticket #10 browser evidence remains immutable, and the final
  candidate rerun is retained at
  `/data/tmp/opencode/cdr3po-ticket16-browser-validation-final-1baf66b`. Its machine summary is
  `browser-validation-evidence.json`; detailed Playwright evidence is
  `browser-evidence/playwright/report.json`; the full-page screenshot is
  `browser-evidence/playwright/browser-example.png`. Candidate SHA-256 was
  identical before and after all phases.
- The final rerun's browser-validation log SHA-256 is
  `e94e816cbdd78ae7c75923b251bbbb02888038733b3a1b2c28b2a6afc2920d13`,
  machine-summary SHA-256 is
  `a089cbc168042eac119774f7e108faca7a9618f74986d5415489b81efa5300ba`,
  Playwright report SHA-256 is
  `83e924ed711141c4803c1b11e9581ca6b6e1ec7cdf4506edf92996f9090e3806`,
  and screenshot SHA-256 is
  `87b48c9ffb48fa7b3f7f8fd06ae81fb60e4df94efb5af748c40c2b5d49001a39`.
- After review fixes and governance alignment, final source validation passed
  with log SHA-256
  `f631721d687f542f04e7577047f2b04610bf09b2133c63a4ddc40389f6053523`.
  The final exact-browser run passed with browser-validation log SHA-256
  `635c651d916416de85580e606129cf0256b2721456905d3d8628f4272a6adf8f`,
  machine-summary SHA-256
  `f5438f7ca599e12a4fdcf37ec1f574268896ec707a028e124e2d4d5743a7d814`,
  Playwright report SHA-256
  `7be871edf44ea80674c517935d9181b75ef512f7882c8952e1cbe2c3b8cdb6dc`,
  and screenshot SHA-256
  `87b48c9ffb48fa7b3f7f8fd06ae81fb60e4df94efb5af748c40c2b5d49001a39`.

### Files to Check for Future Changes

- `examples/browser/`
- `docs/browser-example.md`
- `qualification/browser/candidate.json`
- `qualification/browser/installed-inventory.json`
- `scripts/browser-validation-lib.mjs`
- `scripts/setup-browser-example.mjs`
- `scripts/browser-build-contract.mjs`
- `scripts/serve-browser-example.mjs`
- `scripts/run-browser-example-validation.mjs`
- `tests/browser_example.test.mjs`
- `tests/browser_example_smoke.mjs`
- `tests/browser_example_playwright.py`

Any candidate byte, qualification receipt, installed inventory, package graph,
WASM, Reference Pack, profile/query identity, Vite/Playwright behavior, CSP,
static-host contract, or integration-source change requires rerunning the
controlled browser phase. A source change that would alter candidate bytes must
invalidate this evidence rather than rebuild the sealed artifact in this ticket.

### Review Closure

- Independent standards/spec review found three implementation gaps: copied
  transitive ESM modules were not all rehashed, final disposal exceptions could
  not fail a nominal pass, and the controlled browser task used an unlocked npm
  graph plus ambient Playwright/Chrome identities. The fixes above close all
  three without changing or rebuilding the sealed candidate.
- Browser commands remain repository-development tasks in `pixi.toml`; they are
  intentionally absent from the packed `package.json`, packed `README.md`, and
  every other candidate-bound file. Those two source files were restored to the
  exact candidate digests after review exposed drift. Relative to the frozen
  candidate source, this ticket changes only browser-validation tooling,
  documentation outside the packed inventory, and development governance. The
  sealed candidate remains the sole browser subject; any candidate-file source
  change requires a new candidate and full requalification rather than an
  in-place drift waiver.
- Because the immutable packed README necessarily retains its pre-ticket text
  that the browser example was pending, `docs/browser-example.md`,
  `examples/browser/README.md`, and `PRODUCT.md` explicitly identify themselves
  as the current post-candidate browser contract. This resolves the
  documentation chronology without mutating a qualified package byte.
