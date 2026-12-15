/**
 * Auto-learning from the team.
 * When the agents listed in KB_AGENT_OPEN_IDS reply in any Sales thread (in a group the bot is in), the thread is put on a list.
 * 30 minutes after the last agent reply (thread gone quiet), the bot reads the whole thread and, if the agents
 * gave a real, reusable answer, saves it as kb/learned/LRN-<thread>.md. Saved entries are marked 未审核 (unreviewed),
 * so answers built on them carry a warning. An agent replying "#wrong" in the thread deletes the entry.
 * "#kb" saves immediately without waiting.
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { learnEntry } from './ai.js';
import { loadKb } from './kb.js';
import { fetchThreadMessages, listThreadRoots, replyCard } from './lark.js';
import { config } from './config.js';

const QUIET_MS = 30 * 60 * 1000;
const PENDING = new URL('../data/pending-learn.json', import.meta.url);
const DIR = new URL('../kb/learned/', import.meta.url);
type Pending = Record<string, { threadId: string; chatId: string; dueAt: number }>;

const load = (): Pending => { try { return JSON.parse(readFileSync(PENDING, 'utf8')); } catch { return {}; } };
const save = (p: Pending) => writeFileSync(PENDING, JSON.stringify(p, null, 1), 'utf8');
const fileFor = (rootId: string) => new URL(`LRN-${rootId.replace(/[^\w-]/g, '')}.md`, DIR);

/** An agent replied in a thread: (re)start the 30-minute quiet timer. */
export function noteAgentReply(rootId: string, threadId: string, chatId: string): void {
  const p = load();
  p[rootId] = { threadId, chatId, dueAt: Date.now() + QUIET_MS };
  save(p);
}

/** Called every minute: learn from threads that have been quiet for 30 minutes. */
export async function flushLearning(): Promise<void> {
  const p = load();
  const due = Object.entries(p).filter(([, v]) => v.dueAt <= Date.now());
  for (const [rootId, v] of due) {
    delete p[rootId];
    save(p);
    try { await learnThread(rootId, v.threadId, false); } catch (e: any) { console.error('[learn]', e?.message ?? e); }
  }
}

