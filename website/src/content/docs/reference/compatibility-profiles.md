---
title: Compatibility Profiles & Parity
description: Qualified v1.1.0 profiles, TRUST4 v1.1.10 oracle evidence, and explicitly unqualified or unported behavior.
---

Compatibility claims in `cdr3po` are stated narrowly and bound to an exact upstream TRUST4 commit, exact reference bytes, an exact oracle invocation, an exact corpus, and an exact 20-field comparator contract.

## Built-in Profiles (`cdr3po.compatibility-profile/1`, revision `3`)

| Profile ID | Organism | Taxon | Qualified Loci | Reference Pack | FASTA Policy | Status (`v1.1.0`) |
|---|---|---|---|---|---|---|
| `human-bcr` | `human` (*Homo sapiens*) | `9606` | `IGH`, `IGK`, `IGL` | `human-bcr@1` | `trust4-human-imgt-c-fasta/1` | `qualified` |
| `mouse-bcr` | `mouse` (*Mus musculus*) | `10090` | `IGH`, `IGK`, `IGL` | `mouse-bcr@1` | `trust4-mouse-imgt-c-fasta/1` | `qualified` |

## Upstream TRUST4 Baseline & Invocation

- **Upstream repository & version:** TRUST4 `v1.1.10`
- **Pinned commit:** `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`
- **Oracle invocation (`trust4-oracle-isolated-v1`):**
  ```text
  LC_ALL=C TZ=UTC annotator -f {reference} -a {query} --fasta --noImpute --outputFormat 1 -t 1 -o {output_prefix}
  (one query per fresh isolated job directory)
  ```
- **Ported scope:** Standalone alignment (global, one-end, local, and alignment scoring with compact traceback), k-mer seeding, V/D/J/C gene assignment and tie-breaking, CDR1/CDR2/CDR3 coordinate inference, J-side short-anchor rescue (including the TRUST4 `v1.1.10` end-anchor boundary fix), amino acid translation, and 20-field AIRR projection. See [`TRUST4_PORT.md`](https://github.com/obenno/cdr3po/blob/dev/TRUST4_PORT.md) in the repository for the file-level upstream port map.

## `v1.1.0` Qualification Evidence

- **Evidence ID:** `cdr3po-1.1.0-bcr-qualification-2026-12-06`
- **Natural corpus (`qualification-natural-v1`):** 300 unique DOI-traceable natural forward-oriented BCR nucleotide queries (50 each across `human-igh`, `human-igk`, `human-igl`, `mouse-igh`, `mouse-igk`, `mouse-igl`; manifest SHA-256 `43df2e16b59ca389c438fee5b122b200dfb5565194efd339b060a982adcaf5a3`).
- **Ambiguity suite:** 264 Human IGH forward-result ambiguity rows.
- **Oracle comparison results:**
  - `564` rows × `20` AIRR fields × `4` interfaces (Rust library, native CLI, sealed Direct WASM, sealed Worker WASM) × `2` clean repeated runs = **`90,240` field comparisons, `0` mismatches**.
  - `310` adapter mutation executions (`155` Direct + `155` Worker), **`0` survivors**.
- **Distribution qualification:** Clean install & smoke tests across npm `11.19.1`, Bun `1.4.2`, and real Chromium (`156.0.8078.47`) localhost example on the unchanged sealed `1.1.0` tarball (`obenno-cdr3po-1.1.0.tgz`, 41 entries, tarball SHA-256 `7f9b82633c92c538e23d9f60e76884504cb7d83fc6226458dc580b873ec573fb`, terminal envelope `18acf59fb5447ccf8cc4e50bd6201a0d49448e5680dc66f9246f9c7a4fc7f960`).

## Explicitly Unqualified or Unsupported Scope

Do **not** extrapolate `v1.1.0` BCR qualification to any of the following:

1. **TCR loci (`TRA`, `TRB`, `TRD`, `TRG`):** Rejected with `PROFILE_SCOPE_MISMATCH` under `human-bcr` and `mouse-bcr`.
2. **Other organisms:** Rejected with `PROFILE_SCOPE_MISMATCH` under built-in profiles.
3. **Reverse-oriented queries / `rev_comp=T`:** Unqualified in `v1.1.0` (0 approved `rev_comp=T` sources in the `qualification-natural-v1` search).
4. **Mouse ambiguity & IGK/IGL ambiguity:** Only Human IGH forward-result ambiguity was qualified in `v1.1.0`.
5. **Custom references & unspecified scope:** Always emitted as `qualification.status = "unqualified"` (`CUSTOM_REFERENCE` or `SCOPE_UNVERIFIED`).
6. **Unported TRUST4 workflow stages:**
   - Partial CDR3 anchor imputation (the qualification oracle runs with `--noImpute`),
   - Custom IMGT additional gap descriptors (`--imgtAdditionalGap`),
   - Upstream read extraction, assembly, `run-trust4` pipeline wrapper, and post-processing Perl reporting scripts (`trust-airr.pl`, `trust-barcoderep.pl`, `trust-simplerep.pl`).
7. **Clinical use:** cdr3po is for research use only and is not validated for clinical diagnosis or treatment.
