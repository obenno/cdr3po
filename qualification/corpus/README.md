# `qualification-natural-v1` replay

This directory contains the repository-safe contract and deterministic replay
tooling for the controlled `qualification-natural-v1` Qualification Corpus.
The selected natural nucleotide rows, full OAS downloads, donor values, and
row-level generated manifest remain outside Git and npm pending a separate
corpus release review.

cdr3po is for research use only and is not validated for clinical diagnosis or
treatment.

## Tracked contracts

- `sources.json` pins the 16 approved OAS source filenames, compressed byte
  lengths, SHA-256 digests, OAS run metadata assertions, studies, DOIs,
  BioProjects, filters, stratum order, quota, and human donor cap.
- `replay.mjs` verifies those exact controlled inputs, parses the OAS paired CSV
  format, applies the frozen selection rules, and writes canonical FASTA and
  row-level manifest bytes.
- `identity.json` freezes the expected 300-row output identities. It is safe to
  track because it contains only aggregate counts and content digests, not
  selected sequences, source row IDs, or donor values.

Ordinary controlled qualification must pass `--identity`. The
`--review-new-identity` option intentionally bypasses the frozen-output check
and is only for reviewing a proposed new corpus identity after an approved
source, rule, or implementation change. Do not use it as a qualification pass.

## Controlled input placement

Acquire the files through the approved OAS process; this repository does not
download or redistribute them. In an approved local, self-hosted, or
organization-controlled workspace, arrange the exact files as follows:

```text
<input-root>/
├── human/
│   ├── SRR12875348_1_Paired_All.csv.gz
│   ├── ...
│   └── SRR12875362_1_Paired_All.csv.gz
└── mouse/
    └── SRR11528762_paired.csv.gz
```

The authoritative filenames, hashes, sizes, and expected data-row counts are
in `sources.json`. Do not rename, recompress, normalize, or edit the files. The
tool rejects byte/hash drift, row-count drift, pinned metadata drift, missing
columns, malformed rows, and insufficient stratum quotas.

Do not place controlled inputs under a tracked path. Repository-local
`qualification/corpus/controlled-inputs/`, `controlled-output/`, and
`controlled-workspaces/` are ignored as a last defense, but an approved
external controlled directory is preferred.

## Replay

Run the frozen replay with pinned Node.js through Pixi:

```bash
pixi run node qualification/corpus/replay.mjs \
  --source-manifest qualification/corpus/sources.json \
  --identity qualification/corpus/identity.json \
  --input-root /approved/controlled/qualification-natural-v1/input \
  --output /approved/controlled/qualification-natural-v1/replay
```

The output directory must be empty. Successful output contains:

```text
human-igh.fa
human-igk.fa
human-igl.fa
manifest.json
mouse-igh.fa
mouse-igk.fa
mouse-igl.fa
```

`manifest.json` uses schema `cdr3po.qualification-corpus/1` and retains each
selected row's stable ID, normalized sequence and digest, organism, locus,
source filename, one-based source data-row number, source sequence ID, heavy or
light side, study, DOI, BioProject, OAS attribution, filter evidence, source
identities, and selection implementation identity. It deliberately omits donor
values and unrelated OAS participant/study metadata.

For a controlled determinism check, replay into two newly created directories
and compare all files byte-for-byte. A second run into an existing nonempty
directory is rejected rather than silently mixing evidence.

## Frozen selection rules

The replay:

1. accepts only sources declared as natural observed BCR data from OAS;
2. reads heavy and light sequence columns independently;
3. accepts only heavy `H` and light `K`/`L` loci;
4. requires `productive=T`, `stop_codon=F`, `vj_in_frame=T`, and
   `rev_comp=F`;
5. removes sequence whitespace, uppercases, and permits only `A/C/G/T/N`;
   (`replay.mjs` is frozen at `[ACGTN]+` by `selection_implementation_sha256`
   in `identity.json`, and all 300 selected rows in `qualification-natural-v1`
   contain only `A/C/G/T`; downstream `acgt-regression` qualification in
   `qualification/candidate/prepare.mjs` and `qualification/candidate/qualify.mjs`
   enforces `[ACGT]+`, while IUPAC ambiguity including `N` is covered by the
   separate `ambiguity-conformance` suite. Any future `--review-new-identity`
   rotation intended for `acgt-regression` must remain `N`-free or tighten
   `replay.mjs` to `[ACGT]+` during rotation.)
6. computes SHA-256 over the normalized sequence and globally deduplicates by
   that digest;
7. orders candidates by ASCII sequence digest, source filename, one-based
   source data row, side, and source ID;
8. caps each human donor at five selected rows in each locus stratum; and
9. takes exactly 50 rows in human IGH/IGK/IGL then mouse IGH/IGK/IGL order,
   assigning `natural-v1-<organism>-<locus>-NNN` IDs.

Synthetic, reference-derived, reverse-oriented, nonproductive, stop-codon,
out-of-frame, wrong-locus, empty, malformed, duplicate, or over-cap candidates
cannot satisfy a qualification quota. Repository-safe synthetic analogues test
these rules but never count toward the natural corpus.

## Attribution and release status

The controlled source data are attributed to Observed Antibody Space (OAS),
which states that OAS data are available under CC BY 4.0, and to the original
studies:

- Mor et al. 2021, DOI `10.1371/journal.ppat.1009165`, BioProject
  `PRJNA670581`;
- Alsoussi et al. 2020, DOI `10.4049/jimmunol.2000583`, BioProject
  `PRJNA624801`.

The generated corpus is a selection/modification: cdr3po filters records,
normalizes case/whitespace, deduplicates, caps human donors, and orders rows.
The current release-review state is
`CONTROLLED_ONLY_PENDING_CORPUS_RELEASE_REVIEW`; publication is not authorized.
Technical reproducibility, internal qualification, and the CC BY statement do
not by themselves approve tracking or externally redistributing selected rows.

The corpus and oracle evidence are never npm package inputs. This workflow
contains no network download, upload, publication, registry, hosted-preview, or
external redistribution action.

## Repository-safe validation

```bash
pixi run corpus-replay-test
```

The tests generate only synthetic fixture analogues in temporary directories
and cover normalization and every frozen filter, wrong locus/orientation,
global digest deduplication, human donor cap, exact stratum quotas, stable IDs
and ordering, source hash/row drift, canonical identity drift, natural-source
enforcement, donor-data omission, and two-workspace byte determinism.
