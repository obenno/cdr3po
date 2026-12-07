# Golden TRUST4 `v1.1.10` Oracle Snapshot & Local Run Log

> **Research Use Only:** cdr3po is for research use only and is not validated for clinical diagnosis or treatment.

This directory stores the deterministically gzip-compressed (`gzip -n -9`) 564-row query inputs and frozen upstream **TRUST4 `v1.1.10`** oracle results used for continuous parity verification in CI and local development.

- **Suites included:**
  - `natural-v1/` (`qualification-natural-v1`): **300** natural forward-oriented BCR rows (50 each across `human-igh`, `human-igk`, `human-igl`, `mouse-igh`, `mouse-igk`, `mouse-igl`).
  - `ambiguity-v1/` (`ambiguity-conformance-v1`): **264** Human `IGH` forward-result IUPAC ambiguity rows (11 codes `R,Y,S,W,K,M,B,D,H,V,N` × 8 placement classes × 3 run classes).
- **Total comparisons per surface:** `564` rows × `20` ordered AIRR fields = **`11,280` exact field comparisons**.
- **Integrity manifest:** [bundle-manifest.json](bundle-manifest.json) pins both compressed and decompressed SHA-256 digests for every artifact and matches `qualification/corpus/identity.json`, `qualification/oracle/contract.json`, `qualification/oracle/ambiguity-contract.json`, and `qualification/oracle/regression-evidence-identity.json` byte-for-byte.

---

## Original Local TRUST4 `v1.1.10` Oracle Run Log

### Upstream Binary & Build Identity

- **Project & Tag:** TRUST4 `v1.1.10`
- **Commit:** `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c`
- **Source archive SHA-256:** `d6be409dd7a433b944fa8fdb5ba202a6b53bf0ae8f89bcf876b6f90b8e8b899e` (`1,050,391` B)
- **Bioconda package:** `trust4-1.1.10-h5814d7d_0` (`443,700` B, SHA-256 `df4a95657366f3c54d7116f80ff6361bd22a0115a0713c0b88d19958a53c029d`)
- **`annotator` executable:** `210,528` B, SHA-256 `cb4618bb6287b98731a3e20e0a8f2c277bf06a8735dea9908893dfb6fb76df10`
- **Compiler & flags:** `gxx 14.4.0` (sysroot glibc 2.17), `-O3 -Wformat -pthread`
- **Core C++ source digests:**
  - `Annotator.cpp`: `e046495f3878cd8e1d22c6d0263556d9cdd8f9cbf70ae4e2c58e606a3829f3ab`
  - `SeqSet.hpp`: `89a1b2e32bc5034a8646c4aad6cf6a81ce0067cc2acd6771905a0b667fd263cf`
  - `AlignAlgo.hpp`: `d402b876ec888566075deffc142d1cecd8cffd006f81bbfd49e532e4d1009acf`
  - `alignments.hpp`: `954e27f01f1885760ebdadcd7683fddc1616e3571cf7d342d0b801810f841d4f`
  - `defs.h`: `79476d0dfaaa273fbae1ff0626d1f8cbd5e742472111cc7a563e607449e4014e`

### Reference Inputs (Exact Upstream TRUST4 Files; Not Committed Here)

| Pack ID | Upstream Path & File Commit | Raw Bytes | Records | Raw SHA-256 | Deterministic Gzip SHA-256 |
|---|---|---:|---:|---|---|
| `human-bcr@1` | `human_IMGT+C.fa` @ `3ba7cac983ca110eb06d6759085e990440886a09` | `346,201` | `1,069` | `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2` | `81ec9f11362b52a24d74e79fc57e087014fe162eb5cf69132b4e174ecbcb7327` |
| `mouse-bcr@1` | `mouse/mouse_IMGT+C.fa` @ `cfc3f59a1969a329a075f116e422140ba8436653` | `369,194` | `1,146` | `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2` | `f26e3ee7c4e61ace9962aa4a6803e006f6b51eda5a4b776ee7f6c5ce52c00a75` |

### Invocation & Determinism Evidence

