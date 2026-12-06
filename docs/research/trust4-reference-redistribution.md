# Can we redistribute TRUST4’s reference FASTAs?

**Decision:** Both pinned packs are approved for public npm redistribution with the reviewed `NOTICE` and `LICENSES.md`. The accepted review relies on IMGT's data license for its contributions and separate genomic reuse policies for human constant regions. The [project publication gate](../reference-publication-gate.md) still requires a qualified package hash. [IMGT terms][terms] · [CC BY legal code][ccby]

## Which references are at issue?

The [pinned TRUST4 tree][tree] contains six human/mouse receptor reference FASTAs. The `-f` genome-coordinate references and the `--ref` detailed allele references serve different purposes. Only the two `IMGT+C` files are in the cdr3po [pack manifest](../../references/manifest.json); gzip preserves their decompressed bytes. Although the profiles are named `human-bcr` and `mouse-bcr`, both complete files also contain T-cell receptor records. Rights scope follows what a recipient receives. The `Cgene.list` and `human_vdjc.list` text files are build inputs, not additional sequence packs. [TRUST4 usage and reference instructions][readme]

| TRUST4 file(s) | Origin supported by evidence | Redistribution implication |
|---|---|---|
| `human_IMGT+C.fa` | 1,036 IMGT-like V/D/J records and 33 coordinate-bearing constant-region records. Pinned content added August 18, 2020. [Human file commit][human] | Establish IMGT coverage and the separate genomic source of the 33 records. Neither covers the other. |
| `mouse/mouse_IMGT+C.fa` | 1,095 V/D/J records and 51 additional records in the project's mouse C group. Pinned content last changed August 11, 2021. [Mouse file commit][mouse] | The 51 are not from the tested V-QUEST sets. A GENE-DB comparison explains much of this group; the original source is still unconfirmed. |
| `hg19_bcrtcr.fa`, `hg38_bcrtcr.fa` | The maintainer describes joining exons from the named reference genomes using GENCODE annotations, independently of IMGT. [Maintainer's answer, issue 204][coord] | Assess the assembly and annotation sources. These have a better-documented route to reuse than the composites, but the maintainer's answer is about origin, not a rights warranty. |
| `mouse/GRCm38_bcrtcr.fa`, `mouse/GRCm39_bcrtcr.fa` | Separate mouse genome-coordinate files; TRUST4 documents a genome/GTF build and identifies the GRCm39 addition. [Build instructions][readme] · [maintainer, issue 374][m39] | Verify assembly, annotation release, gene list and notices for the chosen file. A README command with an example GTF does not identify the historical input. Neither file is a byte-identical substitute for `mouse_IMGT+C.fa`. |

**Exact file identities checked against upstream:**

| cdr3po pack | Raw bytes | Records | Raw SHA-256 |
|---|---:|---:|---|
| `human-bcr@1` | 346,201 | 1,069 | `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2` |
| `mouse-bcr@1` | 369,194 | 1,146 | `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2` |

Both are from TRUST4 `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c` (`v1.1.10`). The [manifest](../../references/manifest.json) records the compressed identities, file commits and accepted review ID for each pack.

## What the sequence comparisons establish

The two [upstream][vquest-build] [builders][genedb-build] are materially different. One reduces V-QUEST headers to allele names, changes the case of `acgtn`, and appends selected records from a separate coordinate FASTA. The other reads a GENE-DB extract, filters IG/TR and species, shortens headers, and joins or skips adjacent records according to allele name and accession. The latter is the documented route at v1.1.10; the fact that a script ships does not establish that each historical FASTA was built with it.

- **Human V/D/J.** I compared all 1,036 records before the coordinate-bearing tail against seven [IMGT archive releases][archives] from `202005-3` through `202031-2`. The closest of those tested, `202005-3`, accounts for **1,026/1,036** records; 10 occurrences on the TRUST4 side and 43 archive occurrences remain unmatched. Each comparison used a multiset of `(allele ID, sequence)` after the V-QUEST builder's case conversion, retaining gaps and duplicate occurrences. This tests content, not order, file identity or the origin of the 10 differences. No tested archive recreates the human file as a simple reformat.
- **Human C.** Compared with `hg38_bcrtcr.fa` at the [same commit][human], **31/33** match in full header and sequence. The other two are exact prefixes of same-gene coordinate records: `TRAC` is 976 vs. 978 bases and `IGHM` is 1,683 vs. 1,686, with compatible coordinate changes. Those are measured relationships; an intentional trimming step is an inference. The project [records](../../LICENSES.md) GENCODE v31/v32 as unresolved. The v35 example in the [current pinned README][readme] does not settle it.
- **Mouse V/D/J.** In both [archive releases][archives] `202122-1` and `202130-2`, **1,095/1,095** mouse V/D/J records match after the same transformation. Each archive has 48 additional occurrences. This is evidence of a selected subset, and the identical result in two releases illustrates why the comparison cannot identify a unique build date.
- **Mouse C group.** The 51 remaining records include `IGLL1*01`; the group name is the project's packaging classification. I applied the v1.1.10 [GENE-DB builder's record-processing loop][genedb-build] to the [GENE-DB nucleotide file][gene-data]. **43/51** match in allele ID and sequence. Eight did not match: `IGHA*03`, `IGHA*04`, `IGHA*09`, `IGHG3*01`, `IGHG3*03`, `TRAC*02`, `TRBC1*01`, `TRGC3*02`. The tested download was 6,374,178 bytes, SHA-256 `affb8066d8a7ffdfe661ea41a68d4c75ad0cf239f63278c830e6c1d8a31eae5e`; the directory's `RELEASE` file read `202649-1`. A present-day match supports lineage, not permission or proof of a 2021 build; a mismatch does not prove a non-IMGT source. Identify the historical extract and edits before attributing all 51 to one source.

