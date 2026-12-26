import { readdir, readFile } from 'node:fs/promises';
import { config } from './config.js';

/**
 * Knowledge base = Markdown files under kb/ with a small front-matter header.
 * Search is keyword scoring (fast, free, predictable).
 * It can be swapped for embedding search later without changing callers.
 */
export interface KbEntry {
  id: string;
  category: string;
  needsHuman: boolean;
  keywords: string[];
  source: string;
  lastChecked: string;
  title: string; // article title (Help Center) or id
  platform: string; // '' = shared by all platforms (wiki, hand-written)
  url: string; // link Sales can open (Help Center articles)
  body: string; // everything after the front matter
  file: string;
}

let cache: KbEntry[] | null = null;

export async function loadKb(force = false): Promise<KbEntry[]> {
  if (cache && !force) return cache;
  const entries: KbEntry[] = [];
  for (const file of await walk(config.kbDir)) {
    if (!file.pathname.endsWith('.md')) continue;
    if (file.pathname.includes('-template')) continue; // format examples are never used as answers
    if (file.pathname.includes('/_drafts/')) continue; // unreviewed drafts from history are never used as answers
    const raw = await readFile(file, 'utf8');
    const parsed = parseEntry(raw, file.pathname);
    if (parsed) entries.push(parsed);
  }
  cache = entries;
  console.log(`[kb] loaded ${entries.length} entries`);
  return entries;
}

async function walk(dir: URL): Promise<URL[]> {
  const out: URL[] = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    const u = new URL(d.name + (d.isDirectory() ? '/' : ''), dir);
    if (d.isDirectory()) out.push(...(await walk(u)));
    else out.push(u);
  }
  return out;
}

export function parseEntry(raw: string, file: string): KbEntry | null {
  const m = raw.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return null;
  const meta: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const keywords = (meta['关键词'] ?? meta['keywords'] ?? '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  return {
    id: meta['id'] ?? file,
    category: meta['分类'] ?? meta['category'] ?? '',
    needsHuman: /^(是|yes|true)$/i.test(meta['需要人工'] ?? meta['needs_human'] ?? ''),
    keywords,
    source: meta['来源'] ?? meta['source'] ?? '',
    lastChecked: meta['最后核对'] ?? meta['last_checked'] ?? '',
    title: meta['标题'] ?? meta['title'] ?? meta['id'] ?? '',
    platform: meta['平台'] ?? meta['platform'] ?? '',
    url: meta['链接'] ?? meta['url'] ?? '',
    body: m[2].trim(),
    file,
  };
}

/** Score entries against the question text. Keywords count most; body words count a little. */
const STOP = new Set(['the','and','for','how','what','why','when','where','who','can','does','do','is','are','was','to','of','in','on','at','a','an','or','my','our','your','their','client','clients','with','from','this','that','need','want','wants','please','about','into','any','have','has','will','would','should','could','it','its','be','by','as','if','not','no','yes','ah','ar','la','lah','one','get','got','also','still']);

/** Crude stemming so "apply" matches "application", "trade" matches "trading". */
const stem = (w: string) => (/^[a-z]+$/.test(w) && w.length >= 5 ? w.slice(0, 4) : w);

let dfCache: { entries: KbEntry[]; df: Map<string, number> } | null = null;
function docFreq(entries: KbEntry[]): Map<string, number> {
  if (dfCache?.entries === entries) return dfCache.df;
  const df = new Map<string, number>();
  for (const e of entries) {
    const words = new Set([...e.keywords, ...tokens(e.title.toLowerCase())].map(stem));
    for (const w of words) df.set(w, (df.get(w) ?? 0) + 1);
  }
  dfCache = { entries, df };
  return df;
}

export function searchKb(entries: KbEntry[], query: string, topK = 4, platform?: string): { entry: KbEntry; score: number }[] {
  const q = query.toLowerCase();
  const words = [...new Set(tokens(q).filter((w) => w.length >= 2 && !STOP.has(w)))];
  const qWords = new Set(words.map(stem));
  const df = docFreq(entries);
  const n = Math.max(entries.length, 1);
  // rare words count much more than common ones ("vps" vs "account")
  const weight = (w: string) => Math.max(0.3, Math.log(n / ((df.get(stem(w)) ?? 0) + 1)));
  const scored = entries
    // In a platform's group, use that platform's Help Center plus the shared knowledge; never another platform's articles
    .filter((e) => !e.platform || !platform || e.platform === platform)
    .map((entry) => {
      let score = 0;
      for (const k of entry.keywords) {
        if (!k || STOP.has(k)) continue;
        // English keywords must match a whole word (or phrase); Chinese ones can match inside the text
        const hit = /^[\x00-\x7f]+$/.test(k) ? (k.includes(' ') ? q.includes(k) : qWords.has(stem(k))) : q.includes(k);
        if (hit) score += 1.5 * weight(k);
      }
      const titleWords = new Set(tokens(entry.title.toLowerCase()).map(stem));
      for (const w of new Set(words.map(stem))) if (titleWords.has(w)) score += 2 * weight(w);
      const body = entry.body.toLowerCase();
      for (const w of words) if (w.length >= 3 && body.includes(w)) score += 0.2;
      return { entry, score };
    });
  return scored
    .filter((s) => s.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

function tokens(s: string): string[] {
  return s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}
