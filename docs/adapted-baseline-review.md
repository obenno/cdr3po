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

cdr3po now applies one typed runtime-owned `iupac-query-preparation/1` policy.
It removes the ECMAScript whitespace set used by AbStitcher's JavaScript `\s`
boundary, including BOM; uppercases and preserves `ACGTRYSWKMBDHVN`; maps every
other non-whitespace Unicode scalar one-for-one to `N`; and rejects an empty
prepared query. Execution, checked-result validation, provenance, CLI, native
ABI, compiled WASM, Direct, and Worker all consume that same prepared value.

The active TRUST4 port no longer performs a second collapse. Its ambiguity-
sensitive helpers reproduce the pinned `v1.1.10` source behavior safely: only
literal `N` is a global-alignment wildcard or k-mer invalidator; local,
extension, and anchor comparisons remain exact; non-`N` ambiguity k-mers use
the pinned masked `-1` code; reverse-complement internals use a safe zero-byte
representation; and literal-`N` contig, D-gene, and complete-VDJ guards are not
broadened. This is a narrow source-aligned compatibility behavior, not generic
IUPAC set, wildcard, or complement semantics.

Repository-safe tests establish the complete public-surface preparation
contract. Final compatibility remains limited to the controlled ambiguity
corpus and fresh 300-row `ACGT` regression bound to exact candidate bytes; the
earlier single-position decision evidence is not final qualification.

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

6. **Resolved in #19: public query preparation now preserves the approved
   ambiguity alphabet.** `iupac-query-preparation/1` preserves
   `RYSWKMBDHVN`, binds execution and validation to one prepared query, and uses
   source-aligned TRUST4 helper behavior rather than generic IUPAC semantics.
   Profile revision 2 remains pending until the exact controlled ambiguity and
   `ACGT` regression evidence chain completes.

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
- Public preparation now matches the approved AbStitcher ambiguity alphabet and
  all repository-safe target seams share one contract. Controlled TRUST4
  evidence still determines the narrow final compatibility claim.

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
