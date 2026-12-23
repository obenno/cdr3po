---
title: TRUST4 comparison and compatibility profiles
description: Interpret qualification status across v1.1.0, v1.2.0 and v1.3.0, and review the 564-row TRUST4 v1.1.10 comparison method and attribution.
---

cdr3po v1.2.0 and the standalone `annotator` from [TRUST4 v1.1.10](https://github.com/liulab-dfci/TRUST4/tree/v1.1.10) agreed on all [20 AIRR fields](/cdr3po/reference/output-format/#mapping-to-trust4---outputformat-1-airr-tsv-columns) across 564 test rows. The [release record](https://github.com/obenno/cdr3po/blob/v1.2.0/docs/reference-publication-gate.md#release-acceptance) reports **0 mismatches in 90,240 field comparisons**.

The comparison measures agreement under the conditions tested. It can’t tell you how accurate a gene call will be on a new sample.

## `v1.2.0` qualification evidence

The release tests ran the same inputs twice through each of four cdr3po interfaces: the Rust library, native CLI, Direct WebAssembly and Worker WebAssembly. Each run checked 11,280 values against saved TRUST4 output (564 rows × 20 fields).

| Test set | Rows | Field comparisons | Mismatches |
|---|---:|---:|---:|
| Natural human and mouse BCR sequences | 300 | 48,000 | 0 |
| Human IGH ambiguity tests and controls | 264 | 42,240 | 0 |
| **Total** | **564** | **90,240** | **0** |

The natural test set (`qualification-natural-v1`) contained 300 distinct, forward-oriented B-cell receptor (BCR) sequences with only A/C/G/T bases. For each locus (`IGH`, `IGK` and `IGL`), the set included 50 human and 50 mouse sequences.

The ambiguity tests (`ambiguity-conformance-v1`) used two human `IGH` sequences from the natural set. The 11 IUPAC ambiguity codes and 8 placement classes gave 88 test groups. Each group compared three versions of a sequence: one with the chosen code, one with `N` at the same position and one unchanged. The 264 rows include repeated controls. All results were forward.

## Built-in profiles (`cdr3po.compatibility-profile/1`)

Choose the profile for your sample’s organism. Starting in `v1.3.0` (revision 5, ADR-0008, currently `pending` qualification until fresh release evidence passes), `organism` and `locus` are optional and independent—matching standalone TRUST4 ergonomics—and `SCOPE_UNVERIFIED` is retired. Each profile requires an [exact copy of its reference pack](/cdr3po/guides/reference-packs/) and uses the `iupac-query-preparation/1` and `runtime-limits/2` policies.

| Profile ID | Organism | Taxon | Qualified loci | Reference pack | FASTA policy | Latest qualified (`v1.2.0`) | Current checkout (`v1.3.0`) |
|---|---|---|---|---|---|---|---|
| `human-bcr` | `human` (*Homo sapiens*) | `9606` | `IGH`, `IGK`, `IGL` | `human-bcr@1` | `trust4-human-imgt-c-fasta/1` | `qualified` (rev 4) | `pending` (rev 5) |
| `mouse-bcr` | `mouse` (*Mus musculus*) | `10090` | `IGH`, `IGK`, `IGL` | `mouse-bcr@1` | `trust4-mouse-imgt-c-fasta/1` | `qualified` (rev 4) | `pending` (rev 5) |

## Result-level checks

In v1.1.0, `qualified` meant the organism and locus you supplied matched the selected profile. Version 1.2.0 (revision 4) added per-result orientation and alphabet checks. Version 1.3.0 (revision 5, ADR-0008) drops required `organism`+`locus` pairing and retires `SCOPE_UNVERIFIED`, so once qualified, forward pure-`ACGT` inputs on a built-in profile qualify regardless of whether scope is omitted, partial, or paired. The public record schema stays the same; use `provenance.cdr3poVersion` and `provenance.compatibilityProfile.revision` to distinguish builds.

| Input on a qualified built-in profile (without conflicting scope) | v1.1.0 (rev 3) | v1.2.0 (rev 4) | v1.3.0 (rev 5, once qualified) |
|---|---|---|---|
| A/C/G/T only, `revComp` is `"F"` or `""`, paired known BCR scope | `qualified` | `qualified` | `qualified` |
| A/C/G/T only, `revComp` is `"F"` or `""`, unspecified scope | `unqualified` (`SCOPE_UNVERIFIED`) | `unqualified` (`SCOPE_UNVERIFIED`) | `qualified` |
| A/C/G/T only, `revComp` is `"F"` or `""`, partial scope (`organism` or `locus` only) | Rejected (`QUERY_INVALID` / CLI arg error) | Rejected (`QUERY_INVALID` / CLI arg error) | `qualified` |
| Reverse result (`revComp: "T"`), paired known BCR scope | `qualified` | `unqualified` (`OUTSIDE_QUALIFIED_SCOPE`) | `unqualified` (`OUTSIDE_QUALIFIED_SCOPE`) |
| Reverse result (`revComp: "T"`), unspecified or partial scope | `SCOPE_UNVERIFIED` (unspecified) / Rejected (partial) | `SCOPE_UNVERIFIED` (unspecified) / Rejected (partial) | `unqualified` (`OUTSIDE_QUALIFIED_SCOPE`) |
| Ambiguity, `human-bcr` with paired `human` + `IGH`, `revComp: "F"` | `qualified` | `qualified` | `qualified` |
| Ambiguity, `human-bcr` with locus-only `IGH`, `revComp: "F"` | Rejected (pairing required) | Rejected (pairing required) | `qualified` |
| Other ambiguity (mouse, `IGK`/`IGL`, empty `revComp`), paired known BCR scope | `qualified` | `unqualified` (`OUTSIDE_QUALIFIED_SCOPE`) | `unqualified` (`OUTSIDE_QUALIFIED_SCOPE`) |
| Other ambiguity with unspecified scope or `organism`-only scope | `SCOPE_UNVERIFIED` (unspecified) / Rejected (partial) | `SCOPE_UNVERIFIED` (unspecified) / Rejected (partial) | `unqualified` (`OUTSIDE_QUALIFIED_SCOPE`) |

For example, a mouse IGH sequence containing `N` received `qualified` in v1.1.0 because the organism and locus matched. Versions 1.2.0 and 1.3.0 report `unqualified` because the ambiguity tests covered only human IGH.

For both result-level exclusions in the table, cdr3po returns `reason: "OUTSIDE_QUALIFIED_SCOPE"` and `evidenceId: null`. Any symbol outside `ACGT` in the prepared sequence counts as ambiguous. An empty `revComp` doesn’t establish a forward result.

Keep track of the sample’s biological origin, original input orientation, and whether the sequence was naturally observed. No build can establish those facts from the alignment.

## Explicitly unqualified or unsupported scope

The comparison covers forward human and mouse BCR queries. Check these limits before applying the results to your sample:

- **Reverse orientation.** Reverse-oriented inputs and reverse results (`rev_comp=T`) fall outside the comparison, even if the package reports `qualified`.
- **Ambiguous bases.** The evidence covers only human IGH (`human-bcr` with locus `IGH`) with a forward result (`revComp: "F"`). It excludes mouse sequences with ambiguity, ambiguous `IGK` or `IGL` sequences in either species, and ambiguous queries with unspecified locus.
- **Custom references.** Always yield `qualification.status = "unqualified"` with reason `CUSTOM_REFERENCE`. (On `v1.1.0` and `v1.2.0`, unspecified scope on a built-in profile yielded `SCOPE_UNVERIFIED`; `v1.3.0` retires `SCOPE_UNVERIFIED`.)
- **Mismatched scope.** Both `human-bcr` and `mouse-bcr` reject any supplied T-cell receptor locus (`TRA`, `TRB`, `TRD`, `TRG`) or conflicting organism with `PROFILE_SCOPE_MISMATCH`, whether supplied alone or paired. Only `human` and `mouse` are valid organism values. See [query preparation and errors](/cdr3po/reference/contracts-and-limits/) for invalid inputs.

cdr3po implements the standalone annotation step. It omits partial CDR3 anchor imputation (`--noImpute` in the comparison) and custom IMGT gap descriptors (`--imgtAdditionalGap`). The rest of the TRUST4 pipeline falls outside the port, including read extraction, assembly, the `run-trust4` wrapper and the reporting scripts (`trust-airr.pl`, `trust-barcoderep.pl`, `trust-simplerep.pl`).

> cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

## Upstream TRUST4 baseline & invocation

The release tests used TRUST4 `v1.1.10` at commit [`4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`](https://github.com/liulab-dfci/TRUST4/commit/4032f90b82b3cca6d56aaa7645cc7ee51dd3889c). TRUST4 ran each query in a fresh directory on a single thread with imputation disabled. The `trust4-oracle-isolated-v1` command template was:

```text
LC_ALL=C TZ=UTC annotator -f {reference} -a {query} --fasta --noImpute --outputFormat 1 -t 1 -o {output_prefix}
```

Both tools used the [same FASTA bytes](/cdr3po/guides/reference-packs/): `human_IMGT+C.fa` for `human-bcr@1` and `mouse/mouse_IMGT+C.fa` for `mouse-bcr@1`. The [TRUST4 port map](https://github.com/obenno/cdr3po/blob/v1.2.0/TRUST4_PORT.md) explains how cdr3po aligns sequences, assigns genes and locates junctions.

The comparator uses `sequence_id` to identify rows. It checks the sequence and orientation, gene calls, CIGAR strings, alignments, CDR1 and CDR2, the junction and its translation, productivity, V/J identity and VDJ completeness.

Empty fields count as `null` in the comparison. Identity percentages must match exactly as decimal strings. The 20 fields exclude cdr3po’s coordinates, warnings and provenance.

### Release and regression records

Each release requires its own evidence. Revision 4 uses `cdr3po-1.2.0-bcr-qualification-2026-12-20`. Check the [v1.2.0 publication record](https://github.com/obenno/cdr3po/blob/v1.2.0/docs/reference-publication-gate.md#release-acceptance) for the approved version and archive checksum.

The accepted v1.2.0 archive was built from `ebde0b7`. The [natural corpus identity](https://github.com/obenno/cdr3po/blob/v1.2.0/qualification/corpus/identity.json) and [ambiguity test specification](https://github.com/obenno/cdr3po/blob/v1.2.0/qualification/oracle/ambiguity-contract.json) identify the inputs. The [v1.1.0 acceptance record](https://github.com/obenno/cdr3po/blob/v1.1.0/docs/reference-publication-gate.md#release-acceptance) applies only to the earlier archive built from `6ed4c23`.

In separate tests, Direct and Worker each rejected all 155 deliberately altered responses, for 310 rejections in total. The package also passed checks with npm `11.19.1`, Bun `1.4.2` and Chrome `156.0.8078.47`. These checks don’t count toward the 90,240 field comparisons.

If you’re working from a development checkout, follow the [regression check instructions](https://github.com/obenno/cdr3po/blob/dev/qualification/oracle/golden/RUN_LOG.md#running-verification) to compare the CLI, Direct and Worker with saved TRUST4 results.

## Attribution and citation

The natural sequences came from [Observed Antibody Space](https://opig.stats.ox.ac.uk/webapps/oas/) ([Kovaltsuk et al.](https://doi.org/10.4049/jimmunol.1800708), [Olsen et al.](https://doi.org/10.1002/pro.4205), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). [Mor et al. (2021)](https://doi.org/10.1371/journal.ppat.1009165) contributed the human data and [Alsoussi et al. (2020)](https://doi.org/10.4049/jimmunol.2000583) the mouse data.

The [comparison run log](https://github.com/obenno/cdr3po/blob/dev/qualification/oracle/golden/RUN_LOG.md) explains how the project selected, normalized and deduplicated sequences and generated the ambiguity tests. The [reference pack notices](/cdr3po/reference/licensing-and-notices/) credit the sources of the germline reference data.

For the original annotation method, see the [TRUST4 paper and citation guidance](/cdr3po/getting-started/overview/#trust4-acknowledgment-and-citation).
