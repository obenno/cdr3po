# Deterministic TRUST4 oracle evidence

This directory contains repository-safe contracts and tooling for generating the
pinned TRUST4 `v1.1.10` standalone annotation oracle used by later cdr3po
qualification. It does not contain exact references, selected natural query
rows, TRUST4 binaries, or oracle output.

cdr3po is for research use only and is not validated for clinical diagnosis or
treatment.

## Tracked contract

`contract.json` freezes:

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
#19 workflow. They preserve the frozen `replay.mjs` bytes while generating and
replaying a separate controlled ambiguity corpus. The corpus records remain
outside Git; tracked source contains deterministic selection/mutation rules and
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
contract, and deterministic evidence. Controlled paths, queries, generated
sequences, references, search rows, and row-level oracle outputs remain outside
Git. The tracked object includes only the reverse-result search arguments,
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
remain subject to the Publication Gate, and selected natural corpus rows remain
controlled-only pending separate corpus release review.
