// Finalize links after Starlight has emitted both the HTML and plain-text bundles.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pkg from '../../package.json' with { type: 'json' };

const version = pkg.version;
const pin = `${pkg.name}@${version}`;
const requiredPins = new Set(['getting-started/installation.md', 'agents.md', 'agents/developer-integration.md']);
const suffix = `?v=${encodeURIComponent(version)}`;

// Only version links to local Markdown mirrors and text downloads. Keep the
// filenames, canonical page URLs, external links and fenced examples intact.
const htmlLink = /(?:href|data-copy-markdown)="(?:https:\/\/obenno\.github\.io)?\/cdr3po\/[\w./-]+\.(?:md|txt)(?=["#])/g;
const markdownLink = /\]\((?:https:\/\/obenno\.github\.io)?\/cdr3po\/[\w./-]+\.(?:md|txt)(?=[)#])/g;

for (const file of readdirSync('dist', { recursive: true, withFileTypes: true })) {
  if (!file.isFile() || !/\.(html|md|txt)$/.test(file.name)) continue;
  const path = join(file.parentPath, file.name);
  const text = readFileSync(path, 'utf8');
  if (file.name.endsWith('.md')) {
    const slug = path.replaceAll('\\', '/').slice('dist/'.length);
    assert(text.split('\n---\n', 1)[0].includes(`\nversion: "${version}"`), `Wrong version in ${slug}`);
    // Reference pages intentionally cite historical package versions.
    if (!slug.startsWith('reference/')) {
      for (const [match] of text.matchAll(/@obenno\/cdr3po@[\w.+-]*\w/g)) {
        assert.equal(match, pin, `Update the npm install pin in ${slug}`);
        requiredPins.delete(slug);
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
        return fence ? line : line.replace(markdownLink, `$&${suffix}`);
      }).join('\n');
  if (text !== output) writeFileSync(path, output);
}
assert.equal(requiredPins.size, 0, `Missing ${pin} in ${[...requiredPins].join(', ')}`);