## Which permissions actually apply?

**TRUST4 software.** Its authors added the [root GPL license in March 2021][old-license], then changed the project to MIT in [April 2024][license-change]. A [maintainer clarification][clarification] confirms the software change. For substantial copies of the MIT-covered software, retain the copyright and permission notice. Neither the [license][mit] nor the clarification says the authors owned or received a sublicensable grant for all third-party reference data. The mere presence of a FASTA in a release cannot supply that missing link.

**IMGT scientific data.** IMGT's [central terms][terms] distinguish data/metadata from its tools and services and identify July 1, 2026 as its ELIXIR designation date. [ELIXIR's September 3, 2026 announcement][elixir] independently confirms adoption of CC BY 4.0 for scientific data and metadata. Under [CC BY 4.0 §§2–4][ccby], recipients can reproduce, share and adapt covered material, including commercially. Keep the supplied creator and copyright identification, source and license links, disclaimer notices and a description of changes as applicable; do not impose extra restrictions on recipients' licensed rights or imply endorsement. Trademark rights are not licensed. A nonclinical-use disclaimer in the software documentation should not purport to make CC BY data noncommercial. A separate permission letter is not an ordinary condition of CC BY.

**Historical scope.** IMGT's own [2022 database paper][old-policy] describes the earlier academic/nonprofit CC BY-NC-ND 4.0 and private-sector financial arrangement. The [V-QUEST download README][vq-readme] still states academic research only, and the [GENE-DB download README][gene-readme] still refers private companies to a CNRS agreement. Conversely, today's [archive index][archives] links to the new general terms. There is a reasonable case that the modern offer includes IMGT-owned data still served in the archives. I found no authoritative statement resolving these specific notices for the old extracts, including records that differ from the archives. The issue is what material the current offer covers for **distribution now**; it is not necessary to assume that every use before 2026 was retroactively authorized. Nor do the older pages, by themselves, establish that all current data use remains restricted.

**Genome-derived records.** [GENCODE][gencode] describes its data as open access. [INSDC][insdc] supports unrestricted use and redistribution; [EMBL-EBI][ebi] and [NCBI][ncbi] expressly distinguish their own policies from third-party rights. These are affirmative reuse policies, not evidence that IMGT or TRUST4 can speak for the genomic component. Record the actual genome assembly, annotation release or documented ambiguity, transformations, requested citations, and any specific third-party conditions. No blanket MIT or CC BY designation for the composite follows from those policies.

## Component review for public npm — December 3, 2026

**Review prepared by:** OpenAI assistant, at the maintainer's request. **Accepted record:** `trust4-npm-rights-review-2026-12-03`. Scope: the two raw hashes above in deterministic gzip sidecars for `@obenno/cdr3po`, including the IG and TR records. The requester's decision follows the component findings below.

