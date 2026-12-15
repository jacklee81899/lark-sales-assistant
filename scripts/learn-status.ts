/** Report: every thread of the last 3 days in the learning groups, and why it was / wasn't saved. */
import 'dotenv/config';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { config } from '../src/config.js';
import { listThreadRoots, fetchThreadMessages } from '../src/lark.js';
import { loadDone, isRelayedAgentReply, isResolvedNote } from '../src/learn.js';

const since = Math.floor(Date.now() / 1000) - 3 * 24 * 3600;
const done = loadDone();
const pending = (() => { try { return JSON.parse(readFileSync(new URL('../data/pending-learn.json', import.meta.url), 'utf8')); } catch { return {}; } })();
const out: string[] = ['| Group | Started | First message | Who replied | Resolved? | Status |', '|---|---|---|---|---|---|'];
const names: Record<string, string> = {};
try { for (const l of readFileSync(new URL('../data/chats.txt', import.meta.url), 'utf8').split('\n')) { const m = l.match(/(oc_\w+)\s+(.*)/); if (m) names[m[1]] = m[2].trim(); } } catch {}
for (const chatId of config.learnChatIds) {
  const roots = await listThreadRoots(chatId, since, 20);
  for (const r of roots) {
    const msgs = await fetchThreadMessages(r.threadId);
    const first = msgs[0];
    const users = new Set(msgs.filter((m) => m.senderType === 'user').map((m) => m.senderId));
    const agentDirect = msgs.some((m) => m.senderType === 'user' && config.agentOpenIds.has(m.senderId));
    const relayed = msgs.filter((m) => m.senderType !== 'user' && /\(Trading Support\)/.test(m.text));
    const relayedOurs = relayed.some((m) => isRelayedAgentReply(m.text));
    const who = [agentDirect ? 'agent (reply box)' : '', relayedOurs ? 'agent (ticket bot)' : '', relayed.length && !relayedOurs ? 'other agent via ticket bot: ' + relayed.map((m) => m.text.split('(Trading Support)')[0].replace(/[^\w ]/g, '').trim()).join('/') : '', !agentDirect && !relayed.length ? `${users.size} people, no agent` : ''].filter(Boolean).join(', ');
    const resolved = msgs.some((m) => isResolvedNote(m.text));
    const id = `LRN-${r.rootId.replace(/[^\w-]/g, '')}`;
    const status = existsSync(new URL(`../kb/learned/${id}.md`, import.meta.url)) ? 'SAVED'
      : existsSync(new URL(`../data/learn-records/${id}.md`, import.meta.url)) ? 'recorded (no answer)'
      : pending[r.rootId] ? 'waiting 30 min' : done[r.rootId] !== undefined ? 'processed, nothing saved' : 'NOT PROCESSED';
    out.push(`| ${names[chatId] ?? chatId} | ${new Date(first?.createTime ?? 0).toISOString().slice(5, 16)} | ${(first?.text ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 70)} | ${who} | ${resolved ? 'yes' : 'no'} | ${status} |`);
  }
}
writeFileSync(new URL('../data/learn-status.md', import.meta.url), out.join('\n'), 'utf8');
console.log(out.length - 2, 'threads');
