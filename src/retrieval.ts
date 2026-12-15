/**
 * Finding the right knowledge for a question, in two steps:
 *  1. keyword search (fast, free) pulls up to 12 candidates
 *  2. the AI reads the candidates' titles and openings and keeps only the ones that really answer the question
 *     (understands meaning, not just matching words)
 */
import { searchKb, type KbEntry } from './kb.js';
import { rerank } from './ai.js';

export interface Retrieved { entries: KbEntry[]; candidates: { entry: KbEntry; score: number }[] }

export async function retrieve(kb: KbEntry[], question: string, terms: string[], raw: string, platform?: string): Promise<Retrieved> {
  const candidates = searchKb(kb, [question, ...terms, raw].join(' '), 12, platform);
  if (!candidates.length) return { entries: [], candidates };
  let ids: string[] = [];
  try {
    ids = await rerank(question, candidates.map((c) => ({ id: c.entry.id, title: c.entry.title, snippet: c.entry.body.slice(0, 400) })));
  } catch {
    // fall back to keyword order
    const top = candidates[0].score;
    ids = candidates.filter((c) => c.score >= Math.max(3, top * 0.4)).map((c) => c.entry.id);
  }
  const byId = new Map(candidates.map((c) => [c.entry.id, c.entry]));
  const picked = ids.map((id) => byId.get(id)).filter((e): e is KbEntry => !!e).slice(0, 4);
  // a "needs human" page only counts when it is the best match; weaker ones are dropped
  const entries = picked.filter((e, i) => i === 0 || !e.needsHuman);
  return { entries, candidates };
}
