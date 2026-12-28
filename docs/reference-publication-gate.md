# Exact Reference Publication Gate

The release approver may approve redistribution of the exact `human-bcr@1` and `mouse-bcr@1` sidecars using published terms and provenance, without obtaining a permission letter. Start with the [file-by-file evidence and source links](research/trust4-reference-redistribution.md). Record the decision independently of technical qualification. See [ADR-0007](adr/0007-accept-published-reference-rights-evidence.md).

## Current decision

**Approved for public npm and native release publication:** the [exact 1.4.0 archive](#release-acceptance)
(`@axonflux/cdr3po-wasm@1.4.0`, `@axonflux/cdr3po@1.4.0`, the four
`@axonflux/cdr3po-*` platform packages, and embedded prebuilt native `cdr3po`
binaries) with both unchanged reference packs and the revised notices. The
approval also covers retention of the sealed SDK archive in this repository's
GitHub Actions release workflow. Keep the qualification evidence and individual
reference assets out of the handoff. Prior approvals remain specific to their
recorded archives.

## Scope before acceptance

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

### 1.4.0

On December 28, 2026, the project maintainer explicitly approved the revised
`NOTICE` and `LICENSES.md`, accepted the following frozen SDK archive for public
npm distribution under the `@axonflux` organization scope
(`@axonflux/cdr3po-wasm@1.4.0`, `@axonflux/cdr3po@1.4.0`, and the four
`@axonflux/cdr3po-*` platform packages; see [ADR-0015](adr/0015-axonflux-npm-scope.md)),
extended channel-agnostic rights coverage to the embedded prebuilt native
`cdr3po` binaries in GitHub Release archives and `@axonflux/cdr3po-*` platform
packages, and authorized the Actions handoff and publication after release
checks. The decision covers `1.4.0` from
`2865694e13c773fa899d9d2acf4316804115d168`.

The [four component decisions](research/trust4-reference-redistribution.md#component-review-for-public-npm--december-3-2026)
under `trust4-npm-rights-review-2026-12-03` apply to the same raw and compressed
bytes. The revised notices preserve the TRUST4 MIT text and attribution,
document modifications, `@axonflux` package naming, embedded native binary
distribution, and component-specific terms. The corpus and oracle outputs remain
excluded.

| Accepted item | SHA-256 |
|---|---|
| `axonflux-cdr3po-wasm-1.4.0.tgz` (404,396 bytes, 41 files) | `eb72f0866b2fbe632cce7d63ef54142e6c1844070d2413ac2ab58c1df3c739e9` |
| `qualification/reference-packs/axonflux-wasm-packed-inventory.json` | `c0dfee34a80d6eb8fb84a2b59f57be782241d463f6746edc8873d18cab5172c8` |
| `references/manifest.json` | `39d8d0bf8e302e36de924c05bc8f06fcc7ef00d473d8019a26ca0330c76cafd3` |
| `NOTICE` | `2c1cc4e053109417326623ebc91e260c7501eb5321ec9a37ea3c0d1c95897ff7` |
| `LICENSES.md` | `2ee57b78ecbbe3824fa4bcc9f9fac9e99d136b54ef704a16073e2786c03cc8d5` |
| Candidate qualification report (#13) | `4e1a9f3f917b029b37704a468417a18c06424da69f911f0b98c66459d7df6645` |
| Verified distribution terminal envelope (#14) | `f6112986ab6836e7c027ad3d3a148050c36753f6d0ad4d57b17a5c138371736c` |

- npm integrity: `sha512-Hjs0Awomi1bxgrd4zd2T13CSOtE4FTceVY/ZmgCx+3Nw9XHQnvptY1J6HNQvAduNtfWh0k5Vmkq2iwE9+lwk9w==`.
- Revision 5 evidence (ADR-0013 / ADR-0014 / ADR-0015): With TRUST4 `v1.1.10` (`4032f90b`), `human-bcr@1` and `mouse-bcr@1`, all 90,240 comparisons matched (564 rows × 20 fields × four interfaces × two runs). All 292 altered adapter responses (146 cases × Direct/Worker) were rejected. All distribution qualification checks (clean offline npm, Bun, Chrome `156.0.8078.47` browser validation, leak audits, immutable freeze) passed on the same archive.

### 1.3.0

On December 28, 2026, the project maintainer explicitly approved the revised
`NOTICE` and `LICENSES.md`, accepted the following frozen SDK archive for public
npm distribution (`@obenno/cdr3po-wasm@1.3.0`, `@obenno/cdr3po@1.3.0`, and the
four `@obenno/cdr3po-*` platform packages), extended channel-agnostic rights
coverage to the embedded prebuilt native `cdr3po` binaries in GitHub Release
archives and npm platform packages, and authorized the Actions handoff and
publication after release checks. The decision covers `1.3.0` from
`fa2bcc3dc8e984fbbe6f2ccf6785d867dd2d7f5a`.

The [four component decisions](research/trust4-reference-redistribution.md#component-review-for-public-npm--december-3-2026)
under `trust4-npm-rights-review-2026-12-03` apply to the same raw and compressed
bytes. The revised notices preserve the TRUST4 MIT text and attribution,
document modifications, embedded native binary distribution, and
component-specific terms. The corpus and oracle outputs remain excluded.

| Accepted item | SHA-256 |
|---|---|
| `obenno-cdr3po-wasm-1.3.0.tgz` (404,298 bytes, 41 files) | `b09515ab74c11abc3b44213684654357e74d9a82ceb081d032ee13d066a86a2b` |
| `qualification/reference-packs/wasm-packed-inventory.json` | `e5c3ccd2d2e37f4589c5a76f04daeea329b7e7fa087da780227be849a9d3217f` |
| `references/manifest.json` | `01852d603f2e47c9efe1d7e05483b59fe138976324993267cf7d79053cfb0b20` |
| `NOTICE` | `925d0132987a6cdb2ae116f6c3522d9526fc59aaee6ae21d94b9b57791008f2d` |
| `LICENSES.md` | `d9eb99b020c191332e19fb79ad796779300d60929e3bc8dd2c0442f16476c708` |
| Candidate qualification report (#13) | `878cc150d97ab8c33e5134d9e5c61dde1794d6374937f9aebefff3684c210123` |
| Verified distribution terminal envelope (#14) | `7fc52c74e7b2be0e3742a639b9f4adc8693d2c0ba7d562eaeb92a91089d5dfd9` |

- npm integrity: `sha512-vtqFapIW73SBJTKZ9wIbhFHROor6sk7hbkvPWiVXk7FG5G1QhlfvQQENh3ZlCzap0HUOauvovhUr0yoxMYAh/w==`.
- Revision 5 evidence (ADR-0013 / ADR-0014): With TRUST4 `v1.1.10` (`4032f90b`), `human-bcr@1` and `mouse-bcr@1`, all 90,240 comparisons matched (564 rows × 20 fields × four interfaces × two runs). All 292 altered adapter responses (146 cases × Direct/Worker) were rejected. All distribution qualification checks (clean offline npm, Bun, Chrome `156.0.8078.47` browser validation, leak audits, immutable freeze) passed on the same archive.

### 1.2.0

On December 20, 2026, the project maintainer explicitly approved the revised
`NOTICE` and `LICENSES.md`, accepted the following frozen archive for public
npm distribution, and authorized the Actions handoff and publication after
the release checks. The decision covers `@obenno/cdr3po@1.2.0` from
`ebde0b763ed51af6c31477c1cf8e5555ad9c021e`.

The [four component decisions](research/trust4-reference-redistribution.md#component-review-for-public-npm--december-3-2026)
under `trust4-npm-rights-review-2026-12-03` apply to the same raw and compressed
bytes. The revised notices preserve the TRUST4 MIT text and attribution,
document modifications and component-specific terms, and link the source
history. The corpus and oracle outputs remain excluded.

| Accepted item | SHA-256 |
|---|---|
| `obenno-cdr3po-1.2.0.tgz` (418,439 bytes, 41 files) | `c16314b25cb858c639f196d27a39e141bd395b2af1bebcab94c0b4d7265c5952` |
| `qualification/reference-packs/packed-inventory.json` | `1a12d15687e2af609ba4b7d7da7d3910b69cf3e25e5ea10c1076e49a1a4e0ecb` |
| `references/manifest.json` | `7d190d0db320554853fe05dccf4cc803d8412041266b8b30fa5a02bad56d556a` |
| `NOTICE` | `5bf78621dd4c58e71a6643966f51db22f62725b4472b6729edf79353995b32b9` |
| `LICENSES.md` | `3883c8a319b057217a598a21883d6a35d128638c0ac4da59f30b197afa5439b0` |
| Candidate qualification report (#13) | `734ee31a95afab397c508e5b3617585d84f91e5102bef82147a593d9078b6b1b` |
| Verified distribution terminal envelope (#14) | `fa83369b1d2fe762c8421cfc272de43989a7242e4e3872ba35dec28dad3be685` |

- npm integrity: `sha512-d8BqMD9O7ng4GR2+LRnAbCGc5h9fd+fzdV4sf7TyodDy5LRXebGamHuRfNhW+PbGwHcBKZ00TxyAFKN/qtD0Hg==`.
- Revision 4 evidence: `cdr3po-1.2.0-bcr-qualification-2026-12-20`. With TRUST4 `v1.1.10` (`4032f90b`), `human-bcr@1` and `mouse-bcr@1`, all 90,240 comparisons matched (564 rows × 20 fields × four interfaces × two runs). See [invocation and fields](../qualification/oracle/contract.json) and [ambiguity coverage](../qualification/oracle/ambiguity-contract.json). All 310 altered adapter responses were rejected. All 17 distribution checks passed on the same archive.

### 1.1.0

Recorded December 6, 2026 by project maintainer (`oben`) — **approve** for public npm publication of `@obenno/cdr3po@1.1.0` (`6ed4c23ce621b95c84ec065ca491fcfddb8ecf39`), bound to:

- Candidate tarball (`obenno-cdr3po-1.1.0.tgz`, 416,388 B, 41 entries): SHA-256 `7f9b82633c92c538e23d9f60e76884504cb7d83fc6226458dc580b873ec573fb`, npm integrity `sha512-UbEVKl8FwMqkEV87YJt4Ko41Nqz1nkDOgzYp+QARI1aTch/ysuIlQYnbj0BpmZSIoaPqILmfE2cM1YqpAv4gxQ==`
- Rights evidence: `trust4-npm-rights-review-2026-12-03` (all four components `APPROVED_FOR_PUBLIC_NPM`)
- Qualification evidence ID: `cdr3po-1.1.0-bcr-qualification-2026-12-06` (#13 report SHA-256 `8a276f5148a6abdb3747a85e1b1201cdf1d1dfbe80b9385dacb65d42ef09f2db`; #14 verified terminal envelope SHA-256 `18acf59fb5447ccf8cc4e50bd6201a0d49448e5680dc66f9246f9c7a4fc7f960`)
- Notices & manifest: `NOTICE` SHA-256 `f3cddeece4fb34448845cb4d33d7b074eff1fe7b5a2c325b73d1432a37d28389`; `LICENSES.md` SHA-256 `18757033e005d893ff2b671d7648f16af205fd2b7ee2251598e3f92508659b0c`; `references/manifest.json` SHA-256 `813bc97dba21b1b5f94153195b5d38154475519bef9365348b43e9b067b18a77`; `qualification/reference-packs/packed-inventory.json` SHA-256 `ce8b78f776a37ad07b59947131754fb38dcc44cf25bce39189eeb821810b6550`

### 1.0.0

Recorded December 6, 2026 by project maintainer (`oben`) — **approve** for public npm publication of `@obenno/cdr3po@1.0.0` (`74da687a5176e794e26c4512e660b7f6afc28fe0`), bound to:

- Candidate tarball (`obenno-cdr3po-1.0.0.tgz`, 416,522 B, 41 entries): SHA-256 `52f69aa37beeb88b4a1918d43e8d12e96de1698b7ea622e4ca8f5c36bc4784b3`, npm integrity `sha512-IlFTFluQiubTu6zgKpoP7++pVDq+PLj10Dn8IkD/htTn8HE9dB645/5y1j5Q5vL7ZW4IEN38Z4NmfGp3B7Ak6w==`
- Rights evidence: `trust4-npm-rights-review-2026-12-03` (all four components `APPROVED_FOR_PUBLIC_NPM`)
- Qualification evidence ID: `cdr3po-1.0.0-bcr-qualification-2026-12-06` (#13 report SHA-256 `20b0a92e49945c44e8377c24584c359ff58d94d91965aac7abc0182eea91367e`; #14 verified terminal envelope SHA-256 `e59f22ed6f51b975392e92ea25d47dff6bdd3b5fadc7b56ccb248ba8c115ee2f`)
- Notices & manifest: `NOTICE` SHA-256 `f3cddeece4fb34448845cb4d33d7b074eff1fe7b5a2c325b73d1432a37d28389`; `LICENSES.md` SHA-256 `18757033e005d893ff2b671d7648f16af205fd2b7ee2251598e3f92508659b0c`; `references/manifest.json` SHA-256 `6f3f76483c42de3d86f7806b19c3cd5da453073870f3041801dcb5ce73069f50`; `qualification/reference-packs/packed-inventory.json` SHA-256 `9daa6b23a93919644418f66892cbe8158e183620601a5b29c9fb634ca2420377`

- [x] A designated approver records name, date, **approve or hold**, and rationale for each component, including contrary evidence and remaining uncertainty. Use targeted clarification or counsel when needed. If the intended use is incompatible or no defensible basis covers a component, hold the composite.
- [x] Accepted evidence has stable identifiers and is mapped to each covered component.
- [x] `LICENSE`, `NOTICE`, `LICENSES.md`, README, package metadata, and `references/manifest.json` match the accepted evidence.
- [x] The packed inventory contains no unreviewed data or omitted notice.
- [x] The evidence, manifest, inventory, notices, and approval bind to the exact tarball SHA-256.
- [x] Any changed reference, compression, manifest, notice, metadata, or package byte creates a new candidate and requires complete requalification.

TRUST4’s distribution and an archive sequence match help identify the material; neither alone establishes permission. Only the scopes and channels in the recorded approval are cleared.

## Release workflow handoff

**v1.4.0 `@axonflux` scope move:** Starting in `1.4.0`, all six npm packages
publish under the `@axonflux` organization scope (`@axonflux/cdr3po-wasm`,
`@axonflux/cdr3po`, and four `@axonflux/cdr3po-*` platform packages; see
[ADR-0015](adr/0015-axonflux-npm-scope.md) and
[v1.4.0 release notes](release-notes/v1.4.0.md)). Keep `1.2.0`
(`packed-inventory.json`, `package-inventory.json`) and `1.3.0`
(`wasm-packed-inventory.json`, `wasm-package-inventory.json`) frozen as
historical evidence. The `1.4.0` SDK candidate uses
`axonflux-wasm-packed-inventory.json` (41 packed paths) and
`axonflux-wasm-package-inventory.json` (controlled staging); it requires fresh
local `#13`/`#14` qualification and maintainer acceptance before updating the
`release.yml` pins. First publication under `@axonflux` requires npm
organization publish authorization (initial publish with a granular org token,
then per-package Trusted Publishing OIDC bound to `release.yml` and
`npm-publish`). After `@axonflux/*@1.4.0` is live, deprecate the six historical
`@obenno/*` packages via `npm deprecate` pointing users to `@axonflux/*`
without unpublishing them.

**v1.3.0 package split (historical):** Before approval, verify the CLI and all three SDK
imports in the [breaking-change notice](release-notes/v1.3.0.md) against
the final packages. Publish the pinning warning before uploading the 1.3.0 CLI to npm.
Put the verified notice first in the GitHub release notes and update the
installation guides. The single-package approval below does not cover the
new distribution.

Keep the 1.2.0 `packed-inventory.json` and `package-inventory.json` as historical
evidence. The new SDK uses `wasm-packed-inventory.json` for the 41-file package
and `wasm-package-inventory.json` for controlled staging. These describe a
candidate. They do not establish release acceptance. Review the revised notices,
the renamed SDK's reference rights and each software-only package before release.

After acceptance, the release maintainer verifies the retained SDK `.tgz`
against its signed-off digest. Where Actions artifact storage is authorized,
use the approved handoff run in this repository to upload only that file as
`approved-npm-candidate`, with `axonflux-cdr3po-wasm-<version>.tgz` at the artifact
root. Set the repository variable `CDR3PO_ACCEPTED_RUN_ID` to that run's numeric
ID. The input comes from controlled storage; regular CI builds are not a source
of accepted tarballs. If the authorized handoff is unavailable, release stays
blocked. Never regenerate an expired candidate from the checkout.

For each new acceptance, update the version, archive and packed-inventory pins
in [the release workflow](../.github/workflows/release.yml) together. Use a
stable `major.minor.patch` version greater than every stable version already
published to npm. Keep the package, Cargo, Pixi and reference manifest versions
in sync. Review the installation and agent examples for the new version while
preserving historical qualification evidence.

Before the first release with this workflow, configure the `github-pages`
environment to allow release **tags** matching `v*.*.*`. A `main` or `dev`
branch rule alone cannot authorize a tag deployment. Keep Pages configured
to publish through GitHub Actions. Check the `npm-publish` environment's
tag policy and the approved handoff before publishing. Confirm npm publish
access for the SDK, the four platform packages and the CLI launcher. Check
each package's trusted publisher configuration against `release.yml` and
the `npm-publish` environment. Remove preview-only wording in the guides
before approving the final bytes.

1. Run **Release npm and native CLI** with `dry_run` enabled. The workflow
   verifies the accepted npm archive, tests its consumers, builds the docs and
   verifies all four native archives. It packages the verified executables,
   installs the CLI by name on each platform from a temporary loopback registry
   and rehearses all six uploads offline. A dry run cannot publish. To exercise
   native packaging before npm acceptance, use **Verify native archives**.
2. After promotion to `main`, push the exact `v<version>` tag or run the
   workflow on that tag with `dry_run` disabled. The workflow builds the
   site and native archives at the tagged commit and stages them for seven
   days. Any missing target, failed download check or failed site build blocks
   npm publication. Confirm the release policy covers unsigned CLI binaries.
3. Publish the four platform packages, then `@axonflux/cdr3po-wasm`, then
   `@axonflux/cdr3po`. Each dependency must be visible at the expected version
   and integrity before advancing. Retry a partial upload only with the same
   staged artifacts. The workflow skips byte-identical published versions
   and stops on conflicting versions or digests.
4. After npm publication, the GitHub Release job checks that npm `latest`
   points to the accepted version. It verifies the staged files, uploads the
   four archives and `SHA256SUMS` to a draft and downloads them again for
   verification before publication. Pages checks both public versions before
   deploying the staged site.

If GitHub Release or Pages fails after npm succeeds, correct the cause and
rerun **only failed jobs** in the same run while the artifact is available.
This preserves the successful npm job. A retry adds only missing files to a
draft. A published release must already contain the exact verified downloads.
Stop on conflicting bytes, expired artifacts or a superseding release. Never
rebuild or overwrite assets to complete a partial release.

### Native archive scope

The [native build workflow](../.github/workflows/native-dry-run.yml) runs
without publication permissions. Each target checks the extracted commands,
the CLI oracle and the retained download. The staging job checks each artifact
against its originating job's ID and SHA-256, version, commit, tag and target.
Only the four archive files and a combined `SHA256SUMS` enter the release.
Keep the per-target evidence in Actions. Standalone checks retain artifacts
for one day. Release calls retain them for seven days.

Archives contain the commands (`cdr3po` with `human-bcr@1` and `mouse-bcr@1` embedded at release build time via `CDR3PO_EMBED_REFERENCES_DIR`, plus `compare-trust4`), instructions, and software and data notices (`LICENSE`, `LICENSES.md`, `NOTICE`). The `.fa.gz` packs remain excluded from Git, the Cargo crate, and standalone CI artifacts; release builds source the verified bytes from the approved npm package and check their exact pinned SHA-256s in `build.rs`. Because the component rights bases in `trust4-npm-rights-review-2026-12-03` (IMGT® CC BY 4.0 and GRCh38/GENCODE/INSDC open reuse) are channel-agnostic, extending `1.3.0` release acceptance covers both `@obenno/cdr3po-wasm` on npm and the embedded prebuilt `cdr3po` executables in GitHub Release archives and npm platform packages (`@obenno/cdr3po-*`), subject to retaining `LICENSE`, `LICENSES.md`, and `NOTICE`. See [ADR-0010](adr/0010-native-release-assets.md).
