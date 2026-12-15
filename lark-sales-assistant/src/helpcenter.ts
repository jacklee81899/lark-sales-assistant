/**
 * Zendesk Sales Help Center -> kb/helpcenter/<subdomain>/*.md
 *
 * Two ways to get the articles (per platform):
 *   1. Automatic (recommended): a read-only Zendesk API token in .env
 *        ZENDESK_<SUBDOMAIN>_EMAIL=agent@company.com
 *        ZENDESK_<SUBDOMAIN>_TOKEN=xxxxxxxx
 *      The bot then re-syncs every day by itself, so Help Center edits, new and deleted articles follow automatically.
 *   2. Manual fallback: save these three pages (while signed in) into data/helpcenter/<subdomain>/
 *        https://<subdomain>.zendesk.com/api/v2/help_center/<locale>/articles.json?per_page=100   -> articles.json
 *        https://<subdomain>.zendesk.com/api/v2/help_center/<locale>/sections.json?per_page=100   -> sections.json
 *        https://<subdomain>.zendesk.com/api/v2/help_center/<locale>/categories.json?per_page=100 -> categories.json
 */
import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';

export interface Platform {
  name: string;
  subdomain: string;
  locale: string;
  chatIds: string[];
  excludeCategories?: string[];
  humanReviewTitles?: string;
}

const ROOT = new URL('../', import.meta.url);

export async function loadPlatforms(): Promise<Platform[]> {
  const file = new URL('helpcenters.json', ROOT);
  if (!existsSync(file)) return [];
  return JSON.parse(await readFile(file, 'utf8')).platforms ?? [];
}

/** Which platform a Lark group belongs to (undefined = shared / unknown). */
export function platformForChat(platforms: Platform[], chatId: string): Platform | undefined {
  return platforms.find((p) => p.chatIds.includes(chatId));
}

function creds(sub: string): { email: string; token: string } | null {
  const k = sub.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const email = process.env[`ZENDESK_${k}_EMAIL`];
  const token = process.env[`ZENDESK_${k}_TOKEN`];
  return email && token ? { email, token } : null;
}

async function fetchAll(p: Platform, kind: 'articles' | 'sections' | 'categories', auth: string): Promise<any[]> {
  const out: any[] = [];
  let url: string | null = `https://${p.subdomain}.zendesk.com/api/v2/help_center/${p.locale}/${kind}.json?per_page=100`;
  while (url) {
    const res = await fetch(url, { headers: { Authorization: auth, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Zendesk ${kind} ${res.status} ${res.statusText}`);
    const j: any = await res.json();
    out.push(...(j[kind] ?? []));
    url = j.next_page;
  }
  return out;
}

async function readOffline(p: Platform, kind: string): Promise<any[] | null> {
  const f = new URL(`data/helpcenter/${p.subdomain}/${kind}.json`, ROOT);
  if (!existsSync(f)) return null;
  const j = JSON.parse(await readFile(f, 'utf8'));
  return j[kind] ?? j;
}

/** Minimal HTML -> readable text, keeping links and list structure. */
export function htmlToText(html: string): string {
  return (html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, t) => {
      const text = t.replace(/<[^>]+>/g, '').trim();
      return text ? `${text} (${href})` : '';
    })
    .replace(/<h[1-6][^>]*>/gi, '\n## ')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|tr|ul|ol)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 50) || 'article';
}

function keywordsFor(title: string, section: string, labels: string[]): string[] {
  const words = new Set<string>();
  for (const w of `${title} ${section}`.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 4) words.add(w);
  for (const l of labels ?? []) if (l) words.add(l.toLowerCase());
  return [...words].slice(0, 20);
}

export interface SyncResult { platform: string; mode: 'api' | 'offline' | 'skipped'; written: number; removed: number; note?: string }

export async function syncPlatform(p: Platform): Promise<SyncResult> {
  const c = creds(p.subdomain);
  let articles: any[] | null, sections: any[] | null, categories: any[] | null;
  let mode: SyncResult['mode'];
  if (c) {
    const auth = 'Basic ' + Buffer.from(`${c.email}/token:${c.token}`).toString('base64');
    [articles, sections, categories] = await Promise.all([fetchAll(p, 'articles', auth), fetchAll(p, 'sections', auth), fetchAll(p, 'categories', auth)]);
    mode = 'api';
  } else {
    [articles, sections, categories] = await Promise.all([readOffline(p, 'articles'), readOffline(p, 'sections'), readOffline(p, 'categories')]);
    if (!articles) return { platform: p.name, mode: 'skipped', written: 0, removed: 0, note: 'no Zendesk token and no saved files' };
    mode = 'offline';
  }

  const sec = new Map((sections ?? []).map((s: any) => [s.id, s]));
  const cat = new Map((categories ?? []).map((x: any) => [x.id, x.name]));
  const human = p.humanReviewTitles ? new RegExp(p.humanReviewTitles, 'i') : null;
  const outDir = new URL(`kb/helpcenter/${p.subdomain}/`, ROOT);
  await mkdir(outDir, { recursive: true });

  const keep = new Set<string>();
  let written = 0;
  for (const a of articles) {
    if (a.draft) continue;
    const s: any = sec.get(a.section_id);
    const category = (s && cat.get(s.category_id)) || '';
    if (p.excludeCategories?.includes(category)) continue;
    const text = htmlToText(a.body);
    if (text.length < 40) continue;
    const needsHuman = !!human && human.test(a.title);
    const name = `${a.id}-${slug(a.title)}.md`;
    keep.add(name);
    const md = `---
id: HC-${p.subdomain}-${a.id}
标题: ${a.title.replace(/\n/g, ' ')}
平台: ${p.name}
分类: ${category}${s ? ' > ' + s.name : ''}
需要人工: ${needsHuman ? '是' : '否'}
关键词: [${keywordsFor(a.title, s?.name ?? '', a.label_names).join(', ')}]
链接: ${a.html_url}
来源: ${p.name} Sales Help Center
最后核对: ${String(a.updated_at).slice(0, 10)}
---

# ${a.title}

${text}
`;
    await writeFile(new URL(name, outDir), md, 'utf8');
    written++;
  }

  // Articles deleted / unpublished in Zendesk disappear from the KB too
  let removed = 0;
  for (const f of await readdir(outDir)) {
    if (f.endsWith('.md') && !keep.has(f)) { await unlink(new URL(f, outDir)); removed++; }
  }
  return { platform: p.name, mode, written, removed };
}

export async function syncAllHelpCenters(): Promise<SyncResult[]> {
  const results: SyncResult[] = [];
  for (const p of await loadPlatforms()) {
    try { results.push(await syncPlatform(p)); }
    catch (e: any) { results.push({ platform: p.name, mode: 'skipped', written: 0, removed: 0, note: e?.message ?? String(e) }); }
  }
  return results;
}

/** A Help Center search link Sales can open themselves (always shows the latest articles). */
export function helpCenterSearchUrl(p: Platform, terms: string[]): string {
  const words = terms.filter((t) => /^[\x20-\x7e]+$/.test(t)).slice(0, 3).join(' ') || terms.slice(0, 2).join(' ');
  return `https://${p.subdomain}.zendesk.com/hc/${p.locale}/search?query=${encodeURIComponent(words)}`;
}
