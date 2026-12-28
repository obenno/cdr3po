# Deterministic TRUST4 oracle evidence

Every cdr3po release compares its output with the saved TRUST4 `v1.1.10` results
for 564 [golden queries](golden/RUN_LOG.md). Regenerate the snapshot only when
upgrading TRUST4.

cdr3po is for research use only and is not validated for clinical diagnosis or
treatment.

## Qualify a cdr3po release

`qualification/candidate/prepare.mjs` automatically verifies the archived golden
bundle and stages both suites. Supply the usual candidate, receipts, source,
tooling, integration base and output arguments. Production accepts no oracle flags
or external suite files. Keep the new controlled workspace through distribution
qualification. No previous workspace or TRUST4 installation is required.

The Rust library, native CLI, Direct WASM and Worker WASM each run twice. All
90,240 field comparisons must match. Investigate any difference before releasing.
See [ADR-0012](../../docs/adr/0012-golden-oracle-qualification.md).

## Audit the pinned TRUST4 results separately

`oracle-reproduce` is an optional reproducibility check. It leaves the saved
snapshot unchanged and runs separately from release qualification.

Use Linux x86-64 with Pixi (tested with 0.77.1), `/usr/bin/ldd`, and an approved,
writable `/data/tmp/opencode` directory with no symlinks. Run from the repository
root. The first install needs package access or a populated Pixi cache.
Supply `human-bcr@1.fa.gz` and `mouse-bcr@1.fa.gz` from the `references/`
directory of an approved SDK installation (including `@obenno/cdr3po@1.2.0`)
outside Git. Both tasks check the [pack hashes](golden/bundle-manifest.json).
Replace the example path below or pass `--references-dir DIR` to either task.

```sh
export CDR3PO_REFERENCES_DIR=/path/to/sdk/references
pixi install --locked
pixi install --locked --manifest-path qualification/oracle/environment/pixi.toml
pixi run --locked oracle-reproduce
```

The separate Pixi environment pins the upstream executable and its three
Conda libraries. The task checks the [recipe hashes](evidence/checksums.json)
and runs TRUST4 twice on 300 natural and 264 ambiguity queries. Each pass
must match the saved results and the hashes of the commands, per-row outputs
and normalized diagnostics. Success prints a [JSON report](evidence/generation-manifest.json).
Failure exits with status 1 and names the failed phase. If a checksum differs,
check the installation and inputs before considering any baseline change.

By default the task removes its private workspace. Add `--retain` to keep a
successful run under the controlled root. The directory name goes to stderr.
Archive the directory in approved, backed-up storage before local cleanup.
Keep query files, references, raw logs and per-row evidence out of Git and npm.

The receipt covers the committed queries. Dataset selection and reverse-result
searches remain historical. Reproducing the oracle alone grants no release approval.

## Check cdr3po against the golden results

From the repository root, replace the example path with the SDK reference
directory described above. The verifier needs the current native and WASM builds
but can run without the TRUST4 installation. `TMPDIR` places the verifier's
private staging directory under the approved root. The verifier removes it on exit.

```sh
export CDR3PO_REFERENCES_DIR=/path/to/sdk/references
pixi install --locked
pixi run --locked build
pixi run --locked package-build
TMPDIR=/data/tmp/opencode pixi run --locked oracle-verify
```

Expect 11,280 field comparisons with zero mismatches on each of the CLI,
Direct WASM and Worker WASM, plus `crossSurfaceExactMatch: true`. The verifier
exits with status 1 on failure. Release qualification also requires a separate
Rust library check and tests on the exact release package.

## Tracked contract

The historical controlled replay uses the stricter host and workspace checks
below. `contract.json` freezes:

- TRUST4 tag `v1.1.10` and commit
  `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`;
- the Bioconda/Pixi package, executable, lock, package/build receipts, compiler,
  flags, linked-library bytes, explicit Pixi project-root layout, and controlled
  host/kernel/glibc identity;
- exact raw `human-bcr@1` and `mouse-bcr@1` Reference Pack identities;
- the canonical `qualification-natural-v1` identity from ticket #11;
- one isolated query per job with `LC_ALL=C`, `TZ=UTC`, `--fasta`,
  `--noImpute`, `--outputFormat 1`, and one thread;
- the 20-field comparator order, typed absence, and exact canonical-decimal
  representation; and
- timestamp-only stderr normalization plus a commit/reference-specific warning
  allowlist and required line order;
- the Node runtime and replay-source byte identities; and
- the approved controlled evidence-root boundary.

`replay.mjs` hash-checks every supplied controlled input, runs the complete
oracle twice in new empty sibling workspaces with no state shared between run
directories, validates exactly one AIRR header and one row per job, emits
per-row and aggregate evidence, and refuses to publish the staged output unless
both runs are byte-identical at every required seam.
It replaces the child environment with the two pinned variables rather than
inheriting caller settings, rejects malformed UTF-8 in controlled corpus FASTA
and process output, verifies the executing Node and replay-source bytes, and
refuses evidence paths outside—or escaping by symbolic link from—the contract's
approved controlled roots. Each child process has a fixed 16 MiB capture cap
for each piped output stream: a valid one-row AIRR response and short stderr
trace are far smaller, while a runaway process fails before it can exhaust
replay memory.

