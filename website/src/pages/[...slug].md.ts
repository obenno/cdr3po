import type { APIRoute, GetStaticPaths } from 'astro';
import { getCollection, type CollectionEntry } from 'astro:content';
import { docIdToSlug, renderMarkdownDocument } from '../lib/markdown-export';

export const getStaticPaths: GetStaticPaths = async () => {
  const docs = await getCollection('docs');
  return docs
    .map((entry) => ({ entry, slug: docIdToSlug(entry.id) }))
    .filter(({ slug }) => slug.length > 0)
    .map(({ entry, slug }) => ({
      params: { slug },
      props: { entry },
    }));
};

export const GET: APIRoute = ({ props, site }) => {
  const entry = props.entry as CollectionEntry<'docs'>;
  const origin = site?.toString() ?? 'https://obenno.github.io';
  const markdown = renderMarkdownDocument(entry, origin, import.meta.env.BASE_URL);

  return new Response(markdown, {
    status: 200,
    headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
  });
};
