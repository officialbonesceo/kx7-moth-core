import type { APIRoute } from 'astro';

export const prerender = false;

const SITE = 'https://lanecash.name.ng';
const TITLE = 'LaneCash';
const DESC =
  'Nigeria-first scam alerts, safe money habits, side-income guides, and practical phone skills. Educational only — not financial advice.';

export const GET: APIRoute = async ({ locals }) => {
  const origin = SITE;
  const now = new Date().toUTCString();
  let itemsXml = '';

  try {
    const db = (locals as any).runtime?.env?.DB;
    if (db) {
      const res = await db
        .prepare(
          `SELECT id, slug, title, summary, category, image_url, author_team,
                  published_at, updated_at
           FROM articles
           WHERE status = 'published'
             AND length(trim(title)) >= 20
           ORDER BY datetime(COALESCE(published_at, updated_at, '1970-01-01')) DESC
           LIMIT 40`
        )
        .all();
      const rows = res.results || [];

      itemsXml = rows
        .map((a: any) => {
          const slug = String(a.slug || '').replace(/^\/+|\/+$/g, '');
          const link = `${origin}/article/${slug}/`;
          const title = escapeXml(String(a.title || 'Guide'));
          const summary = escapeXml(String(a.summary || a.title || ''));
          const category = escapeXml(String(a.category || 'guides'));
          const author = escapeXml(String(a.author_team || 'LaneCash Desk'));
          const pub = toRfc822(a.published_at) || now;
          const updated = toRfc822(a.updated_at) || pub;
          const img = absoluteImage(origin, a.image_url);
          const media = img
            ? `      <enclosure url="${escapeXml(img)}" type="${guessMime(img)}" length="0" />
      <media:content url="${escapeXml(img)}" medium="image" />
      <media:thumbnail url="${escapeXml(img)}" />`
            : '';

          return `    <item>
      <title>${title}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="true">${escapeXml(link)}</guid>
      <pubDate>${pub}</pubDate>
      <dc:date>${toIso(a.published_at) || new Date().toISOString()}</dc:date>
      <atom:updated>${toIso(a.updated_at || a.published_at) || new Date().toISOString()}</atom:updated>
      <category>${category}</category>
      <dc:creator>${author}</dc:creator>
      <author>${author}</author>
      <description><![CDATA[${cdataSafe(String(a.summary || a.title || ''))}]]></description>
      <content:encoded><![CDATA[<p>${cdataSafe(String(a.summary || ''))}</p><p><a href="${link}">Read full guide on LaneCash</a></p>]]></content:encoded>
${media}
    </item>`;
        })
        .join('\n');
    }
  } catch (e) {
    console.error('[rss]', e);
  }

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:atom="http://www.w3.org/2005/Atom"
  xmlns:content="http://purl.org/rss/1.0/modules/content/"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>${escapeXml(TITLE)}</title>
    <link>${origin}/</link>
    <description>${escapeXml(DESC)}</description>
    <language>en-ng</language>
    <lastBuildDate>${now}</lastBuildDate>
    <pubDate>${now}</pubDate>
    <ttl>30</ttl>
    <managingEditor>hello@lanecash.name.ng (LaneCash Desk)</managingEditor>
    <webMaster>hello@lanecash.name.ng (LaneCash Desk)</webMaster>
    <image>
      <url>${origin}/og-default.svg</url>
      <title>${escapeXml(TITLE)}</title>
      <link>${origin}/</link>
    </image>
    <atom:link href="${origin}/rss.xml" rel="self" type="application/rss+xml" />
    <atom:link href="${origin}/" rel="alternate" type="text/html" />
${itemsXml}
  </channel>
</rss>`;

  return new Response(body, {
    headers: {
      'content-type': 'application/rss+xml; charset=utf-8',
      'cache-control': 'public, max-age=900',
    },
  });
};

function escapeXml(s: string) {
  return String(s || '')
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"')
    .replace(/'/g, ''');
}

function cdataSafe(s: string) {
  return String(s || '').replace(/]]>/g, ']]\>');
}

function toRfc822(raw?: string) {
  if (!raw) return '';
  try {
    const d = new Date(String(raw).includes('T') ? raw : String(raw).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    return d.toUTCString();
  } catch {
    return '';
  }
}

function toIso(raw?: string) {
  if (!raw) return '';
  try {
    const d = new Date(String(raw).includes('T') ? raw : String(raw).replace(' ', 'T') + 'Z');
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString();
  } catch {
    return '';
  }
}

function absoluteImage(origin: string, url?: string) {
  const u = String(url || '').trim();
  if (!u) return `${origin}/og-default.svg`;
  if (u.startsWith('http://') || u.startsWith('https://') || u.startsWith('data:')) return u;
  if (u.startsWith('/')) return origin + u;
  return `${origin}/${u}`;
}

function guessMime(url: string) {
  const l = url.toLowerCase();
  if (l.includes('.png')) return 'image/png';
  if (l.includes('.webp')) return 'image/webp';
  if (l.includes('.gif')) return 'image/gif';
  if (l.includes('.svg')) return 'image/svg+xml';
  return 'image/jpeg';
}
