/**
 * pulse-a — research → rewrite → publish 1 post (quality gated, fail-closed).
 * Slugs are clean: /article/how-to-verify-remote-jobs — never random tails.
 * Ranks candidate topics by multi-source interest signal; skips near-duplicates.
 */
import { pickQueries, researchTopic, packToContext } from './research';
import { rewriteWithAi, looksLikeLeak, isWeakTitle, isWeakSummary } from './ai';
import { markdownToHtml } from './format';

const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '';
const CF_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || '';
const CF_D1_DATABASE_ID = process.env.CF_D1_DATABASE_ID || '';

const MIN_BODY_CHARS = 1100;

type Category = 'money' | 'opportunities' | 'scams' | 'guides';

interface ArticleDraft {
  title: string;
  summary: string;
  content: string;
  category: Category;
  reading_minutes: number;
  source_name?: string;
  source_url?: string;
  image_url?: string;
  author_team?: string;
}

let HAS_AUTHOR_TEAM = true;

const DISCLAIMER_HTML =
  '<h2>Disclaimer</h2><p>This guide is <strong>educational only</strong>. It is <strong>not financial, investment, tax, or legal advice</strong>. Nothing here promises income or returns.</p>';

/** Topic clusters — one live article per cluster is enough for SEO */
const TOPIC_CLUSTERS: { id: string; re: RegExp }[] = [
  { id: 'fg-youth-grant', re: /\b(fg|federal)\b.*\b(youth|support).*(grant|loan)|youth grant|50\s*k grant/i },
  { id: 'firs-recruit', re: /\bfirs\b.*recruit|nrs recruit/i },
  { id: 'app-testing-course-fee', re: /app testing|microtask.*course|course (access )?fee scam/i },
  { id: 'activation-fee-remote', re: /activation fee|(whatsapp|telegram).*remote job/i },
  { id: 'invest-app-ladder', re: /deposit ladder|withdrawal tax|fake investment app/i },
  { id: 'emergency-5k', re: /emergency (buffer|fund)|five thousand naira emergency|5,?000 naira emergency|5k emergency/i },
  { id: 'campus-loan-trap', re: /pay small|campus loan|daily interest.*loan/i },
  { id: 'crypto-recovery', re: /crypto recovery|recovery agent/i },
  { id: 'pos-school-fee', re: /pos agent.*(school fee|send to this account)/i },
];

function slugify(t: string) {
  return t
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

function stemKey(title: string) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(
      /\b(how|to|the|a|an|in|and|or|for|with|without|from|your|you|nigeria|nigerian|spot|verify|check|safely|official|guide|versus|vs|explained)\b/g,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w.length > 2)
    .slice(0, 8)
    .join(' ');
}

function clusterId(text: string): string | null {
  for (const c of TOPIC_CLUSTERS) {
    if (c.re.test(text)) return c.id;
  }
  return null;
}

function polishContent(content: string) {
  let out = markdownToHtml(content);
  const links: Record<string, string> = {
    CapCut: 'https://www.capcut.com/',
    Canva: 'https://www.canva.com/',
    Fiverr: 'https://www.fiverr.com/',
    Upwork: 'https://www.upwork.com/',
  };
  for (const [name, url] of Object.entries(links)) {
    if (out.includes(url)) continue;
    out = out.replace(
      new RegExp(`\\b(${name})\\b`, 'g'),
      `<a href="${url}" target="_blank" rel="noopener noreferrer">$1</a>`
    );
  }
  if (!/not financial advice/i.test(out)) out += DISCLAIMER_HTML;
  return out;
}

function plainLen(html: string) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().length;
}

function coverForTitle(title: string, category: string) {
  const t = `${title} ${category}`.toLowerCase();
  if (category === 'scams' || /scam|fraud|phish|telegram/.test(t)) return '/covers/scams.svg';
  if (/crypto|usdt|bitcoin|airdrop|wallet|p2p|token/.test(t)) return '/covers/crypto.svg';
  if (/music|beat|song|audio|spotify|ghostwrit|tutoring|tutor|canva|capcut|virtual assistant|freelance/.test(t))
    return '/covers/hustle.svg';
  if (/hustle|content|youtube|tiktok|affiliate|drop|creator|skill|algorithm|shorts|reels|digital product|remote/.test(t))
    return '/covers/hustle.svg';
  if (category === 'money' || /budget|fee|naira|payment|price/.test(t)) return '/covers/money.svg';
  return '/covers/fallback.svg';
}

