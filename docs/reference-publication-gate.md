# Exact Reference Publication Gate

The release approver may approve redistribution of the exact `human-bcr@1` and `mouse-bcr@1` sidecars using published terms and provenance, without obtaining a permission letter. Start with the [file-by-file evidence and source links](research/trust4-reference-redistribution.md). Record the decision independently of technical qualification. See [ADR-0007](adr/0007-accept-published-reference-rights-evidence.md).

## Scope while the gate is open

**Current decision:** The project requester approved both pinned packs for public npm with the reviewed `NOTICE` and `LICENSES.md`. The [accepted review](research/trust4-reference-redistribution.md#component-review-for-public-npm--december-3-2026) records the component decisions and exact notice hashes. The remaining gate is qualification and release acceptance of the exact tarball. Controlled handling still applies until then.

Allowed:

- implementation without exposing the exact sidecar bytes;
- exact-sidecar preparation from already controlled inputs;
- local `npm pack`, inventory inspection, and local npm/Bun installs;
- qualification on local, self-hosted, or organization-controlled systems; and
- encrypted, access-controlled storage limited to named authorized personnel.

Prohibited:

- public or private npm upload, including `npm stage publish`;
- public Git, Git LFS, source archives, or release assets containing the sidecars;
- public or third-party-hosted CI artifacts or unapproved workers;
- OCI registries, package mirrors, CDNs, hosted previews, deployed browser examples, or static-hosting buckets;
- public or shared object-storage URLs, issue or pull-request attachments; and
- chat, email, paste, or file-transfer services accessible to unapproved recipients.

A hosted private service is not presumed internal. Provider access, subprocessors, platform license, retention, backups, logs, artifacts, and authorized users require review before use.

## Evidence review

Recorded in `trust4-npm-rights-review-2026-12-03` ([accepted review](research/trust4-reference-redistribution.md#component-review-for-public-npm--december-3-2026)):

- [x] Retain dated copies or versioned references to the provider terms and provenance used. Identify the issuer, the material it controls, the applicable conditions and the intended channel. If relying on correspondence, retain the original and identify the sender's authority.

### Exact assets and component scope

- [x] Human: TRUST4 `human_IMGT+C.fa`, file commit `3ba7cac983ca110eb06d6759085e990440886a09`, 346,201 raw bytes, 1,069 records, SHA-256 `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2`.
- [x] Mouse: TRUST4 `mouse/mouse_IMGT+C.fa`, file commit `cfc3f59a1969a329a075f116e422140ba8436653`, 369,194 raw bytes, 1,146 records, SHA-256 `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2`.
- [x] The decision covers deterministic compressed copies that decompress exactly to those hashes in public `@obenno/cdr3po`.
- [x] Covered and excluded records/components are identified where authority does not span the complete composite file.

### Historical and transformation scope

- [x] Explain why the chosen terms apply to distribution today of the 2020–2021 material, including selection, reduced headers, case changes, ordering, divergences and appended C records. A licensor need not name TRUST4, npm or a file hash if its published terms cover the material and these uses.

### npm and downstream rights

- [x] npm may store, copy, publish, cache, back up, analyze, and provide the tarball under its platform terms.
- [x] Any person may download it without academic, nonprofit, institutional, or account-status restrictions.
- [x] Private and commercial users may receive and use it.
- [x] Downstream copying, commercial redistribution, and inclusion in software or services are addressed.
- [x] No recipient-specific CNRS agreement, payment, click-through, reporting duty, or prior approval is required; any alternative arrangement must cover npm and every downstream recipient.

### Conflicts, attribution, and marks

- [x] Explain which IMGT terms govern the intended use and why, taking account of the current data license, historical CC BY-NC-ND/private-sector policy and narrower V-QUEST and GENE-DB download notices.
- [x] Required attribution, citations, source references, license text/link, and modification wording are specified.
- [x] Truthful source attribution is distinguished from prohibited promotional association.
- [x] Required no-endorsement and trademark language is specified; no logo permission is assumed.

## Separate component rights closure

- [x] Human coordinate-derived records have a release record for GENCODE, GRCh38, INSDC/NCBI, v31/v32 ambiguity, requested citations, and third-party-rights caveats.
- [x] The two inferred human trims are disclosed as modifications unless stronger evidence is obtained.
- [x] For all 51 mouse C records, explain the applicable basis, including the eight unmatched in the documented GENE-DB comparison. A mismatch is a provenance uncertainty; record why it matters or why the same basis still applies.
- [x] TRUST4's software license history and any upstream permission it actually held are recorded without treating its current MIT license as a biological-data sublicense.
- [x] OAS qualification data are separately attributed and remain outside the npm inventory unless separately approved.

## Release acceptance

- [ ] A designated approver records name, date, **approve or hold**, and rationale for each component, including contrary evidence and remaining uncertainty. Use targeted clarification or counsel when needed. If the intended use is incompatible or no defensible basis covers a component, hold the composite.
- [ ] Accepted evidence has stable identifiers and is mapped to each covered component.
- [ ] `LICENSE`, `NOTICE`, `LICENSES.md`, README, package metadata, and `references/manifest.json` match the accepted evidence.
- [ ] The packed inventory contains no unreviewed data or omitted notice.
- [ ] The evidence, manifest, inventory, notices, and approval bind to the exact tarball SHA-256.
- [ ] Any changed reference, compression, manifest, notice, metadata, or package byte creates a new candidate and requires complete requalification.

TRUST4’s distribution and an archive sequence match help identify the material; neither alone establishes permission. Only the scopes and channels in the recorded approval are cleared.
