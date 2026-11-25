# Adapted AbStitcher Baseline Review

## Review Boundary

This review compares cdr3po against AbStitcher commit
`71105c308ebff1a711f6b348ee6fe9dee29a4ec0`, using a local checkout verified at
that exact commit. The inherited AbStitcher implementation targets TRUST4 `v1.1.9` commit
`40373e451152750c8bd4371bc6458685223f1800`.

The review covers source mapping, correctness and determinism, query and
reference normalization, FASTA parsing, malformed input, panic and integer
safety, resource use, the low-level C/WASM ABI, native CLI behavior, comparator
behavior, target configuration, historical prototype code, public interfaces,
and public-seam test coverage. It does not establish biological parity beyond
the evidence boundary in `TRUST4_PORT.md`.

## Adapted-Area Inventory

| cdr3po area | Pinned AbStitcher source | Classification |
| --- | --- | --- |
| `src/trust4/align_algo.rs` | `packages/annotator-rs/src/trust4/align_algo.rs` | Byte-identical. |
| `src/trust4/port.rs` | `packages/annotator-rs/src/trust4/port.rs` | Byte-identical. |
| `src/trust4/mod.rs` | `packages/annotator-rs/src/trust4/mod.rs` | Byte-identical. |
| `src/trust4/seq_set.rs` | `packages/annotator-rs/src/trust4/seq_set.rs` | Source is identical except for the `annotate_read` status comment, which changed from “unwired” to active; executable behavior is unchanged. |
| `src/lib.rs` | `packages/annotator-rs/src/lib.rs` | Inherited reference parsing, normalization, and assignment-first prototype; cdr3po intentionally added the typed contract export, hid prototype types/functions, and moved comparator access behind a native-only bridge. |
| `src/compare_trust4.rs` plus `src/bin/compare-trust4.rs` | `packages/annotator-rs/src/bin/compare-trust4.rs` | Comparator body is source-equivalent after module extraction and crate-path normalization; cdr3po keeps only process exit handling in the binary. |
| `src/main.rs` | `packages/annotator-rs/src/main.rs` | Intentional crate/binary rename and typed engine-error conversion; argument and annotation flow otherwise retained. |
| `src/json_contract.rs` | `packages/annotator-rs/src/json_contract.rs` | Intentionally replaced hand-built JSON with the Rust-owned checked `AnnotationResult`; segment/database entry points remain as inherited construction paths. |
| `src/wasm.rs` | `packages/annotator-rs/src/wasm.rs` | Intentional ABI rename plus explicit allocator layout, zero-length rejection, and documented unsafe ownership contracts. |
| `src/contract.rs` | no upstream Rust counterpart | cdr3po-specific typed result, validation, JSON round trip, retained `Annotator`, and canonical public query normalization. It adapts validation responsibilities that previously lived in AbStitcher’s TypeScript boundary. |
| `tests/annotator_cli.rs` | `packages/annotator-rs/tests/annotator_cli.rs` | Inherited positive CLI tests plus cdr3po contract/error and normalization coverage. |
| `tests/annotation_contract.rs` | no upstream Rust counterpart | cdr3po-specific public Rust contract tests. |
| `tests/wasm_abi.rs` | no upstream Rust counterpart | cdr3po-specific native exercise of the C/WASM ownership ABI. |
| `tests/wasm_parity.mjs` | no equivalent in `annotator-rs` | cdr3po-specific compiled native/WASM exact-result and deliberate-mutant check. |
| `tests/fixtures/trust4_port_toy.fa` | `packages/annotator-rs/tests/fixtures/trust4_port_toy.fa` | Byte-identical repository-safe synthetic fixture. |
| `Cargo.toml`, `pixi.toml`, `Cargo.lock` | upstream Cargo package plus cdr3po build setup | Intentional product-neutral rename, Rust-owned serde contract, comparator binary, package exclusions, pinned native/WASM toolchain, and validation tasks. |
| `README.md`, `TRUST4_PORT.md`, `NOTICE` | adapted upstream docs and provenance | Intentional cdr3po scope, status, interface, and attribution records. |

## Intentional Differences

- Product and symbol names changed from AbStitcher to cdr3po.
- The public contract is a strict Rust type shared by library, CLI, and WASM;
  hand-built JSON is no longer an independent contract.
