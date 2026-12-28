# First-release qualification is limited to exact human and mouse BCR profiles

Status: accepted

cdr3po `1.0.0` will qualify only natural forward/original-orientation BCR nucleotide queries for human and mouse IGH, IGK, and IGL against TRUST4 `v1.1.10` commit `4032f90b82b3cca6d56aaa7645cc7ee51dd3889c` and the immutable `human-bcr@1` and `mouse-bcr@1` reference packs. Qualification uses exactly 300 provenance-bound natural queries, 50 per organism/locus stratum, and exact agreement on the 20 declared AIRR fields across native, CLI, direct WASM, and worker WASM; TCR, other organisms, reverse-oriented queries, synthetic/reference-derived quota rows, and custom references remain unqualified because a narrow reproducible claim is preferable to implying broader biological parity before evidence exists.

The implementation was inherited at a TRUST4 `v1.1.9` source-alignment boundary. Issue #5 reconciled that exact source delta to `v1.1.10` by porting the active J-side CDR3 endpoint change and recording reviewed evidence for the remaining changed paths. This satisfies the source-review prerequisite only; first-release compatibility still requires the complete controlled qualification contract. Changing the qualification baseline or either reference pack's raw bytes requires a new pack identity and fresh qualification. Inputs outside a selected profile fail with `PROFILE_SCOPE_MISMATCH` rather than inheriting that profile's qualification.

> Post-`1.2.0` amendment: `docs/adr/0008-drop-required-scope-pairing-and-pure-trust4-qualification.md` drops required `organism`+`locus` pairing and retires `SCOPE_UNVERIFIED` starting in `1.3.0` (Compatibility Profile revision `5`) to align caller ergonomics with upstream TRUST4 standalone behavior.
