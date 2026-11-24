# Exact Reference Publication Gate

This checklist is the minimum acceptance standard for externally distributing the exact `human-bcr@1` and `mouse-bcr@1` sidecars. It is a release control, not legal advice. An omitted item must be closed by separate authoritative evidence and recorded in the release decision; technical qualification never substitutes for rights evidence.

## Scope while the gate is open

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

## Required written clarification

### Authority and record retention

- [ ] The response is retained in original form with sender, date, headers, and attachments.
- [ ] The responder identifies name, title, organization, and authority for the covered rights.
- [ ] IMGT material is addressed by IMGT/CNRS or another identified rights-holding office; a contributor's unsupported opinion is insufficient.
- [ ] Any agreement, payment, field-of-use restriction, reporting duty, or institutional condition is supplied and reviewed.

### Exact assets and component scope

- [ ] Human: TRUST4 `human_IMGT+C.fa`, file commit `3ba7cac983ca110eb06d6759085e990440886a09`, 346,201 raw bytes, 1,069 records, SHA-256 `f9bb920092a2b4aab4b17d81057f8e1cda35403e743123d4f9c39b02a4c2a8a2`.
- [ ] Mouse: TRUST4 `mouse/mouse_IMGT+C.fa`, file commit `cfc3f59a1969a329a075f116e422140ba8436653`, 369,194 raw bytes, 1,146 records, SHA-256 `76daf9a5d1374f815ff4dd44ca45ff9c6961b605af42945b836f7780069506e2`.
- [ ] The response covers deterministic compressed copies that decompress exactly to those hashes in public `@obenno/cdr3po`.
- [ ] Covered and excluded records/components are identified where authority does not span the complete composite file.

### Historical and transformation scope

- [ ] The response addresses 2020–2021 historical material, earlier copies, and currently hosted historical archives—not only newly downloaded current data.
- [ ] It addresses record selection, reduced headers, case normalization, ordering or multiplicity differences, divergences, appended C records, and exact transformed-byte redistribution.
- [ ] It identifies records or transformations outside the responder's authority.

### npm and downstream rights

- [ ] npm may store, copy, publish, cache, back up, analyze, and provide the tarball under its platform terms.
- [ ] Any person may download it without academic, nonprofit, institutional, or account-status restrictions.
- [ ] Private and commercial users may receive and use it.
- [ ] Downstream copying, commercial redistribution, and inclusion in software or services are addressed.
- [ ] No recipient-specific CNRS agreement, payment, click-through, reporting duty, or prior approval is required; any alternative arrangement must cover npm and every downstream recipient.

### Conflicts, attribution, and marks

- [ ] The live GENE-DB private-company sentence is expressly resolved and the controlling statement identified.
- [ ] The historical CC BY-NC-ND/private-sector policy is addressed for the material at issue.
- [ ] Required attribution, citations, source references, license text/link, and modification wording are specified.
- [ ] Truthful source attribution is distinguished from prohibited promotional association.
- [ ] Required no-endorsement and trademark language is specified; no logo permission is assumed.

## Separate component rights closure

- [ ] Human coordinate-derived records have a release record for GENCODE, GRCh38, INSDC/NCBI, v31/v32 ambiguity, requested citations, and third-party-rights caveats.
- [ ] The two inferred human trims are disclosed as modifications unless stronger evidence is obtained.
- [ ] The exact 51 mouse C records are expressly covered by an authorized clarification or independently traced to a source with adequate redistribution authority.
- [ ] TRUST4's software license history and any upstream permission it actually held are recorded without treating its current MIT license as a biological-data sublicense.
- [ ] OAS qualification data are separately attributed and remain outside the npm inventory unless separately approved.

## Release acceptance

- [ ] A designated approver records how every required item is satisfied.
- [ ] Conditional, disputed, or authority-limited responses receive qualified counsel review.
- [ ] Accepted evidence has stable identifiers and is mapped to each covered component.
- [ ] `LICENSE`, `NOTICE`, `LICENSES.md`, README, package metadata, and `references/manifest.json` match the accepted evidence.
- [ ] The packed inventory contains no unreviewed data or omitted notice.
- [ ] The evidence, manifest, inventory, notices, and approval bind to the exact tarball SHA-256.
- [ ] Any changed reference, compression, manifest, notice, metadata, or package byte creates a new candidate and requires complete requalification.

The gate automatically fails for permission limited to research, academic/nonprofit, noncommercial, unmodified, direct-download, or named-recipient use; silence or informal conversation; a statement from someone lacking authority; omission of npm's hosting/copying role or downstream redistribution; or coverage of only part of a composite file without separate closure of the remainder.