| Component | Recommendation and evidence | Residual uncertainty |
|---|---|---|
| Human IMGT V/D/J | **Approve with IMGT attribution.** All ten differences from V-QUEST `202005-3` have the same allele ID in that archive. Two have identical nucleotides once dots are removed; eight also differ in nucleotides or boundaries. Combined with the [maintainer's identification of the human reference][human-origin] and the other 1,026 matches, the evidence supports treating these as historical IMGT-derived records with changes disclosed. | No exact original release or edit history for the eight. Do not claim they are identical to a modern extract. |
| Mouse IMGT V/D/J | **Approve with IMGT attribution.** All 1,095 allele/sequence pairs match in two historical V-QUEST sets after TRUST4's documented header and case conversion. | Selection is established; a unique release date is not. |
| Human coordinate-derived C | **Approve on the GRCh38/GENCODE/INSDC basis.** The maintainer identifies the genome and exon-joining method. All 33 records are accounted for by the coordinate file: 31 exact and two shorter prefixes. GENCODE's policy covers the project's data generally and INSDC permits redistribution. Credit GENCODE, the Genome Reference Consortium and the submission; disclose both trims. | The exact GENCODE v31/v32 input and assembly patch level are unknown. No different term for either candidate release was identified. Preserve third-party caveats; do not label this group CC BY or MIT. |
| Mouse C group | **Approve with IMGT attribution.** In the [December 27, 2021 GENE-DB snapshot][mouse-202151], all 51 match by allele name and nucleotide sequence after removing alignment dots, including the eight that failed the current gapped comparison. Together with the 43 current gapped matches and the TRUST4 builder, this supports attributing the group to GENE-DB. | Only two match the historical ungapped file with dots preserved. The independently retained snapshot postdates the August 2021 TRUST4 change; it does not establish the original build input or every historical gap position. |

**Reproduction of the 51/51 comparison:** At archive Git commit `22e51cf666b42b99b110a2aeb65d4de66b2cb7f2`, verify SHA-256 `e87d58f2dc0c8a06eded804533257ca744fade3f13bd40b02618381ed0737854` for `IMGTGENEDB-ReferenceSequences.fasta-nt-WithoutGaps-F+ORF+allP` in the linked release directory. Apply the pinned TRUST4 GENE-DB builder's mouse record loop to that input. Compare the 51 mouse C-group `(allele ID, sequence)` pairs as multisets, first unchanged (2), then removing only literal `.` from both sequence strings (51). The full raw pack hash stays unchanged. The archive supplies provenance evidence only; the licensor statement is [IMGT's][terms].

**Which terms govern:** For distribution today, the recommended interpretation is that IMGT's explicit offer for scientific data to public and private users covers the identified IMGT contributions. [ELIXIR][elixir] confirms that a deliberate license change occurred. The older V-QUEST and GENE-DB READMEs and academic-only policy are contrary evidence; neither addresses the later general data grant. No verification of earlier distributors' compliance or retroactive license is implied. Under CC BY §§2–4, npm and commercial downstream recipients receive the licensor's own offer to share and adapt, subject to attribution. Preserve it through registry copies, caching, backups and downstream redistribution; cdr3po does not claim to sublicense third-party data or grant npm additional rights in them. The nonclinical-use statement concerns cdr3po's validation and imposes no additional restriction on CC BY data. [License][ccby] · [registry terms][npm]

**Project sign-off: approved for public npm redistribution.** The project requester accepted all four component recommendations above for `human-bcr@1` and `mouse-bcr@1` in `@obenno/cdr3po`. Approval was given in this conversation (December 4, 2026, session date); no personal name or handle was supplied. The decision is recorded under `trust4-npm-rights-review-2026-12-03`, the ID of the review accepted by the requester:

> I accept your recommendation - approve both TRUST4 reference packs for public npm redistribution with the updated NOTICE and LICENSES.md

The approval covers the two raw SHA-256 identities above, their pinned gzip sidecars, and the finalized release notice bytes (updated on December 6, 2026 to remove stale pre-approval wording while preserving all required credits, licenses, provenance, modification, no-endorsement, and research-only clauses): `NOTICE` SHA-256 `f3cddeece4fb34448845cb4d33d7b074eff1fe7b5a2c325b73d1432a37d28389` (superseding prep draft `3feb300d5ac42a3330cba7f9f870f551e4fea3a10774b9f4bcac251385bf07d3`); `LICENSES.md` SHA-256 `18757033e005d893ff2b671d7648f16af205fd2b7ee2251598e3f92508659b0c` (superseding prep draft `8d33c0db138a8eaa15bfc9ba06ae34e82c75f0f9c7a3be67ea27095fec4d912c`). OAS and oracle material remain outside this decision.