async function d1(sql: string, params: any[] = [], quiet = false) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${CF_D1_DATABASE_ID}/query`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${CF_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql, params }),
    }
  );
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const errMsg = JSON.stringify(parsed?.errors || parsed?.result || text).slice(0, 280);
  const duplicateCol = /duplicate column/i.test(errMsg);
  const ok =
    res.ok &&
    parsed &&
    parsed.success !== false &&
    !(Array.isArray(parsed.errors) && parsed.errors.length) &&
    !(Array.isArray(parsed.result) && parsed.result.some((r: any) => r && r.success === false));
  if (!ok) {
    if (!(quiet && duplicateCol)) console.error('[pulse-a] D1 FAIL', res.status, errMsg);
    return null;
  }
  return parsed;
}

async function ensureSchema() {
  await d1(`ALTER TABLE articles ADD COLUMN author_team TEXT`, [], true);
  await d1(`ALTER TABLE articles ADD COLUMN source_name TEXT`, [], true);
  await d1(`ALTER TABLE articles ADD COLUMN source_url TEXT`, [], true);
  HAS_AUTHOR_TEAM = !!(await d1(`SELECT author_team FROM articles LIMIT 1`));
  console.log('[pulse-a] HAS_AUTHOR_TEAM', HAS_AUTHOR_TEAM);
}

async function purgeBadFormatting() {
  await d1(`DELETE FROM articles WHERE content LIKE ?`, ['%**Step %']);
  await d1(`DELETE FROM articles WHERE content LIKE ?`, ['%## %']);
  await d1(`DELETE FROM articles WHERE content LIKE ?`, ['%Unlock your Creativity%']);
  await d1(`DELETE FROM articles WHERE content LIKE ?`, ['%Okay, I need to%']);
  await d1(`DELETE FROM articles WHERE content LIKE ?`, ['%Okay I need to%']);
  await d1(`DELETE FROM articles WHERE content LIKE ?`, ['%First, I\'ll%']);
  await d1(`DELETE FROM articles WHERE content LIKE ?`, ['%as an AI%']);
  await d1(`DELETE FROM articles WHERE content LIKE ?`, ['%Data Clean Room%']);
  await d1(`DELETE FROM articles WHERE source_name LIKE ?`, ['%AI%']);
  await d1(`DELETE FROM articles WHERE source_name LIKE ?`, ['%research%']);
  await d1(`DELETE FROM articles WHERE title = ?`, ['Google']);
  await d1(`DELETE FROM articles WHERE title = ?`, ['Remote work']);
  await d1(`DELETE FROM articles WHERE title LIKE ?`, ['Google%']);
  await d1(`DELETE FROM articles WHERE length(title) < 20`);
  await d1(`DELETE FROM articles WHERE summary LIKE ?`, ['A practical beginner guide from LaneCash%']);
  console.log('[pulse-a] cleared poorly formatted / weak-title posts');
}

async function loadTitleIndex(): Promise<{ titles: Set<string>; stems: Set<string>; clusters: Set<string> }> {
  const data = await d1(`SELECT title, slug FROM articles WHERE status = 'published' OR status IS NULL LIMIT 2000`);
  const rows = data?.result?.[0]?.results || data?.results || [];
  const titles = new Set<string>();
  const stems = new Set<string>();
  const clusters = new Set<string>();
  for (const r of rows || []) {
    const t = String(r.title || '');
    const slug = String(r.slug || '');
    if (t) titles.add(t);
    const sk = stemKey(t);
    if (sk.length >= 8) stems.add(sk);
    const c = clusterId(`${t} ${slug}`);
    if (c) clusters.add(c);
  }
  return { titles, stems, clusters };
}

function titleTooClose(candidate: string, index: { titles: Set<string>; stems: Set<string>; clusters: Set<string> }) {
  if (index.titles.has(candidate)) return true;
  const key = stemKey(candidate);
  if (key.length >= 8 && index.stems.has(key)) return true;
  const cid = clusterId(candidate);
  if (cid && index.clusters.has(cid)) return true;
  if (key.length < 8) return false;
  for (const k2 of index.stems) {
    if (!k2) continue;
    if (key === k2) return true;
    const a = new Set(key.split(' '));
    const b = k2.split(' ');
    let shared = 0;
    for (const w of b) if (a.has(w)) shared++;
    // 3 shared significant tokens is enough for near-dup
    if (shared >= 3 && Math.min(a.size, b.length) <= 6) return true;
    if (shared >= 4) return true;
  }
  return false;
}

async function existsTitle(title: string) {
  const data = await d1(`SELECT id FROM articles WHERE title = ? AND (status = 'published' OR status IS NULL) LIMIT 1`, [
    title,
  ]);
  const rows = data?.result?.[0]?.results || data?.results || [];
  return Array.isArray(rows) && rows.length > 0;
}

async function existsSlug(slug: string) {
  const data = await d1(`SELECT id FROM articles WHERE slug = ? LIMIT 1`, [slug]);
  const rows = data?.result?.[0]?.results || data?.results || [];
  return Array.isArray(rows) && rows.length > 0;
}

async function uniqueSlug(title: string) {
  const base = slugify(title) || 'guide';
  if (!(await existsSlug(base))) return base;
  for (let n = 2; n < 50; n++) {
    const candidate = `${base}-${n}`;
    if (!(await existsSlug(candidate))) return candidate;
  }
  return `${base}-${Date.now().toString(36).slice(-4)}`;
}

async function publish(draft: ArticleDraft) {
  if (isWeakTitle(draft.title) || isWeakSummary(draft.summary) || plainLen(draft.content) < MIN_BODY_CHARS) {
    console.error('[pulse-a] refuse publish — failed final quality gate');
    return false;
  }

  const id = 'a_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const slug = await uniqueSlug(draft.title);

  if (HAS_AUTHOR_TEAM) {
    const data = await d1(
      `INSERT INTO articles (id, slug, title, summary, content, category, image_url, reading_minutes, status, author_team, source_name, source_url, published_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?, ?, datetime('now'), datetime('now'), datetime('now'))`,
      [
        id,
        slug,
        draft.title,
        draft.summary,
        draft.content,
        draft.category,
        draft.image_url || null,
        draft.reading_minutes,
        draft.author_team || 'LaneCash Desk',
        'LaneCash',
        draft.source_url || null,
      ]
    );
    if (data) {
      console.log('[pulse-a] published:', draft.title, '→', slug);
      return true;
    }
    HAS_AUTHOR_TEAM = false;
  }

  const data2 = await d1(
    `INSERT INTO articles (id, slug, title, summary, content, category, image_url, reading_minutes, status, published_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', datetime('now'), datetime('now'), datetime('now'))`,
    [id, slug, draft.title, draft.summary, draft.content, draft.category, draft.image_url || null, draft.reading_minutes]
  );
  if (!data2) {
    console.error('[pulse-a] PUBLISH FAILED:', draft.title);
    return false;
  }
  console.log('[pulse-a] published:', draft.title, '→', slug);
  return true;
}

