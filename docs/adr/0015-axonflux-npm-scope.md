# Publish all six npm packages under the `@axonflux` org scope in 1.4.0

Status: accepted

Amends [ADR-0011](0011-npm-package-split.md) and [ADR-0009](0009-cli-reference-selection.md).

## Context

Through `1.3.0`, cdr3po published its npm packages under the personal `@obenno` scope (`@obenno/cdr3po` for the CLI launcher, `@obenno/cdr3po-wasm` for the JS/TS/WASM SDK, and four `@obenno/cdr3po-*` optional platform packages). Moving distribution under the `axonflux` npm organization gives the package family a durable organizational namespace without changing the annotation core, record schemas, or GitHub source repository (`obenno/cdr3po`).

## Decision

Starting in `1.4.0` (version-locked across Cargo, Pixi, and all six npm packages):

1. **Move all six npm packages to the `@axonflux` scope:**
   - `@axonflux/cdr3po-wasm` (root ESM SDK, TypeScript declarations, `cdr3po.wasm`, and bundled `human-bcr@1` and `mouse-bcr@1` reference packs)
   - `@axonflux/cdr3po` (`npm/cli` native CLI launcher)
   - `@axonflux/cdr3po-linux-x64`, `@axonflux/cdr3po-linux-arm64`, `@axonflux/cdr3po-darwin-arm64`, and `@axonflux/cdr3po-win32-x64` (optional platform packages reusing verified GitHub Release executables)
   - Keep `publishConfig.access = "public"` on all six packages.
   - Keep the GitHub repository (`obenno/cdr3po`) and GitHub Pages site (`obenno.github.io/cdr3po`) unchanged.

2. **Preserve runtime contracts and CLI discovery semantics:**
   - Annotation schemas (`cdr3po.annotation/3`, `cdr3po.annotation-provenance/2`, `cdr3po.runtime-validation/4`), CLI flags, and reference pack raw/gzip identities remain unchanged from `1.3.0`.
   - Update non-embedded CLI source-build profile fallback discovery from `node_modules/@obenno/cdr3po-wasm/references` to `node_modules/@axonflux/cdr3po-wasm/references`.
   - Allow `scripts/npm-release.mjs` to publish brand-new scoped packages when the registry returns HTTP 404 on the initial `@axonflux` release while still failing fast on malformed registry metadata, version regressions, or integrity conflicts.

3. **Preserve historical evidence and plan deprecation for `@obenno/*`:**
   - Keep published `1.0.0`–`1.3.0` packages under `@obenno/*`, their release notes, and their frozen inventories (`package-inventory.json`, `packed-inventory.json`, `wasm-package-inventory.json`, `wasm-packed-inventory.json`) immutable.
   - Track the `1.4.0` `@axonflux/cdr3po-wasm` candidate in separate `axonflux-wasm-package-inventory.json` and `axonflux-wasm-packed-inventory.json` contracts; require fresh local qualification (`#13`/`#14`), maintainer acceptance, and a new `approved-npm-candidate` Actions handoff before tagging `v1.4.0`.
   - After `@axonflux/*@1.4.0` is live on npm, deprecate the six `@obenno/*` packages via `npm deprecate` pointing users to their `@axonflux/*` replacements (without unpublishing, so pinned `1.0.0`–`1.3.0` installs and CI fixtures keep working).

## Consequences

- Downstream consumers migrating from `1.3.0` update package names, imports, Vite aliases, and browser import maps from `@obenno/*` to `@axonflux/*`; no record reader or query request changes are required.
- Because `NOTICE`, `LICENSES.md`, `references/manifest.json`, `npm/src/metadata.ts`, and `src/wasm.rs` record the new `@axonflux/cdr3po-wasm` package identity, the `1.4.0` tarball is a new candidate and cannot reuse the `1.3.0` release acceptance.
- First publication of the six new `@axonflux/*` packages requires npm organization publish authorization (initial publish with a granular org token or org-level configuration, after which per-package npm Trusted Publishing OIDC is bound to `release.yml` and the `npm-publish` environment).