- **Command template:** `annotator -f {reference} -a {query} --fasta --noImpute --outputFormat 1 -t 1 -o {output_prefix}`
- **Environment:** `LC_ALL=C`, `TZ=UTC`, one query per fresh isolated job directory, one thread
- **Comparator contract:** Exact equality across all 20 ordered AIRR fields (`sequence`, `rev_comp`, `v_call`, `d_call`, `j_call`, `c_call`, `v_cigar`, `d_cigar`, `j_cigar`, `c_cigar`, `sequence_alignment`, `germline_alignment`, `cdr1`, `cdr2`, `junction`, `junction_aa`, `productive`, `v_identity`, `j_identity`, `complete_vdj`), with empty strings normalized to `null` and `v_identity`/`j_identity` compared as exact canonical decimal strings (`cdr3po.trust4-oracle-comparator/1`).
- **`natural-v1` (300 rows, 2 independent runs):**
  - Run 1 === Run 2 byte-identical across all raw AIRR, comparator, command, and normalized stderr digests; `0` unknown warnings (`150` allowlisted `mouse-bcr@1` TRAV 6 bp gap notices).
  - Canonical identity SHA-256: `d7960ff3fc26672f7af8cfd87408d27a01c33b7cde3476ab20e386d3c00833c3`
  - Aggregate comparator SHA-256: `8021bedd8192affa4d8fffb51a8ef3e33d0484b39d2fee56abcca1a69d5843a7` (`559,483` B raw / `39,676` B gz)
- **`ambiguity-v1` (264 rows, 88 control groups, 2 independent runs):**
  - Run 1 === Run 2 byte-identical across all raw AIRR, comparator, command, and normalized stderr digests; `0` unknown warnings.
  - Reverse-result source search recorded `0` approved `rev_comp=T` sources in `1,200` checked inputs (`NO_APPROVED_REVERSE_RESULT_SOURCE_FOUND`); reverse-oriented queries remain unqualified.
  - Canonical identity SHA-256: `7517717226c18557969f5d01e7f301b44392cf669d3dd10fbac8bfd11d2c186a`
  - Aggregate comparator SHA-256: `bc3c7932bad4fee30f7739c7db47c20c1d66b2d16aafa471e4ad780cacfe0bb9` (`505,153` B raw / `5,845` B gz)

---

## Corpus Source Attributions & License (OAS CC BY 4.0)

The 300 natural BCR nucleotide sequences in `natural-v1/` were deterministically selected from 16 paired-chain datasets in the **Observed Antibody Space (OAS)** database (`https://opig.stats.ox.ac.uk/webapps/oas/`), licensed under **Creative Commons Attribution 4.0 International (CC BY 4.0)** (`https://creativecommons.org/licenses/by/4.0/`):

1. **Mor et al., 2021** — *Homo sapiens* (`PRJNA670581`, DOI: `10.1371/journal.ppat.1009165`), 15 paired runs: `SRR12875348` through `SRR12875362`.
2. **Alsoussi et al., 2020** (recorded in OAS metadata as `Alsoiussi et al., 2020`) — *Mus musculus* C57BL/6 (`PRJNA624801`, DOI: `10.4049/jimmunol.2000583`), 1 paired run: `SRR11528762`.

**Modification & privacy notice:**
- `natural-v1`: cdr3po selects records, removes sequence whitespace, uppercases nucleotide sequences, deduplicates by normalized-sequence SHA-256, applies the declared human donor cap, omits all donor/participant metadata fields, and orders rows deterministically. It does not alter selected nucleotide content beyond case and whitespace normalization.
- `ambiguity-v1`: Derived from selected `natural-v1` Human `IGH` rows by introducing single-base IUPAC ambiguity substitutions (`R, Y, S, W, K, M, B, D, H, V, N`) across 8 placement classes (`unaligned-flank`, `v-overlap`, `kmer-interior`, `kmer-boundary`, `cdr1`, `cdr2`, `junction`, `j-overlap`) and 3 run classes (`raw-code`, `explicit-n`, `unchanged-source`).
- Neither suite is included in the `@obenno/cdr3po` npm tarball or the `cdr3po` Rust crate.

---

## Running Verification

Supply a directory containing either the deterministic `.fa.gz` packs (`human-bcr@1.fa.gz`, `mouse-bcr@1.fa.gz`) or the exact raw TRUST4 files (`human_IMGT+C.fa`, `mouse_IMGT+C.fa`):

```bash
# Verify Direct WASM + Native CLI (564 rows x 20 AIRR fields + cross-surface byte parity)
node scripts/verify-golden-oracle.mjs \
  --references-dir /path/to/verified-references \
  --surfaces direct,cli

# Verify Direct + Worker WASM under Bun
bun scripts/verify-golden-oracle.mjs \
  --references-dir /path/to/verified-references \
  --surfaces direct,worker
```

GitHub Actions (`.github/workflows/ci.yml`) fetches the two pinned upstream TRUST4 reference files by exact commit, verifies their raw and deterministic gzip SHA-256 digests, and runs this verifier across Direct WASM, Native CLI, and Bun Worker on every pull request and push.
