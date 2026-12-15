/** One-off: learn from every old Sales thread (up to 180 days) the same way as new ones. Silent: posts nothing in Lark. */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { config } from '../src/config.js';
import { listThreadRoots, fetchThreadMessages } from '../src/lark.js';
import { learnThread, loadDone, DONE, isRelayedAgentReply } from '../src/learn.js';

const since = Math.floor(Date.now() / 1000) - 180 * 24 * 3600;
const done = loadDone();
const count: Record<string, number> = {};
for (const chatId of config.learnChatIds) {
  const roots = await listThreadRoots(chatId, since, 400);
  console.log(`${chatId}: ${roots.length} threads`);
  let i = 0;
  for (const r of roots) {
    i++;
    if (done[r.rootId] !== undefined) continue;
    try {
      const msgs = await fetchThreadMessages(r.threadId);
      const agent = msgs.some((m) => (m.senderType === 'user' && config.agentOpenIds.has(m.senderId)) || (m.senderType !== 'user' && isRelayedAgentReply(m.text)));
      if (!agent) { count.no_agent = (count.no_agent ?? 0) + 1; continue; }
      const t = await learnThread(r.rootId, r.threadId, false, false);
      count[t] = (count[t] ?? 0) + 1;
      done[r.rootId] = msgs.length;
      writeFileSync(DONE, JSON.stringify(done), 'utf8');
      if (i % 10 === 0) console.log(`  ${i}/${roots.length}`, JSON.stringify(count));
    } catch (e: any) { console.error('  thread error', r.rootId, e?.message ?? e); await new Promise((res) => setTimeout(res, 3000)); }
  }
}
console.log('DONE', JSON.stringify(count));