- A reusable `Annotator` retains the parsed/indexed TRUST4 context.
- The assignment-first prototype is crate-private and native-only; it remains
  solely for diagnostic comparison.
- The comparator is a private library module with a thin process adapter.
- The C ABI uses explicit allocation layouts and declares pointer-consuming
  functions unsafe.
- cdr3po adds native/WASM exact-result checks and records the upstream evidence
  boundary without importing AbStitcher product policy or controlled data.

## Corrected Unexplained Drift

AbStitcher’s public request preparation removes query whitespace before DNA
normalization. The initial cdr3po Rust boundaries called `normalize_dna`
directly, which converted spaces, tabs, and newlines into `N`. The same formatted
query therefore changed length, coordinates, junction calls, and complete-VDJ
state.

cdr3po now has one canonical public-query normalization helper that removes the
ECMAScript whitespace set used by AbStitcher's JavaScript `\s` boundary,
including a byte-order mark, and then applies inherited DNA normalization;
other Unicode separators retain inherited conversion to `N`. The retained
`Annotator`, checked-result validator, CLI/segment path, and low-level WASM path
all use that rule. Public-seam regression tests prove that a whitespace-formatted
query produces the exact canonical result through Rust, CLI, native C/WASM ABI,
and compiled native/WASM surfaces. This restores the adapted boundary behavior
without changing the source-aligned TRUST4 modules or making a new parity claim.
The same shared boundary now rejects a query that is empty after canonical
whitespace removal, matching AbStitcher's required-sequence check instead of
returning a successful zero-length annotation.