/** Read the thread and save it if it holds a reusable answer. `forced` = an agent typed #kb. */
const savedBefore = new Set<string>();
const OPEN = new URL('../data/open-threads.json', import.meta.url);
type Open = Record<string, { threadId: string; firstSeen: number }>;
const loadOpen = (): Open => { try { return JSON.parse(readFileSync(OPEN, 'utf8')); } catch { return {}; } };
const saveOpen = (o: Open) => writeFileSync(OPEN, JSON.stringify(o), 'utf8');
export async function learnThread(rootId: string, threadId: string, forced: boolean, announce = true): Promise<string> {
  const msgs = await fetchThreadMessages(threadId);
  if (existsSync(fileFor(rootId))) savedBefore.add(`LRN-${rootId.replace(/[^\w-]/g, '')}`);
  const lines: string[] = [];
  for (const m of msgs) {
    const t = m.text.replace(/#kb\b/gi, '').trim();
    if (!t) continue;
    if (m.senderType === 'user') lines.push(`${config.agentOpenIds.has(m.senderId) && m.senderId !== msgs[0]?.senderId ? 'AGENT' : 'SALES'}: ${t}`);
    else if (isRelayedAgentReply(t)) lines.push(`AGENT: ${t.replace(/^.*?\(Trading Support\)\s*·?\s*(TS-\d+)?\s*/, '')}`);
  }
  if (!lines.some((l) => l.startsWith('AGENT'))) return 'no_agent';
  const e = await learnEntry(lines.join('\n'), forced);
  if (!e || !e.title) { console.log('[learn] could not read thread', rootId); return 'error'; }
  const id = `LRN-${rootId.replace(/[^\w-]/g, '')}`;
  const type = e.answer_type ?? (e.useful ? 'general' : 'no_answer');
  // case-specific answers are kept but always go to the team (with this as a draft); no-answer threads are only recorded
  if (type === 'case_specific') e.needs_human = true;
  const md = `---
id: ${id}
标题: ${e.title}
分类: ${e.category}
需要人工: ${e.needs_human ? '是' : '否'}
关键词: [${e.keywords.join(', ')}]
来源: Trading Support agent reply in a Sales thread (auto-learned, ${type})
最后核对: 未审核
---

## 问题（Sales 常见问法）
${e.question_variants.map((q) => `- ${q}`).join('\n')}

## 结论（给 Sales 看）
${e.conclusion}

## 客户话术（可直接转发）
EN: ${e.client_script_en}
中文：${e.client_script_zh}

## 注意事项
${e.caveats || '（无）'}
`;
  if (type === 'no_answer') {
    // recorded for the team's reference, not used by the bot
    const rec = new URL('../data/learn-records/', import.meta.url);
    mkdirSync(rec, { recursive: true });
    writeFileSync(new URL(`${id}.md`, rec), md, 'utf8');
    const open = loadOpen(); open[rootId] = { threadId, firstSeen: open[rootId]?.firstSeen ?? Date.now() }; saveOpen(open);
    console.log('[learn] recorded (no answer yet)', id, e.title);
    return type;
  }
  { const open = loadOpen(); if (open[rootId]) { delete open[rootId]; saveOpen(open); } }
  mkdirSync(DIR, { recursive: true });
  writeFileSync(new URL(`${id}.md`, DIR), md, 'utf8');
  await loadKb(true);
  console.log('[learn] saved', type, id, e.title);
  if (existsSync(new URL(`${id}.md`, new URL('../data/learn-records/', import.meta.url)))) unlinkSync(new URL(`${id}.md`, new URL('../data/learn-records/', import.meta.url)));
  if (savedBefore.has(id) || !announce) return type; // updated silently / backfill
  savedBefore.add(id);
  await replyCard(rootId, 'Saved to knowledge base', 'green',
    `The team's answer here is now a knowledge-base entry: **${e.title}**\nIf this is wrong, an agent can reply **#wrong** in this thread to remove it.`);
  return type;
}

/** An agent typed #wrong: remove what was learned from this thread. */
export async function forgetThread(rootId: string): Promise<boolean> {
  const p = load(); if (p[rootId]) { delete p[rootId]; save(p); }
  const f = fileFor(rootId);
  if (!existsSync(f)) return false;
  unlinkSync(f);
  await loadKb(true);
  await replyCard(rootId, 'Removed from knowledge base', 'grey', 'Removed. The bot will no longer use the answer from this thread.');
  return true;
}

/** Replies the team sends through the "Trading Support EN" ticket bot look like: "💬 <Agent Name> (Trading Support) · TS-00001 <text>" */
export function isRelayedAgentReply(t: string): boolean {
  const names = (process.env.KB_AGENT_NAMES ?? '').split(',').map((n) => n.trim().toLowerCase()).filter(Boolean);
  const who = t.split('(Trading Support)')[0].toLowerCase();
  return /\(Trading Support\)/.test(t) && names.some((n) => who.includes(n));
}
export const isResolvedNote = (t: string) => /TS-\d+ marked resolved by/i.test(t);

export const DONE = new URL('../data/learned-threads.json', import.meta.url);
type Done = Record<string, number>; // rootId -> number of messages when last learned
export const loadDone = (): Done => { try { const d = JSON.parse(readFileSync(DONE, 'utf8')); return Array.isArray(d) ? Object.fromEntries(d.map((k: string) => [k, 0])) : d; } catch { return {}; } };

/**
 * Safety net that catches every thread, however the agent replied (reply box or ticket bot) and even if the bot was restarted.
 * Every 30 minutes, look at threads from the last 2 days. A thread is learned when an agent has replied AND
 * (the ticket bot marked it resolved OR nobody has written in it for 30 minutes). If new messages arrive later, it is learned again.
 */
export async function scanResolvedThreads(): Promise<void> {
  const done = loadDone();
  // Look back to 2 days before the last finished scan (so a laptop that was off for days catches up), max 30 days
  const LAST = new URL('../data/last-learn-scan.txt', import.meta.url);
  let lastScan = Date.now();
  try { lastScan = Number(readFileSync(LAST, 'utf8')) || Date.now(); } catch { /* first run */ }
  const fromMs = Math.max(Date.now() - 30 * 24 * 3600 * 1000, Math.min(lastScan, Date.now()) - 2 * 24 * 3600 * 1000);
  const since = Math.floor(fromMs / 1000);
  const startedAt = Date.now();
  for (const chatId of config.learnChatIds) {
    let roots: { rootId: string; threadId: string }[] = [];
    try { roots = await listThreadRoots(chatId, since, 60); } catch (e: any) { console.error('[learn] list', chatId, e?.message ?? e); continue; }
    for (const r of roots) {
      try {
        const msgs = await fetchThreadMessages(r.threadId);
        if ((done[r.rootId] ?? -1) >= msgs.length) continue; // nothing new since last time
        const agentReplied = msgs.some((m) => (m.senderType === 'user' && config.agentOpenIds.has(m.senderId)) || (m.senderType !== 'user' && isRelayedAgentReply(m.text)));
        if (!agentReplied) continue;
        const last = Math.max(...msgs.map((m) => m.createTime));
        const quiet = Date.now() - last > QUIET_MS;
        if (!msgs.some((m) => isResolvedNote(m.text)) && !quiet) continue; // still being handled
        done[r.rootId] = msgs.length;
        writeFileSync(DONE, JSON.stringify(done), 'utf8');
        await learnThread(r.rootId, r.threadId, false);
      } catch (e: any) { console.error('[learn] thread', r.rootId, e?.message ?? e); }
    }
  }
  // Threads that had no answer yet: check again (for up to 14 days) in case the answer came later
  const open = loadOpen();
  for (const [rootId, o] of Object.entries(open)) {
    if (Date.now() - o.firstSeen > 14 * 24 * 3600 * 1000) { delete open[rootId]; saveOpen(open); continue; }
    try {
      const msgs = await fetchThreadMessages(o.threadId);
      if ((done[rootId] ?? -1) >= msgs.length) continue;
      if (Date.now() - Math.max(...msgs.map((m) => m.createTime)) < QUIET_MS && !msgs.some((m) => isResolvedNote(m.text))) continue;
      done[rootId] = msgs.length;
      writeFileSync(DONE, JSON.stringify(done), 'utf8');
      await learnThread(rootId, o.threadId, false);
    } catch (e: any) { console.error('[learn] recheck', rootId, e?.message ?? e); }
  }
  writeFileSync(LAST, String(startedAt), 'utf8');
}
