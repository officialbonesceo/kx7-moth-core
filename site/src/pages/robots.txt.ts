import type { APIRoute } from 'astro';

export const prerender = false;

export const GET: APIRoute = async () => {
  const origin = 'https://lanecash.name.ng';
  const body = `User-agent: *
Allow: /

Disallow: /bonesceo/
Disallow: /api/

Sitemap: ${origin}/sitemap.xml

# RSS feed
# ${origin}/rss.xml
`;
  return new Response(body, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  });
};