async function publishOne(index: { titles: Set<string>; stems: Set<string>; clusters: Set<string> }): Promise<boolean> {
  const queries = pickQueries(12);
  const packs: { query: string; pack: Awaited<ReturnType<typeof researchTopic>> }[] = [];
  for (const q of queries.slice(0, 6)) {
    // Skip research if this query already maps to a filled cluster
    const qCluster = clusterId(q);
    if (qCluster && index.clusters.has(qCluster)) {
      console.log('[pulse-a] skip research — cluster already published', qCluster);
      continue;
    }
    try {
      console.log('[pulse-a] research', q.slice(0, 60));
      const pack = await researchTopic(q);
      packs.push({ query: q, pack });
    } catch (e) {
      console.warn('[pulse-a] research fail', e);
    }
  }
  packs.sort((a, b) => (b.pack.signalScore || 0) - (a.pack.signalScore || 0));
  console.log(
    '[pulse-a] ranked topics',
    packs.map((p) => `${p.pack.signalScore}:${p.query.slice(0, 40)}`).join(' | ')
  );

  for (const { query, pack } of packs) {
    try {
      console.log('[pulse-a] try write', query.slice(0, 60), 'signal', pack.signalScore);
      const ctx = packToContext(pack);
      const seedTitle = pack.hits[0]?.title || query;
      const ai = await rewriteWithAi(ctx, seedTitle);
      if (!ai) {
        console.warn('[pulse-a] AI returned null — skip (fail closed)');
        continue;
      }

      let content = polishContent(ai.contentHtml);
      if (looksLikeLeak(content) || plainLen(content) < MIN_BODY_CHARS) {
        console.warn('[pulse-a] skip low quality body', plainLen(content));
        continue;
      }
      if (isWeakTitle(ai.title) || isWeakSummary(ai.summary)) {
        console.warn('[pulse-a] skip weak title/summary');
        continue;
      }

      let title = ai.title.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim();
      if ((await existsTitle(title)) || titleTooClose(title, index)) {
        console.warn('[pulse-a] skip duplicate / near-duplicate title', title.slice(0, 70));
        continue;
      }

      const ok = await publish({
        title,
        summary: ai.summary.replace(/\*\*/g, '').trim(),
        content,
        category: ai.category,
        reading_minutes: Math.max(6, Math.min(18, Math.round(plainLen(content) / 900))),
        author_team: 'LaneCash Desk',
        source_name: 'LaneCash',
        source_url: pack.hits[0]?.url || null,
        image_url: coverForTitle(title, ai.category),
      });
      if (ok) {
        index.titles.add(title);
        const sk = stemKey(title);
        if (sk.length >= 8) index.stems.add(sk);
        const c = clusterId(title);
        if (c) index.clusters.add(c);
        return true;
      }
    } catch (e) {
      console.error('[pulse-a] item error', e);
    }
  }
  return false;
}

async function main() {
  console.log('[pulse-a] 1 post/run · signal-ranked · clean slugs · min body', MIN_BODY_CHARS);
  if (!CF_ACCOUNT_ID || !CF_API_TOKEN || !CF_D1_DATABASE_ID) {
    console.error('[pulse-a] FATAL missing Cloudflare credentials');
    process.exit(1);
  }
  await ensureSchema();
  await purgeBadFormatting();

  const index = await loadTitleIndex();
  console.log(
    '[pulse-a] existing titles',
    index.titles.size,
    'stems',
    index.stems.size,
    'clusters',
    [...index.clusters].join(',')
  );

  const ok = await publishOne(index);
  console.log('[pulse-a] done published', ok ? 1 : 0);
  if (!ok) {
    console.error('[pulse-a] ZERO published (AI failed quality — correct behavior)');
    process.exit(2);
  }
}

main().catch((e) => {
  console.error('[pulse-a] FATAL', e);
  process.exit(1);
});
