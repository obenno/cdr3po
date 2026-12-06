import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { docIdToSlug, renderMarkdownDocument } from '../lib/markdown-export';

export const GET: APIRoute = async ({ site }) => {
  const docs = await getCollection('docs');
  const home = docs.find((entry) => docIdToSlug(entry.id) === '');
  if (!home) {
    return new Response('# cdr3po\n', {
      status: 200,
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    });
  }

  const origin = site?.toString() ?? 'https://obenno.github.io';
  const markdown = renderMarkdownDocument(home, origin, import.meta.env.BASE_URL);
  return new Response(markdown, {
    status: 200,
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  });
};