`build-ambiguity-corpus.mjs` and `ambiguity-replay.mjs` are the sibling ticket
#19 workflow. They generate and replay a separate controlled ambiguity corpus.
Only the reviewed golden snapshot is in Git. Tracked source contains deterministic selection/mutation rules and
repository-safe tests. The workflow binds every `RYSWKMBDHVN` class at each of
eight required placement classes with raw-code/explicit-`N`/unchanged-source
triplets. The production contract is exactly 88 Human IGH groups and 264 rows,
and accepts only `forward-result` oracle output. A bound
`cdr3po.reverse-result-unavailability/1` object records two controlled searches
over 1,200 original/reverse-complement inputs that found zero `rev_comp=T`
results. This proves that no approved reverse-result source was available for the
experiment; it does not qualify reverse-result ambiguity or reverse-oriented
inputs. Mouse ambiguity and IGK/IGL ambiguity also remain outside this
qualification scope.

`ambiguity-contract.json` is the repository-safe identity for that controlled
experiment. It records only contracts, coverage classes, byte counts, and
SHA-256 identities for the generator, replay, corpus, controlled oracle
contract, and deterministic evidence. Keep the full controlled workspace,
references, search rows and raw job files outside Git.
The tracked object includes only the reverse-result search arguments,
counts, and byte identities needed to bind that limitation.

## Controlled inputs

Use only approved local, self-hosted, or organization-controlled storage. The
required inputs are intentionally outside Git and npm:

- pinned executable:
  `/data/tmp/opencode/cdr3po-trust4-pixi-inspect/.pixi/envs/default/bin/annotator`;
- exact human reference:
  `/data/tmp/opencode/cdr3po-research/TRUST4-v1.1.10/human_IMGT+C.fa`;
- exact mouse reference for the frozen 300-row replay:
  `/data/tmp/opencode/cdr3po-research/TRUST4-v1.1.10/mouse/mouse_IMGT+C.fa`;
- canonical ticket #11 corpus directory containing `manifest.json` and six
  FASTA files, for example
  `/data/tmp/opencode/cdr3po-ticket11-final-controlled/run1`; the repository-safe
  frozen identity remains `qualification/corpus/identity.json`.

The replay does not download, upload, publish, stage, mirror, or distribute any
input or output. Do not paste nucleotide sequences into tickets, comments,
documentation, or logs.

## Formal controlled replay

Choose a new or empty output path under an approved controlled root. The tracked
production contract currently permits only `/data/tmp/opencode`; changing that
boundary requires a reviewed contract change and fresh evidence.

```bash
pixi run node qualification/oracle/replay.mjs \
  --contract qualification/oracle/contract.json \
  --corpus-root /data/tmp/opencode/cdr3po-ticket11-final-controlled/run1 \
  --executable /data/tmp/opencode/cdr3po-trust4-pixi-inspect/.pixi/envs/default/bin/annotator \
  --human-reference /data/tmp/opencode/cdr3po-research/TRUST4-v1.1.10/human_IMGT+C.fa \
  --mouse-reference /data/tmp/opencode/cdr3po-research/TRUST4-v1.1.10/mouse/mouse_IMGT+C.fa \
  --evidence-root /data/tmp/opencode/cdr3po-ticket12-oracle
```

The ticket #19 ambiguity replay uses the same executable and exact human
reference with `ambiguity-replay.mjs`, its controlled ambiguity contract, and
its generated Human IGH corpus. It does not accept or attest a Mouse reference;
Mouse ambiguity is outside the accepted qualification scope.

Successful evidence contains:

```text
SUMMARY.md
oracle-manifest.json
runs/
├── run-1/
│   ├── aggregate.jsonl
│   ├── commands.sha256.tsv
│   ├── rows.sha256.tsv
│   ├── stderr.sha256.tsv
│   ├── run.json
│   └── jobs/<stable-id>/...
└── run-2/...
```

The machine manifest records every corpus FASTA byte identity and every stable
row ID plus canonical AIRR, comparator, command, and normalized-stderr digests.
The human summary renders the same corpus FASTA identities. Full AIRR,
comparator, stderr, command, and one-query FASTA evidence remains in the
controlled job directories. Raw stderr is retained; normalized stderr changes
only line endings and one pinned leading TRUST4 timestamp per line. Empty stderr
lines are not normalized away: they are unknown, unallowlisted text and fail the
replay.
The machine manifest records the replay runtime executable/version and exact
`replay.mjs` byte identity so a generator change cannot inherit earlier
evidence identity.

## Repository-safe validation

```bash
pixi run oracle-replay-test
pixi run ambiguity-oracle-replay-test
```

Tests use generated synthetic analogues at the public CLI seam. They cover the
frozen field mapping, exactly-one-row enforcement, typed absence, canonical
decimals, timestamp handling, warning allowlisting and order, exact invocation
pairing, clean child environments, malformed AIRR/stderr/corpus FASTA UTF-8,
replay runtime/source
identity, controlled-root and symbolic-link enforcement, clean staging, input
identity drift, and deliberate AIRR/stderr nondeterminism. Fixture runs use a
separate schema/status and carry an explicit synthetic-only warning; they cannot
be mistaken for production oracle evidence.

The ambiguity replay tests additionally cover the extended FASTA alphabet,
complete triplets and exact code-by-placement coverage, result-orientation
rejection, reverse-result-unavailability schema/search/count validation,
deterministic evidence identity, failed-child and rejected-stderr redaction, and
sequence non-disclosure. Child stdout/stderr is written only to the controlled
staging tree before status or content validation; public failures carry status
and digests, never child payload text, and failed staging remains only under the
approved controlled root for diagnosis.

## Claim and publication boundary

Deterministic upstream oracle evidence is not cdr3po TRUST4 Oracle Parity. It
does not establish Cross-target Conformance, Distribution Qualification,
clinical validity, or publication/redistribution authorization. Exact references
remain subject to the Publication Gate. The [golden snapshot](golden/RUN_LOG.md)
documents its source attribution. Keep all other corpus rows in controlled storage.
