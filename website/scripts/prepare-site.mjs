// Finalize links after Starlight has emitted both the HTML and plain-text bundles.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pkg from '../../package.json' with { type: 'json' };

const version = pkg.version;
const installation = 'getting-started/installation.md';
const integration = 'agents/developer-integration.md';
// The root package is the SDK, including on older releases before the CLI split.
const requiredPins = new Map([[pkg.name, new Set([installation, 'agents.md', integration])]]);
const scope = pkg.name.slice(0, pkg.name.indexOf('/'));
const escapedScope = scope.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const scopedPinPattern = new RegExp(`(${escapedScope}\\/cdr3po(?:-wasm)?)@([~^<>=*\\w.+-]*[\\w*])`, 'g');
if (pkg.name.endsWith('-wasm')) {
  requiredPins.set(pkg.name.slice(0, -'-wasm'.length), new Set([installation, integration]));
}
const suffix = `?v=${encodeURIComponent(version)}`;

// The same content ships with the release, even when viewed on a local server.
// Match publication notices, leaving profile qualification and queue states alone.
const prereleaseCopy = /\b(?:v?\d+\.\d+\.\d+ (?:is a )?preview|preview (?:checkout|SDK|launcher|installation)|(?:pending|awaiting|wait for) (?:publication|release)|not yet (?:published|released)|once published|until release)\b/iu;

// A version query string refreshes a download but cannot select an unpublished
// release on Pages. Shared preview builds can keep readers on the same host.
const publicOrigin = 'https://obenno.github.io';
const preview = process.env.GITHUB_ACTIONS === 'true' ? '' : process.env.CDR3PO_DOCS_ORIGIN;
if (preview) {
  const url = new URL(preview);
  assert(['http:', 'https:'].includes(url.protocol) && url.origin === preview,
    'CDR3PO_DOCS_ORIGIN must be an HTTP(S) origin without a path or trailing slash');
}

// Only version links to local Markdown mirrors and text downloads. Keep the
// filenames, canonical page URLs, external links and fenced examples intact.
const htmlLink = /(?:href|data-copy-markdown)="(?:https:\/\/obenno\.github\.io)?\/cdr3po\/[\w./-]+\.(?:md|txt)(?=["#])/g;
const markdownLink = /\]\((?:https:\/\/obenno\.github\.io)?\/cdr3po\/[\w./-]+\.(?:md|txt)(?=[)#])/g;

for (const file of readdirSync('dist', { recursive: true, withFileTypes: true })) {
  if (!file.isFile() || !/\.(html|md|txt)$/.test(file.name)) continue;
  const path = join(file.parentPath, file.name);
  const text = readFileSync(path, 'utf8');
  if (file.name.endsWith('.html')) {
    // Starlight emits an empty SVG when an MDX card names an unknown icon.
    assert.doesNotMatch(text, /<svg\b[^>]*\bclass="icon"[^>]*>\s*<\/svg>/iu,
      `Empty Starlight icon in ${path}. Check the icon name.`);
  }
  const prose = text.replace(/<[^>\n]+>/g, ' ').replace(/[*_`]/g, '').replace(/\s+/g, ' ');
  const notice = prose.match(prereleaseCopy);
  assert(!notice, `Remove prerelease copy in ${path}: ${notice?.[0]}`);
  if (file.name.endsWith('.md')) {
    const slug = path.replaceAll('\\', '/').slice('dist/'.length);
    assert(text.split('\n---\n', 1)[0].includes(`\nversion: "${version}"`), `Wrong version in ${slug}`);
    // Reference pages intentionally cite historical package versions.
    if (!slug.startsWith('reference/')) {
      for (const [, name, pin] of text.matchAll(scopedPinPattern)) {
        assert.equal(pin, version, `Update the npm install pin in ${slug} for ${name}`);
        requiredPins.get(name)?.delete(slug);
      }
      for (const [, tag] of text.matchAll(/(?:--branch|tag) (v\d+\.\d+\.\d+(?:[-+][\w.-]*\w)?)/g)) {
        assert.equal(tag, `v${version}`, `Update the native release tag in ${slug}`);
      }
    }
  }

  let fence = '';
  const output = file.name.endsWith('.html')
    ? text.replace(htmlLink, `$&${suffix}`)
    : text.split('\n').map(line => {
        const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
        if (marker) {
          if (!fence) fence = marker;
          else if (marker.startsWith(fence)) fence = '';
          return line;
        }
        if (fence) return line;
        const keyed = line.replace(markdownLink, `$&${suffix}`);
        return preview ? keyed.replaceAll(`${publicOrigin}/cdr3po/`, `${preview}/cdr3po/`) : keyed;
      }).join('\n');
  if (text !== output) writeFileSync(path, output);
}
for (const [name, guides] of requiredPins) {
  assert.equal(guides.size, 0, `Missing ${name}@${version} in ${[...guides].join(', ')}`);
}
