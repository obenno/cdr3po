import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightLlmsTxt from 'starlight-llms-txt';
import pkg from '../package.json' with { type: 'json' };

export default defineConfig({
  site: 'https://obenno.github.io',
  base: '/cdr3po',
  integrations: [
    starlight({
      title: 'cdr3po',
      description:
        'Run V(D)J annotation with the native cdr3po CLI or embed the Rust engine through the JavaScript and WebAssembly SDK.',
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
        SiteTitle: './src/components/SiteTitle.astro',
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
            { label: 'Use with an AI agent', slug: 'agents' },
          ],
        },
        {
          label: 'Native tools',
          items: [
            { label: 'Native CLI', slug: 'guides/rust-and-cli' },
            { label: 'Rust library', slug: 'guides/rust-library' },
          ],
        },
        {
          label: 'JavaScript & browser',
          items: [
            { label: 'Direct Annotator (JS/WASM)', slug: 'guides/direct-annotator' },
            { label: 'Worker Annotator (Browser/Bun)', slug: 'guides/worker-annotator' },
            { label: 'Browser & Static Hosting', slug: 'guides/browser-integration' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Reference Packs & Custom FASTA', slug: 'guides/reference-packs' },
            { label: 'Output Format & Fields', slug: 'reference/output-format' },
            { label: 'Contracts, Limits & Errors', slug: 'reference/contracts-and-limits' },
            { label: 'TRUST4 comparison & profiles', slug: 'reference/compatibility-profiles' },
            { label: 'Licensing & Notices', slug: 'reference/licensing-and-notices' },
          ],
        },
        {
          label: 'Help',
          items: [
            { label: 'Troubleshooting', slug: 'troubleshooting' },
            { label: 'Developer integration prompt', slug: 'agents/developer-integration' },
          ],
        },
      ],
      plugins: [
        starlightLlmsTxt({
          projectName: 'cdr3po',
          description:
            `Rust and WebAssembly V(D)J annotation engine (v${pkg.version}) aligned with the standalone TRUST4 v1.1.10 path (commit 4032f90b). Research use only; not validated for clinical diagnosis or treatment.`,
          details: [
            `For v${pkg.version}, install \`@obenno/cdr3po\` for the native CLI or \`${pkg.name}\` for the JavaScript/TypeScript SDK, WebAssembly and reference packs. Check [installation and migration](https://obenno.github.io/cdr3po/getting-started/installation.md) before upgrading. Pin the old SDK to exactly 1.2.0 to keep existing imports.`,
            'Machine-readable mirrors: every documentation page is served as clean raw Markdown at `<page-path>.md` (for example, `https://obenno.github.io/cdr3po/reference/contracts-and-limits.md` and `https://obenno.github.io/cdr3po/guides/direct-annotator.md`).',
            'For a result in chat, use [Annotate a sequence with an AI agent](https://obenno.github.io/cdr3po/agents.md). For changes to an application, use the [Developer integration prompt](https://obenno.github.io/cdr3po/agents/developer-integration.md). See the [Quick start](https://obenno.github.io/cdr3po/getting-started/quickstart.md) and [Troubleshooting](https://obenno.github.io/cdr3po/troubleshooting.md) for examples and recovery steps.',
            'See the [example records](https://obenno.github.io/cdr3po/reference/output-format.md), [release tests and coverage limits](https://obenno.github.io/cdr3po/reference/compatibility-profiles.md) and [citation guidance](https://obenno.github.io/cdr3po/getting-started/overview.md).',
          ].join('\n\n'),
          customSelectors: {
            all: ['.sl-anchor-link', '.cdr3po-agent-bar'],
          },
          customSets: [
            {
              label: 'JS & Browser API',
              description:
                `Installation, quickstart, Direct Annotator, Worker Annotator, and browser hosting/CSP setup for ${pkg.name}.`,
              paths: [
                'getting-started/**',
                'guides/direct-annotator',
                'guides/worker-annotator',
                'guides/browser-integration',
                'troubleshooting',
              ],
            },
            {
              label: 'Rust, CLI & Reference Packs',
              description:
                'Native AnnotationRuntime Rust API, @obenno/cdr3po CLI modes, compare-trust4, exact reference packs, and strict FASTA rules.',
              paths: ['guides/rust-and-cli', 'guides/rust-library', 'guides/reference-packs'],
            },
            {
              label: 'Contracts, Qualification & Agent Guide',
              description:
                'JSON schemas, errors, runtime limits, TRUST4 v1.1.10 evidence, licensing, and separate prompts for annotation and developer integration.',
              paths: ['reference/**', 'agents', 'agents/developer-integration'],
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
              label: 'Native CLI on npm',
              url: 'https://www.npmjs.com/package/@obenno/cdr3po',
              description: 'Install @obenno/cdr3po for the cdr3po and compare-trust4 commands.',
            },
            {
              label: 'JavaScript and TypeScript SDK on npm',
              url: `https://www.npmjs.com/package/${pkg.name}`,
              description: `Install ${pkg.name} for Direct and Worker annotation with WebAssembly.`,
            },
          ],
        }),
      ],
    }),
  ],
});