### Optional further inquiries

The first two contacts below are optional if the review is reopened under [ADR-0007](../adr/0007-accept-published-reference-rights-evidence.md). Exact packs remain in controlled staging pending qualification. [npm's terms][npm] cover registry activities including providing, copying, publishing, analyzing, caching and backing up the package.

1. **IMGT/CNRS (contact: `contact-imgt@igh.cnrs.fr`):** Ask which terms govern the two historical files for distribution today. Supply the upstream paths, commits, hashes and record-group descriptions above; no attachment is needed. Ask whether the CC BY offer covers IMGT's contributions after allele selection, header reduction, case changes, ordering and grouping, and which records are excluded. Ask explicitly about the two download READMEs, private/commercial recipients, public npm hosting and downstream redistribution, and required credit. Request the response from the office authorized to speak for the covered rights.
2. **TRUST4 maintainers:** Request the 2020 human and 2021 mouse source releases or retained build manifests, especially the 10 unmatched human occurrences in the closest tested archive, the two human prefixes, and the eight unresolved mouse C matches. Ask about actual third-party permissions, if any, and their scope. Maintainers can supply build history even where another party must confirm rights.
3. **Project release approver:** Map the evidence and notices to all components and the tarball under the [existing checklist](../reference-publication-gate.md). If coverage is narrower than needed, a code-only, user-supplied-reference package or a newly built and independently documented pack is an alternative product decision. Either changes the current exact-bundle commitment. A replacement pack needs its own identity and fresh qualification; it cannot inherit the exact packs' compatibility claims.

[tree]: https://github.com/liulab-dfci/TRUST4/tree/4032f90b82b3cca6d56aaa7645cc7ee51dd3889c
[readme]: https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/README.md#build-custom-vjc-gene-database-files-for--f-and---ref
[mit]: https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/LICENSE.txt
[old-license]: https://github.com/liulab-dfci/TRUST4/commit/f673564a44c6
[license-change]: https://github.com/liulab-dfci/TRUST4/commit/d19bb3a657ba
[clarification]: https://github.com/liulab-dfci/TRUST4/issues/348#issuecomment-2649053647
[coord]: https://github.com/liulab-dfci/TRUST4/issues/204#issuecomment-1652853600
[m39]: https://github.com/liulab-dfci/TRUST4/issues/374#issuecomment-3168332471
[human]: https://github.com/liulab-dfci/TRUST4/commit/3ba7cac983ca110eb06d6759085e990440886a09
[mouse]: https://github.com/liulab-dfci/TRUST4/commit/cfc3f59a1969a329a075f116e422140ba8436653
[vquest-build]: https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/BuildImgtVquestAnnot.pl
[genedb-build]: https://github.com/liulab-dfci/TRUST4/blob/v1.1.10/BuildImgtAnnot.pl
[terms]: https://www.imgt.org/about/termsofuse.php
[elixir]: https://elixir-europe.org/news/IMGT
[ccby]: https://creativecommons.org/licenses/by/4.0/legalcode.en
[old-policy]: https://doi.org/10.1093/nar/gkab1136
[vq-readme]: https://www.imgt.org/download/V-QUEST/README.txt
[gene-readme]: https://www.imgt.org/download/GENE-DB/README.txt
[archives]: https://www.imgt.org/download/V-QUEST/archives/
[gene-data]: https://www.imgt.org/download/GENE-DB/
[mouse-202151]: https://github.com/JamieHeather/genedb-releases/tree/22e51cf666b42b99b110a2aeb65d4de66b2cb7f2/releases/2021-12-27_JH-GeneDL_202151-7
[human-origin]: https://github.com/liulab-dfci/TRUST4/issues/108#issuecomment-1000001353
[gencode]: https://www.gencodegenes.org/pages/data_access
[insdc]: https://www.insdc.org/nucleotide-sequence-database-policies-2002/
[ebi]: https://www.ebi.ac.uk/about/terms-of-use/
[ncbi]: https://www.ncbi.nlm.nih.gov/home/about/policies/
[npm]: https://docs.npmjs.com/policies/open-source-terms/
