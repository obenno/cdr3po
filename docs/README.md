# cdr3po documentation map

Use the [documentation site](https://obenno.github.io/cdr3po/) to run cdr3po. Use this map to find the corresponding reader guides, implementation decisions and release records in a checkout.

## Run or integrate cdr3po

In the [1.3.0 preview](../website/src/content/docs/getting-started/installation.mdx), `@obenno/cdr3po` launches the native commands, prebuilt standalone `cdr3po` binaries embed both BCR reference packs, and `@obenno/cdr3po-wasm` supplies the SDK and packs. Source builds without `CDR3PO_EMBED_REFERENCES_DIR` need a separate pack installation for built-in profiles.

| Task | Start here |
|---|---|
| Check one result with a known input | [Quick start](../website/src/content/docs/getting-started/quickstart.mdx) |
| Run a pipeline or embed the native library | [CLI syntax and streams](../website/src/content/docs/guides/rust-and-cli.md) · [Rust library](../website/src/content/docs/guides/rust-library.md) |
| Use the JavaScript or TypeScript SDK | [Direct Annotator](direct-annotator.md) · [Worker Annotator](worker-annotator.md) · [Browser hosting](../website/src/content/docs/guides/browser-integration.md) |
| Interpret results or export TSV | [Output fields](../website/src/content/docs/reference/output-format.md) · [Compatibility Profiles](compatibility-profiles.md) |
| Investigate a failure | [Troubleshooting](../website/src/content/docs/troubleshooting/index.md) · [Limits and error codes](../website/src/content/docs/reference/contracts-and-limits.md) |

## Trace a design decision or compatibility claim

The [product record](../PRODUCT.md) defines the project boundary. Read dated status sections as historical snapshots. For the evidence attached to a particular release, start with the [publication gate](reference-publication-gate.md).

- **Architecture:** [Glossary](../GLOSSARY.md), [decision records](adr/), [adapted baseline review](adapted-baseline-review.md) and [TRUST4 port map](../TRUST4_PORT.md).
- **Comparison:** [Corpus selection](../qualification/corpus/README.md) and [TRUST4 oracle](../qualification/oracle/README.md) describe the comparator inputs. The [profile evidence](../website/src/content/docs/reference/compatibility-profiles.md) states where the comparison applies.
- **Distribution:** [Reference pack assembly](reference-packs.md), [browser validation](browser-example.md) and [redistribution evidence](research/trust4-reference-redistribution.md) cover separate checks on the package. A passing checkout build does not qualify a new tarball.
- **Change history:** [Development log](../DEVELOPMENT.md) and [archived decisions](dev-log/).

## Edit and preview the site

Use Node.js 24 and npm from the repository root. The site has its own dependencies and lockfile. The first install needs registry access or a populated cache.

```bash
cd website
npm ci
npm run build
npm run preview
```

Open `/cdr3po/` on the local origin printed by the preview server. Check the edited page, its **View .md** link and the `/cdr3po/llms.txt` index. Stop preview with Ctrl+C.

For a shared preview, set `CDR3PO_DOCS_ORIGIN` to the server's HTTP or HTTPS origin when building, without `/cdr3po/`. For example, `CDR3PO_DOCS_ORIGIN=http://localhost:4321 npm run build` keeps Markdown and text download links on that preview. A version query string alone cannot retrieve unpublished pages from GitHub Pages. Leave the variable unset for public builds.

Edit [Starlight content](../website/src/content/docs/) and register new pages in the [sidebar and machine-readable collections](../website/astro.config.mjs). The build generates HTML, Markdown mirrors and text bundles in `website/dist/`.

## When changes go live

The public site updates with the next stable package release. Merging documentation into `main`, running **Build Documentation** manually or running a release dry run leaves the published site unchanged. For the release steps and retry policy, see the [release workflow handoff](reference-publication-gate.md#release-workflow-handoff).

The [documentation workflow](../.github/workflows/docs.yml) validates relevant pull requests and `dev` pushes. It caches npm downloads by `website/package-lock.json` and builds from a clean checkout with `npm ci`. Each release gets a fresh site artifact.

The root `package.json` supplies the version in Markdown metadata. After Astro builds the site, [the final build step](../website/scripts/prepare-site.mjs) checks the install examples and adds `?v=<version>` to links to Markdown mirrors and text bundles. The unversioned URLs remain available. **Copy Markdown** revalidates its request. GitHub Pages controls the cache lifetime of the HTML itself.
