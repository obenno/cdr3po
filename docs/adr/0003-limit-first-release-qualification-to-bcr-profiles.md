# First-release qualification is limited to exact human and mouse BCR profiles

Status: accepted

cdr3po `1.0.0` will qualify only natural forward/original-orientation BCR nucleotide queries for human and mouse IGH, IGK, and IGL against TRUST4 `v1.1.10` commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c` and the immutable `human-bcr@1` and `mouse-bcr@1` reference packs. Qualification uses exactly 300 provenance-bound natural queries, 50 per organism/locus stratum, and exact agreement on the 20 declared AIRR fields across native, CLI, direct WASM, and worker WASM; TCR, other organisms, reverse-oriented queries, synthetic/reference-derived quota rows, and custom references remain unqualified because a narrow reproducible claim is preferable to implying broader biological parity before evidence exists.

The implementation currently inherits a TRUST4 `v1.1.9` source-alignment boundary, so first release qualification requires porting every relevant `v1.1.10` change or proving it behaviorally irrelevant. Changing the qualification baseline or either reference pack's raw bytes requires a new pack identity and fresh qualification. Inputs outside a selected profile fail with `PROFILE_SCOPE_MISMATCH` rather than inheriting that profile's qualification.
