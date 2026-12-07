import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightLlmsTxt from 'starlight-llms-txt';

export default defineConfig({
  site: 'https://obenno.github.io',
  base: '/cdr3po',
  integrations: [
    starlight({
      title: 'cdr3po',
      description:
        'Product-neutral Rust and WebAssembly V(D)J annotation engine source-aligned to the TRUST4 v1.1.10 standalone path.',
      favicon: '/favicon.svg',
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/obenno/cdr3po',
        },
      ],
      customCss: ['./src/styles/custom.css'],
      components: {
        Head: './src/components/Head.astro',
        PageTitle: './src/components/PageTitle.astro',
      },
      editLink: {
        baseUrl: 'https://github.com/obenno/cdr3po/edit/dev/website/',
      },
      sidebar: [
        {
          label: 'Getting Started',
          items: [
            { label: 'Overview', slug: 'getting-started/overview' },
            { label: 'Installation', slug: 'getting-started/installation' },
            { label: 'Quick Start', slug: 'getting-started/quickstart' },
          ],
        },
        {
          label: 'Guides',
          items: [
            { label: 'Direct Annotator (JS/WASM)', slug: 'guides/direct-annotator' },
            { label: 'Worker Annotator (Browser/Bun)', slug: 'guides/worker-annotator' },
            { label: 'Browser & Static Hosting', slug: 'guides/browser-integration' },
            { label: 'Rust Library & Native CLI', slug: 'guides/rust-and-cli' },
            { label: 'Reference Packs & Custom FASTA', slug: 'guides/reference-packs' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Output Format & Fields', slug: 'reference/output-format' },
            { label: 'Contracts, Limits & Errors', slug: 'reference/contracts-and-limits' },
            { label: 'Compatibility Profiles & Parity', slug: 'reference/compatibility-profiles' },
            { label: 'Licensing & Notices', slug: 'reference/licensing-and-notices' },
          ],
        },
        {
          label: 'For AI Agents',
          items: [
            { label: 'Agent Integration Guide', slug: 'agents' },
          ],
        },
      ],
      plugins: [
        starlightLlmsTxt({
          projectName: 'cdr3po',
          description:
            'Product-neutral Rust and WebAssembly V(D)J annotation engine (v1.1.0) source-aligned to the standalone TRUST4 v1.1.10 path (commit 4032f90b). Research use only; not validated for clinical diagnosis or treatment.',
          details: [
            'Machine-readable mirrors: every documentation page is served as clean raw Markdown at `<page-path>.md` (for example, `https://obenno.github.io/cdr3po/reference/contracts-and-limits.md` and `https://obenno.github.io/cdr3po/guides/direct-annotator.md`).',
            'Start with [Agent Integration Guide (`agents.md`)](https://obenno.github.io/cdr3po/agents.md) for the task decision tree, [Contracts, Limits & Errors (`contracts-and-limits.md`)](https://obenno.github.io/cdr3po/reference/contracts-and-limits.md) for exact schemas/limits/error codes, or [Complete Documentation (`llms-full.txt`)](https://obenno.github.io/cdr3po/llms-full.txt) for the single-file bundle.',
            'Key invariants: (1) Always pass explicit `scope: { kind: "known", organism, locus }` for qualified BCR records (`human-bcr`, `mouse-bcr`, loci `IGH`/`IGK`/`IGL`). (2) Serve `.fa.gz` packs as `application/gzip` WITHOUT `Content-Encoding: gzip`. (3) Branch on `err.code` (`cdr3po.error/1`), never `err.message`. (4) Always call synchronous idempotent `dispose()` on Direct and Worker annotators. (5) Never claim clinical use, TCR, reverse-oriented (`rev_comp=T`), or custom-reference qualification.',
          ].join('\n\n'),
          customSelectors: {
            all: ['.sl-anchor-link', '.cdr3po-agent-bar'],
          },
          customSets: [
            {
              label: 'JS & Browser API',
              description:
                'Installation, quickstart, Direct Annotator, Worker Annotator, and browser hosting/CSP setup for @obenno/cdr3po.',
              paths: [
                'getting-started/**',
                'guides/direct-annotator',
                'guides/worker-annotator',
                'guides/browser-integration',
              ],
            },
            {
              label: 'Rust, CLI & Reference Packs',
              description:
                'Native AnnotationRuntime Rust API, cdr3po CLI modes, compare-trust4, exact reference packs, and strict FASTA rules.',
              paths: ['guides/rust-and-cli', 'guides/reference-packs'],
            },
            {
              label: 'Contracts, Qualification & Agent Guide',
              description:
                'Exact JSON schemas, 21 error codes, runtime-limits/2 ceilings, TRUST4 v1.1.10 parity evidence, licensing, and agent rules.',
              paths: ['reference/**', 'agents/**'],
            },
          ],
          promote: [
            'index*',
            'agents*',
            'getting-started/overview*',
            'reference/contracts-and-limits*',
          ],
          optionalLinks: [
            {
              label: 'GitHub Repository (obenno/cdr3po)',
              url: 'https://github.com/obenno/cdr3po',
              description: 'Source code, Rust crate, browser example, and qualification harnesses.',
            },
            {
              label: 'npm Package (@obenno/cdr3po)',
              url: 'https://www.npmjs.com/package/@obenno/cdr3po',
              description: 'Versioned ESM + WASM + exact BCR reference pack distribution.',
            },
          ],
        }),
      ],
    }),
  ],
});
