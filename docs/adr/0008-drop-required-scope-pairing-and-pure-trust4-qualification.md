# Drop required organism+locus pairing and align qualification with TRUST4 standalone behavior

Status: accepted

Amends: `docs/adr/0003-limit-first-release-qualification-to-bcr-profiles.md`, `docs/adr/0005-deep-annotation-runtime.md`

## Context

Upstream TRUST4 standalone annotation (`annotator -f <ref.fa> -a <query.fa>`)
takes only the selected reference FASTA and query sequence. Matching a biological
sample to the appropriate reference is the upstream caller's responsibility;
TRUST4 does not require a caller to declare `organism` or `locus` per query, nor
can an annotation runtime biologically verify whether a caller's declared
metadata matches the true origin of a nucleotide sequence.

Through `1.2.0`, cdr3po required callers who supplied any scope metadata to pair
`organism` and `locus` together (`QueryScopeEvidence::Known { organism, locus }`,
CLI `--organism` + `--locus`, JS `{ kind: "known", organism, locus }`, WASM
non-zero `(organism, locus)`), and downgraded built-in profile annotations with
unspecified scope to `unqualified` (`SCOPE_UNVERIFIED`). In practice this caused
CLI users, coding agents, and wrapper integrations to repeatedly ask for receptor
locus / chain type alongside species even though annotation output (`result`) is
bit-for-bit identical and `profile` already determines the loaded reference pack.

## Decision

Starting with `1.3.0` (Compatibility Profile revision `5`, private handshake
`cdr3po.runtime-validation/3`):

1. **Drop required `organism` + `locus` pairing across all targets** (Rust core,
   WASM ABI, JS/TS `/direct` and `/worker`, and native CLI):
   - Callers may omit scope completely (`Unspecified`), supply `organism` alone,
     supply `locus` alone, or supply both `organism` and `locus`.
   - Rust `pub enum QueryScopeEvidence` adds `Organism(Organism)` and
     `Locus(ReceptorLocus)` alongside `Unspecified` and
     `Known { organism, locus }`, plus `from_parts`, `organism`, and `locus`.
   - WASM wire decoding (`parse_scope(organism, locus)`) decodes `organism` (`0`
     = unspecified, `1..=2` = organism) and `locus` (`0` = unspecified, `1..=7`
     = locus) independently.
   - JS/TS `QueryScopeEvidence` accepts `{ kind: "unspecified" }`,
     `{ kind: "known", organism }`, `{ kind: "known", locus }`, and
     `{ kind: "known", organism, locus }`; `{ kind: "known" }` with neither
     field remains `QUERY_INVALID`.
   - Native CLI accepts `--organism` and `--locus` independently in verified
     mode (still rejecting either flag outside verified profile mode).

2. **Preserve fail-fast validation for any supplied scope field:**
   - On a built-in profile, any supplied `organism` that contradicts the
     profile's organism, or any supplied `locus` outside the profile's allowed
     loci, fails with `PROFILE_SCOPE_MISMATCH`.
   - `Cdr3poErrorDetails::Scope` (`locus: Option<ReceptorLocus>`) and
     `Cdr3poErrorDetails::Locus` (`organism: Option<Organism>`) serialize an
     omitted partner field as explicit `null`.

3. **Adopt the TRUST4-aligned qualification model and retire `SCOPE_UNVERIFIED`:**
   - Selecting a qualified built-in profile (`human-bcr` or `mouse-bcr`) is
     sufficient for `qualified` provenance on forward (`rev_comp != "T"`) pure
     `A`/`C`/`G`/`T` queries regardless of whether `organism` or `locus` is
     omitted or supplied.
   - Ambiguous IUPAC queries remain qualified **only** on `human-bcr` with
     explicit `locus == IGH` (either `Locus(Igh)` or `Known { Human, Igh }`) and
     `rev_comp == "F"`, matching the bounded 264-row Human IGH ambiguity corpus;
     all other ambiguous queries and all reverse-aligned (`rev_comp == "T"`)
     results downgrade to `unqualified` with `OUTSIDE_QUALIFIED_SCOPE`.
   - Custom references remain `unqualified` with `CUSTOM_REFERENCE`.
   - `SCOPE_UNVERIFIED` is retired.

4. **Bump private runtime handshake to `cdr3po.runtime-validation/3`:**
   - Replace the split `qualification: { unspecifiedScope, knownScope }`
     handshake object with a single `qualification` contract for the initialized
     reference/profile.
   - Both Rust revalidation and JS Direct/Worker adapters reject
     `cdr3po.runtime-validation/1` and `cdr3po.runtime-validation/2` so stale
     `1.2.0` WASM binaries cannot pair with `1.3.0` JS adapters.

5. **Profile revision & fresh qualification:**
   - Built-in profiles advance to revision `5` (`1.3.0`) in `pending`
     qualification state (`PROFILE_NOT_QUALIFIED`) until fresh candidate and
     distribution qualification completes; the raw `human-bcr@1` and
     `mouse-bcr@1` reference pack bytes remain unchanged.

## Consequences

- Native CLI, Rust library, Direct WASM, and Worker WASM behave consistently
  with upstream TRUST4 standalone invocation: selecting a profile and sequence
  is sufficient without nagging callers for redundant organism/locus pairs.
- Pipelines that already hold sample metadata may still pass `organism`,
  `locus`, or both to retain fail-fast `PROFILE_SCOPE_MISMATCH` checks or
  enable forward Human `IGH` ambiguity qualification.
- Matching biological sample origin to the selected profile remains an explicit
  caller responsibility, documented in user guides and compatibility references.
