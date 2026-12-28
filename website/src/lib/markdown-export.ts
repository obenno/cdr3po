import type { CollectionEntry } from 'astro:content';
import pkg from '../../../package.json';

export function normalizeBase(base: string): string {
  return base.endsWith('/') ? base : `${base}/`;
}

export function docIdToSlug(id: string): string {
  const cleaned = id
    .replace(/\\/g, '/')
    .replace(/\.(md|mdx)$/i, '')
    .replace(/(^|\/)index$/i, '');
  return cleaned.replace(/^\/+|\/+$/g, '');
}

export function docIdToMarkdownHref(id: string, base: string): string {
  const normalizedBase = normalizeBase(base);
  const slug = docIdToSlug(id);
  return slug ? `${normalizedBase}${slug}.md` : `${normalizedBase}index.md`;
}

export function docIdToCanonicalUrl(id: string, site: string, base: string): string {
  const origin = site.replace(/\/+$/, '');
  const normalizedBase = normalizeBase(base);
  const slug = docIdToSlug(id);
  return slug ? `${origin}${normalizedBase}${slug}/` : `${origin}${normalizedBase}`;
}

/**
 * Strips MDX/Starlight JSX wrappers outside fenced code blocks into clean,
 * agent-readable standard Markdown while preserving every code block verbatim.
 */
export function cleanMdxToMarkdown(rawBody: string): string {
  const lines = rawBody.replace(/\r\n/g, '\n').split('\n');
  const outLines: string[] = [];
  let inFence = false;
  let fenceMarker = '';
  let inCard = false;
  let inNotice = false;
  let noticeBuffer: string[] = [];
  let inAdmonition = false;

  for (const line of lines) {
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[2][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      outLines.push(line);
      continue;
    }

    if (inFence) {
      outLines.push(line);
      continue;
    }

    // Strip MDX component imports outside code fences
    if (/^import\s+.+?from\s+['"][^'"]+['"];?\s*$/.test(line)) {
      continue;
    }

    // Handle notice strip <div>
    if (line.includes('<div class="cdr3po-notice-strip">')) {
      inNotice = true;
      noticeBuffer = [];
      continue;
    }
    if (inNotice) {
      if (line.includes('</div>')) {
        const text = noticeBuffer
          .join(' ')
          .replace(/<strong>(.*?)<\/strong>/g, '**$1**')
          .replace(/<code>(.*?)<\/code>/g, '`$1`')
          .replace(/\s+/g, ' ')
          .trim();
        if (text) outLines.push(`> ${text}`);
        inNotice = false;
        noticeBuffer = [];
      } else {
        noticeBuffer.push(line.trim());
      }
      continue;
    }

    // Handle Starlight <Tabs> / <TabItem>
    if (/^\s*<\/?Tabs[^>]*>\s*$/.test(line) || /^\s*<\/TabItem>\s*$/.test(line)) {
      continue;
    }
    const tabMatch = line.match(/^\s*<TabItem\s+[^>]*label="([^"]+)"[^>]*>\s*$/);
    if (tabMatch) {
      outLines.push('', `### ${tabMatch[1]}`, '');
      continue;
    }

    // Handle Starlight <CardGrid> / <Card>
    if (/^\s*<\/?CardGrid[^>]*>\s*$/.test(line)) {
      continue;
    }
    const cardMatch = line.match(/^\s*<Card\s+[^>]*title="([^"]+)"[^>]*>\s*$/);
    if (cardMatch) {
      inCard = true;
      outLines.push('', `### ${cardMatch[1]}`, '');
      continue;
    }
    if (/^\s*<\/Card>\s*$/.test(line)) {
      inCard = false;
      outLines.push('');
      continue;
    }
    if (inCard) {
      outLines.push(line.trim());
      continue;
    }

    // Handle Starlight :::admonition blocks
    const admMatch = line.match(/^:::(note|tip|caution|danger)(?:\[([^\]]*)\])?\s*$/);
    if (admMatch) {
      inAdmonition = true;
      const heading = admMatch[2] || admMatch[1].toUpperCase();
      outLines.push(`> **${heading}:**`);
      continue;
    }
    if (inAdmonition) {
      if (/^:::\s*$/.test(line)) {
        inAdmonition = false;
        outLines.push('');
      } else {
        outLines.push(line.trim() ? `> ${line}` : '>');
      }
      continue;
    }

    outLines.push(line);
  }

  return outLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function renderMarkdownDocument(
  entry: CollectionEntry<'docs'>,
  site: string,
  base: string,
): string {
  const canonicalUrl = docIdToCanonicalUrl(entry.id, site, base);
  const title = entry.data.title;
  const description = entry.data.description ?? '';
  const body = cleanMdxToMarkdown(entry.body ?? '');

  const lines = [
    '---',
    `title: ${JSON.stringify(title)}`,
    ...(description ? [`description: ${JSON.stringify(description)}`] : []),
    `url: ${JSON.stringify(canonicalUrl)}`,
    `package: ${JSON.stringify(pkg.name)}`,
    'cli_package: "@axonflux/cdr3po"',
    `version: ${JSON.stringify(pkg.version)}`,
    'research_only: true',
    '---',
    '',
    `# ${title}`,
    '',
  ];

  if (description) {
    lines.push(`> ${description}`, '');
  }

  if (entry.data.hero?.tagline) {
    lines.push(entry.data.hero.tagline, '');
  }

  lines.push(body, '');
  return lines.join('\n');
}
