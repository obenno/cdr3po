---
title: How cdr3po compares with TRUST4
description: See how release tests compare cdr3po with saved TRUST4 results for 564 queries and what the comparison can establish.
---

The release tests ask one question: **Does cdr3po return the same values as TRUST4 for the test sequences?** Agreement establishes that the two programs produced the same values for the fields and cases tested.

When you submit a sequence, cdr3po annotates it against your chosen reference. It does not run TRUST4 on your sequence or verify that the sequence accurately represents your sample. You are responsible for interpreting the annotation.

## How release testing works

1. **Save the expected results once per TRUST4 version.** Run the pinned standalone TRUST4 annotator twice on the same queries with the same references. The outputs must agree in both runs. Save the queries, expected results and checksums in the [golden oracle](https://github.com/obenno/cdr3po/blob/v1.4.0/qualification/oracle/golden/RUN_LOG.md). Regenerate it only when upgrading TRUST4.
2. **Test each cdr3po release.** Verify the saved files and reference checksums. Run each query twice through the Rust library, native CLI, Direct WebAssembly and Worker WebAssembly.
3. **Require an exact match.** Compare [20 AIRR fields](/cdr3po/reference/output-format/#mapping-to-trust4---outputformat-1-airr-tsv-columns) per result. All 90,240 comparisons must match. Missing or extra rows, crashes, inconsistent repeats and unexpected warnings also fail the check.

| Test set | Cases | What the cases test |
|---|---:|---|
| Natural BCR sequences | 300 | 50 forward sequences per combination of human or mouse and `IGH`, `IGK` or `IGL`. Each contains only A, C, G and T. |
| Ambiguous bases and controls | 264 | 88 groups based on two human `IGH` sequences. Each group tests an ambiguity code, an `N` at the same position and the original sequence. |

### Comparison results for 1.4.0

The local regression run for 1.4.0 produced **zero mismatches**. The Rust library, native CLI, Direct WASM and Worker WASM returned identical records across both runs. The comparison used the source build. The release process checks the packaged software separately.

| Test set | Field comparisons | Mismatches |
|---|---:|---:|
| Natural human and mouse BCR sequences | 48,000 | 0 |
| Human IGH ambiguity cases and controls | 42,240 | 0 |
| **Total** | **90,240** | **0** |

The total counts repeated checks: **564 cases × 20 fields × 4 interfaces × 2 runs**. The 264 ambiguity cases include repeated controls. Agreement on these cases cannot establish accuracy for every possible sequence.

Separate tests check that Direct and Worker each reject 146 deliberately altered responses. Distribution tests check the packaged software in npm, Bun and a browser. These checks do not add to the field count.

## Built-in profiles (`cdr3po.compatibility-profile/2`)

Choose a profile that matches the organism your sample came from. Both profiles use revision 5 in cdr3po 1.4.0. Each requires its [exact Reference Pack](/cdr3po/guides/reference-packs/) and supports BCR loci `IGH`, `IGK` and `IGL`.

| Profile ID | Organism (taxon ID) | Reference Pack | FASTA policy |
|---|---|---|---|
| `human-bcr` | `human` (*Homo sapiens*, `9606`) | `human-bcr@1` | `trust4-human-imgt-c-fasta/1` |
| `mouse-bcr` | `mouse` (*Mus musculus*, `10090`) | `mouse-bcr@1` | `trust4-mouse-imgt-c-fasta/1` |

## What the tests leave out

Tests of ambiguous bases cover forward human `IGH` examples only. They do not cover mouse sequences with ambiguity, ambiguous `IGK` or `IGL` queries, or reverse results. The release comparison uses the exact built-in packs. It makes no claim about custom references.

For your own analysis, keep the [annotation record](/cdr3po/reference/output-format/). It identifies the software, profile and reference checksum. Release tests do not assign a score or a status to your annotation.

You must verify your sample's biological origin and original orientation. An empty `revComp` value does not establish a forward alignment. Reverse-oriented inputs fall outside the test set even when the runtime cannot detect them.

The comparison covers the standalone annotation step. It excludes partial CDR3 anchor imputation, custom IMGT gap descriptors, read extraction, assembly, the `run-trust4` wrapper and reporting scripts.

> cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

## Upstream TRUST4 baseline & invocation

The saved results use TRUST4 `v1.1.10` at commit [`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`](https://github.com/liulab-dfci/TRUST4/commit/4032f90b82b3cca6d56aaa7645cc7ee51dd3889c). Each query ran in an isolated directory with one thread and imputation disabled:

```text
LC_ALL=C TZ=UTC annotator -f {reference} -a {query} --fasta --noImpute --outputFormat 1 -t 1 -o {output_prefix}
```

Both tools use the [same FASTA bytes](/cdr3po/guides/reference-packs/): `human_IMGT+C.fa` for `human-bcr@1` and `mouse/mouse_IMGT+C.fa` for `mouse-bcr@1`.

The comparator matches rows by `sequence_id` and checks their order. Empty fields count as `null`. Identity percentages must match exactly as decimal strings. The 20 fields exclude cdr3po's coordinates, warnings and provenance.

## Attribution and citation

The natural sequences came from [Observed Antibody Space](https://opig.stats.ox.ac.uk/webapps/oas/) ([Kovaltsuk et al.](https://doi.org/10.4049/jimmunol.1800708), [Olsen et al.](https://doi.org/10.1002/pro.4205), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). [Mor et al. (2021)](https://doi.org/10.1371/journal.ppat.1009165) contributed the human data and [Alsoussi et al. (2020)](https://doi.org/10.4049/jimmunol.2000583) the mouse data.

See the [comparison run log](https://github.com/obenno/cdr3po/blob/v1.4.0/qualification/oracle/golden/RUN_LOG.md) for data selection and modifications, the [reference notices](/cdr3po/reference/licensing-and-notices/) for germline data credits, and the [TRUST4 paper and citation guidance](/cdr3po/getting-started/overview/#trust4-acknowledgment-and-citation) for the original method.