This correction is deliberately limited to whitespace and required-sequence
handling. AbStitcher's TypeScript normalizer preserves IUPAC ambiguity codes
`RYSWKMBDHVN`, while the inherited Rust `normalize_dna` keeps only `ATCG` and
collapses every other symbol to `N`. That remaining annotation-affecting drift
requires an explicit alphabet decision and oracle evidence; it is tracked in
[#19](https://github.com/obenno/cdr3po/issues/19).

## Findings

### Blocking

No new blocker beyond already-tracked release dependencies was found. The
current implementation is not release-qualified: the approved release remains
blocked by the architecture migration, TRUST4 `v1.1.10` reconciliation, exact
profile/reference work, and formal qualification tracked under #3 through #14.

### Required

1. **Reference and query inputs have no runtime resource limits.** The native
   CLI and comparator read whole files, the C/WASM ABI accepts unbounded
   NUL-terminated inputs, reference indexing scales with all reference k-mers,
   and inherited alignment helpers allocate products of sequence lengths.
   Oversized or adversarial inputs can exhaust memory or overflow intermediate
   length/score arithmetic before the process or WASM instance fails. This is
   parity-sensitive because arbitrary limits at inherited algorithm seams can
   alter accepted inputs. Tracked in [#16](https://github.com/obenno/cdr3po/issues/16)
   and architecturally owned by #3/#4.

2. **The general reference FASTA parsers are permissive rather than validating.**
   They accept sequence text before the first header, empty headers, empty
   records, comment-like lines, and unsupported symbols; unsupported symbols
   are silently normalized to `N`, and unsupported combined-record names are
   silently discarded. This can turn malformed or wrong-profile reference bytes
   into a valid but different annotation context. Exact Reference Pack loading
   must reject malformed content before normalization while preserving exact-byte
   identity. Tracked in [#15](https://github.com/obenno/cdr3po/issues/15)
   and architecturally owned by #3/#4/#6.

3. **Low-level ABI safety depends entirely on a correct foreign caller.** Null
   and invalid UTF-8 inputs return JSON errors, and allocator ownership is
   documented, but invalid/non-NUL pointers, wrong lengths, double frees, or
   foreign pointers remain undefined behavior by contract. The compiled-WASM
   test covers one success lifecycle only; it does not exercise repeated calls,
   allocation failure, malformed UTF-8, error cleanup, or memory-growth views.
   The intended high-level package must encapsulate this ABI and qualify its
   lifecycle rather than expose pointer management. Tracked in
   [#17](https://github.com/obenno/cdr3po/issues/17) and aligns with #4, #7,
   and #8.

4. **Public engine internals remain broader and shallower than the intended
   module boundary.** `trust4`, `json_contract`, raw germline types, parser
   functions, and low-level ABI functions are public; the CLI/segment path also
   reconstructs a context instead of using the retained `Annotator`. The
   historical assignment-first implementation remains a large dead/prototype
   body in `src/lib.rs` for comparator diagnostics. These interfaces invite
   callers to bypass the checked runtime and duplicate construction policy.
   Existing architecture tickets #3 and #4 already require a deep private
   Annotation Runtime, adapter migration, and prototype disposition.

5. **Mutation and negative coverage is too shallow for a compatibility gate.**
   Current tests strongly cover one safe fixture and exact native/WASM equality,
   but the deliberate mutant changes only `queryLength`. Missing public-seam
   coverage includes strict reference rejection, empty/oversized queries,
   malformed UTF-8 across compiled WASM, repeated construction/annotation/free
   cycles, allocator failure, comparator malformed files, deterministic repeated
   outputs, and mutants across calls, coordinates, AIRR fields, orientation,
   junctions, and warnings. Tracked in
   [#18](https://github.com/obenno/cdr3po/issues/18); release qualification
   remains owned by #12–#14.

6. **Public query normalization collapses supported IUPAC ambiguity codes.**
   AbStitcher's request preparation preserves `RYSWKMBDHVN`, but cdr3po's
   inherited Rust normalizer converts those symbols to `N` before annotation and
   validates the result against that collapsed query. This can alter exact-match,
   alignment, coordinate, and AIRR behavior for ambiguous input. Changing it is
   parity-sensitive and requires a defined runtime alphabet plus pinned oracle
   comparison. Tracked in
   [#19](https://github.com/obenno/cdr3po/issues/19) and architecturally owned by
   #3/#4/#12/#13.

### Suggestions

- Keep strict Clippy out of the release gate until inherited source-shape lints
  can be reviewed with oracle evidence; do not churn parity-sensitive code for
  style alone.
- After the runtime migration, remove `json_contract` pass-through construction
  paths and the assignment-first prototype when no diagnostic depends on them.
- Keep comparator singleton mode strict and separate from diagnostic batch
  tie-breaking; its exact AIRR header, row-order, duplicate-ID, and field-count
  checks are appropriate qualification behavior.

## Determinism, Panic, and Integer Review

- No randomness, wall-clock input, parallel iteration, or filesystem-order
  dependence appears in the active annotation path. Candidate and overlap order
  is explicitly sorted with deterministic tie-break fields; hash maps are used
  for keyed lookup/index buckets rather than output iteration.
- Production `expect`/`unreachable!` calls in the active TRUST4 module guard
  locally established invariants and are unchanged from the pinned AbStitcher
  source. They remain candidates for fuzzing, not for an unproven parity rewrite.
- The active alignment and overlap code contains unchecked length products,
  `usize`/`isize`/`i32` casts, and score arithmetic. Ordinary biological inputs
  are far below those bounds, but unbounded public inputs make the assumptions
  externally reachable; #16 must define checked limits before release.
- `AnnotationResult` checks engine identity, normalized sequence identity,
  length, flags, and 1-based query-coordinate bounds. Reference coordinates are
  checked for nonzero ordering but cannot yet be bounded against a retained
  public reference descriptor; the planned runtime/profile provenance should
  supply that authority.
- Public normalization is deterministic but not yet semantically equivalent to
  AbStitcher for IUPAC ambiguity codes; #19 owns the required evidence and
  cross-target contract decision.

## Test-Gap Consequences

The current toy fixture proves adapter conformance, not TRUST4 compatibility or
input robustness. Future work should preserve three distinct suites:

1. repository-safe unit and public-seam regression tests;
2. native/WASM lifecycle, malformed-input, resource-limit, and mutation tests;
3. controlled, provenance-bound TRUST4 oracle qualification against exact
   references and the approved corpus.

Combining these would either weaken release evidence or encourage controlled
biological data to enter Git.

## Architectural Consequences

- One deep Annotation Runtime should own query preparation, validated Reference
  Pack loading, limits, context retention, annotation, checked result creation,
  and typed failures.
- Native CLI, comparator, low-level WASM, Direct Annotator, and Worker Annotator
  should be thin adapters over that runtime.
- Reference parsing must separate exact-byte identity from validated biological
  interpretation; normalization must not hide malformed controlled packs.
- Resource limits and error codes must be shared across native and WASM targets
  and tested at public seams.
- Qualification remains an evidence producer outside the runtime, and
  publication/rights policy remains outside the biological engine.
