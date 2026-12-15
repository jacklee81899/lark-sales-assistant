import { config } from './config.js';
import { Debouncer } from './debounce.js';
import { fetchRecentMessages, fetchThreadMessages, downloadImage, replyCard, parseContent, type ChatMessage, type CardColor } from './lark.js';
import { retrieve } from './retrieval.js';
import { bridgeEvent } from './bridge.js';
import { noteAgentReply, learnThread, forgetThread } from './learn.js';
import { isBusinessQuestion, understand, answerFromKb, draftForReview, classifyFollowUp, extractCaseInfo, type ImageInput } from './ai.js';
import { loadKb, searchKb } from './kb.js';
import { hitsTierB, soundsLikePromise } from './router.js';
import { logQa as writeLog, type QaRecord } from './log.js';
import { loadPlatforms, platformForChat, helpCenterSearchUrl } from './helpcenter.js';
import { handOff, isOnShift } from './handoff.js';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';

/** Diagnostic log: prints to the window AND writes data/debug.log so support can read it. */
export function dbg(...parts: unknown[]): void {
  const line = `[${new Date().toISOString()}] ` + parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
  console.log(line);
  try {
    mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
    appendFileSync(new URL('../data/debug.log', import.meta.url), line + '\n');
  } catch { /* ignore */ }
}

interface Incoming {
  messageId: string;
  chatId: string;
  senderId: string;
  text: string;
  imageKeys: string[];
  rootId?: string; // set when the message is a reply inside a thread
}

async function logQa(rec: QaRecord): Promise<void> {
  // keep the ORIGINAL question of a thread; later follow-ups in it must not overwrite it
  const prev = answeredThreads.get(rec.messageId);
  answeredThreads.set(rec.messageId, { reply: rec.reply, question: prev?.question || rec.summary, status: rec.status, askerId: prev?.askerId || rec.askerId });
  if (rec.status !== 'handed_off') bridgeEvent({ type: 'engaged', root: rec.messageId, chatId: rec.chatId, askerId: rec.askerId });
  await writeLog(rec);
}

/** Root messages the bot has answered, with what it said (for thread follow-ups). Rebuilt from the log at start. */
const answeredThreads = new Map<string, { reply: string; question: string; status?: string; askerId?: string }>();
try {
  for (const line of readFileSync(new URL('../data/qa-log.jsonl', import.meta.url), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (r.messageId && !answeredThreads.has(r.messageId)) answeredThreads.set(r.messageId, { reply: r.reply ?? '', question: r.summary ?? '', status: r.status, askerId: r.askerId });
  }
} catch { /* no log yet */ }

const seen = new Set<string>(); // Lark can redeliver events; ignore duplicates

const debouncer = new Debouncer<Incoming>(config.debounceMs, async (_key, items) => {
  try {
    await handleQuestion(items);
  } catch (err: any) {
    dbg('ERROR while handling question:', err?.message ?? String(err), err?.status ?? '', err?.error ?? '');
  }
});

/** Entry point for every `im.message.receive_v1` event. Cheap checks only; heavy work happens after debounce. */
export function onMessageEvent(data: any): void {
  const msg = data?.message;
  const sender = data?.sender;
  if (!msg || !sender) return;
  dbg('event received', { chat: msg.chat_id, chat_type: msg.chat_type, type: msg.message_type, sender_type: sender.sender_type });

  if (seen.has(msg.message_id)) return;
  seen.add(msg.message_id);
  if (seen.size > 5000) seen.clear();

  // 1. Group chats only, and only the groups we were told to watch
  if (msg.chat_type !== 'group') return dbg('skip: not a group chat');

  // 1b. Learning: the agents in KB_AGENT_OPEN_IDS replying in any Sales thread (groups the bot is in)
  if (msg.root_id && msg.thread_id && sender.sender_type === 'user' && config.agentOpenIds.has(sender.sender_id?.open_id ?? '')
      && (config.learnChatIds.has(msg.chat_id) || !config.learnChatIds.size)) {
    const t = parseContent(msg.message_type, msg.content).text;
    if (/#wrong\b/i.test(t)) { forgetThread(msg.root_id).catch((e) => dbg('forget failed:', e?.message ?? String(e))); return; }
    if (/#kb\b/i.test(t)) { learnThread(msg.root_id, msg.thread_id, true).catch((e) => dbg('learn failed:', e?.message ?? String(e))); return; }
    noteAgentReply(msg.root_id, msg.thread_id, msg.chat_id);
    dbg('learn: agent replied in thread, will check in 30 min', msg.root_id);
  }
  if (config.allowedChatIds.size && !config.allowedChatIds.has(msg.chat_id)) return dbg('skip: chat not in ALLOWED_CHAT_IDS');

  // 2. The bot now works 7 days a week (on/off shift only changes how hand-overs are made)

  // 3. Ignore bots and our own team
  if (sender.sender_type !== 'user') return dbg('skip: sender is not a user');
  const senderId = sender.sender_id?.open_id ?? '';
  const { text, imageKeys } = parseContent(msg.message_type, msg.content);

  if (config.teamOpenIds.has(senderId)) return dbg('skip: sender is a team member');
  if (msg.root_id && config.agentOpenIds.has(senderId) && answeredThreads.get(msg.root_id)?.askerId !== senderId) return dbg('skip: agent answering in a thread');

  dbg(`queued`, { text: text.slice(0, 80), images: imageKeys.length });
  // 4. Wait until this person stops typing, then handle all their messages together
  // Looks complete? (question mark, or a real sentence) -> short wait. Otherwise wait longer for the rest.
  const looksComplete = /[?？]\s*$/.test(text.trim()) || text.trim().length >= 25;
  const wait = looksComplete ? config.debounceMs : config.debounceLongMs;
  const rootId: string | undefined = msg.root_id || undefined;
  // Thread replies are kept apart from new questions in the main chat
  debouncer.push(`${msg.chat_id}:${senderId}:${rootId ?? 'main'}`, {
    messageId: msg.message_id,
    chatId: msg.chat_id,
    senderId,
    text,
    imageKeys,
    rootId,
  }, wait);
}

async function handleQuestion(items: Incoming[]): Promise<void> {
  let last = items[items.length - 1];
  const newText = items.map((i) => i.text).filter(Boolean).join('\n');

  // ---- Reply inside a thread the bot already answered ----
  const root = last.rootId;
  let clarified = '';
  const rootThread = root ? answeredThreads.get(root) : undefined;
  if (root && rootThread?.status === 'intake') {
    const prev = intakes.get(root);
    const hasImg = items.some((i) => i.imageKeys.length > 0);
    await escalate({
      ...(prev ?? { root, chatId: last.chatId, askerId: last.senderId, lang: /[\u4e00-\u9fff]/.test(newText) ? 'zh' : 'en', kind: 'C', reason: 'needs review', question: rootThread.question, text: rootThread.question, hasImage: false }),
      text: `${prev?.text ?? rootThread.question}\n${newText}`,
      hasImage: (prev?.hasImage ?? false) || hasImg,
      attempt: 1,
    });
    return;
  }
  if (root && rootThread?.status === 'clarify') {
    // Sales is answering the bot's clarifying question: combine and answer the original question now
    clarified = `Original question: ${rootThread.question}\nThe assistant asked: "${rootThread.reply}"\nThe asker replied: ${newText}`;
    dbg('clarification received for thread', root);
  } else if (root && answeredThreads.has(root)) {
    const thread = answeredThreads.get(root)!;
    const intent = await classifyFollowUp(thread.reply, newText);
    dbg('thread follow-up:', intent);
    if (intent === 'thanks') return;
    if (intent === 'unresolved') {
      const lang: 'en' | 'zh' = /[\u4e00-\u9fff]/.test(newText) ? 'zh' : 'en';
      const reply = lang === 'zh'
        ? (isOnShift(new Date(), config.timezone) || config.testMode ? '收到，已通知 Trading Support 同事，会在这个帖子回复你。' : '收到，已登记，同事上班后会在这个帖子回复你。')
        : (isOnShift(new Date(), config.timezone) || config.testMode ? "Got it — I've notified the Trading Support team. An agent will reply here in this thread." : "Got it — it's logged, and an agent will reply here once on shift.");
      await escalate({ root, chatId: last.chatId, askerId: last.senderId, lang, kind: 'C',
        reason: 'Sales says the answer did not solve it', question: thread.question, text: `${thread.question}\n${newText}`,
        hasImage: items.some((i) => i.imageKeys.length > 0) });
      await logQa({
        time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
        tier: 'C', status: 'followup_escalated', summary: newText, reply, sources: [],
      });
      return;
    }
    // new_question: answer it normally, inside the same thread
  }

  const hasImage = items.some((i) => i.imageKeys.length > 0);

  if (!clarified) {
    // Gate: is this a business question at all? (cheap model)
    const gate = await isBusinessQuestion(items.map((i) => i.text), hasImage);
    dbg('gate: is business question =', gate.isQuestion, 'question in message #', gate.index);
    if (!gate.isQuestion) {
      if (!root) bridgeEvent({ type: 'ignored', root: last.messageId, chatId: last.chatId, askerId: last.senderId, messageIds: items.map((i) => i.messageId) });
      return;
    }
    // Reply under the message that actually holds the question, not just the last one sent
    last = items[gate.index] ?? last;
  }

  // Context: last N messages in the group + screenshots from the asker's messages
  const history = await fetchRecentMessages(last.chatId, config.historyCount);
  const transcript = formatTranscript(history, last.senderId) + (clarified ? `\n\n${clarified}` : '');
  const images: ImageInput[] = [];
  for (const it of items) {
    for (const key of it.imageKeys) {
      const img = await downloadImage(it.messageId, key);
      if (img) images.push(img);
    }
  }

  let u;
  try {
    u = await understand(transcript, images);
  } catch (err: any) {
    dbg('understand failed, handing to team:', err?.message ?? String(err));
    const lang: 'en' | 'zh' = /[\u4e00-\u9fff]/.test(newText) ? 'zh' : 'en';
    await tierC(last, newText, lang);
    return;
  }
  const kb = await loadKb();
  if (!clarified && u.needs_clarification && u.clarify_question) {
    dbg('unclear question, asking:', u.clarify_question);
    await sendCard(last.messageId, 'Q', u.sales_language, u.clarify_question);
    await logQa({
      time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
      tier: 'A', status: 'clarify', summary: newText, reply: u.clarify_question, sources: [],
    });
    return;
  }
  const platform = platformForChat(await loadPlatforms(), last.chatId);
  const { entries, candidates: hits } = await retrieve(kb, u.interpreted_question || u.summary, u.search_terms, newText, platform?.name);
  const top = hits[0]?.score ?? 0;
  dbg('understood:', u.summary, '| kb hits:', hits.map((h) => `${h.entry.id}(${h.score.toFixed(1)})`).join(', ') || 'none', '| used:', entries.map((e) => e.id));

  // ---- Tier B: money / risk / disputes. Decided by code, before the AI answers. ----
  const triggers = [
    ...hitsTierB(`${newText}\n${u.summary}\n${u.screenshot_findings}`),
    ...(entries[0]?.needsHuman ? [`kb:${entries[0].id}`] : []),
  ];
  if (triggers.length) {
    const draft = await draftForReview(u, entries, triggers);
    await logQa({
      time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
      tier: 'B', status: 'review_draft', summary: u.summary, reply: '', draft,
      sources: entries.map((e) => e.id), triggers,
    });
    await escalate({ root: last.messageId, chatId: last.chatId, askerId: last.senderId, lang: u.sales_language, kind: 'B',
      reason: 'needs manual review: funds / risk / dispute', question: u.interpreted_question || u.summary, text: newText, hasImage });
    return;
  }

  // ---- Tier C: nothing relevant in the knowledge base ----
  if (!entries.length) {
    await tierC(last, u.summary, u.sales_language, platform ? helpCenterSearchUrl(platform, u.search_terms) : undefined);
    return;
  }

  // ---- Try Tier A: answer strictly from the knowledge base ----
  let ans;
  try { ans = await answerFromKb(u, entries, platform?.name); }
  catch (e: any) { dbg('answer failed (credits/network?):', e?.message ?? String(e)); await tierC(last, u.summary, u.sales_language); return; }
  dbg('answer status:', ans.status, 'sources:', ans.sources);

  if (ans.status === 'clarify' && ans.clarify_question) {
    await sendCard(last.messageId, 'Q', u.sales_language, ans.clarify_question);
    await logQa({
      time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
      tier: 'A', status: 'clarify', summary: u.summary, reply: ans.clarify_question, sources: ans.sources,
    });
    return;
  }

  // About one client's account and the cause isn't in our docs -> the team checks the account (no guessing)
  if (ans.status === 'needs_account_check') {
    await logQa({
      time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
      tier: 'C', status: 'account_check', summary: u.summary, reply: ans.conclusion, sources: ans.sources,
    });
    await escalate({ root: last.messageId, chatId: last.chatId, askerId: last.senderId, lang: u.sales_language, kind: 'C',
      reason: 'account check needed', question: u.interpreted_question || u.summary, text: newText, hasImage, note: ans.conclusion });
    return;
  }

  if (ans.status !== 'answer' || !ans.sources.length) {
    // The text could not answer it, but a Help Center guide clearly matches (often the steps are in screenshots):
    // send Sales straight to that guide instead of a generic "logged" reply.
    const guide = hits.find((h) => h.entry.url && h.entry.id.startsWith('HC-') && !h.entry.needsHuman && h.score >= Math.max(10, top * 0.8))?.entry;
    if (guide) {
      const reply = u.sales_language === 'zh'
        ? `Help Center 有这个操作的详细步骤（含截图）：\n- [${guide.title}](${guide.url})\n\n照着做还是解决不了的话，直接在这个帖子回复，同事会跟进。`
        : `The Help Center has a step-by-step guide for this (with screenshots):\n- [${guide.title}](${guide.url})\n\nIf it doesn't solve it, just reply in this thread and the team will follow up.`;
      await sendCard(last.messageId, 'G', u.sales_language, reply);
      await logQa({
        time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
        tier: 'A', status: 'guide_link', summary: u.summary, reply, sources: [guide.id],
      });
      return;
    }
    await tierC(last, u.summary, u.sales_language, platform ? helpCenterSearchUrl(platform, u.search_terms) : undefined);
    return;
  }

  // Safety net: if the generated reply itself mentions money/risk words, do not send it.
  const afterTriggers = soundsLikePromise(`${ans.conclusion}\n${ans.client_script}`);
  if (afterTriggers.length) {
    await logQa({
      time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
      tier: 'B', status: 'review_draft', summary: u.summary, reply: '',
      draft: `${ans.conclusion}\n\n${ans.client_script}`, sources: ans.sources, triggers: afterTriggers,
    });
    await escalate({ root: last.messageId, chatId: last.chatId, askerId: last.senderId, lang: u.sales_language, kind: 'B',
      reason: 'needs manual review: funds / risk / dispute', question: u.interpreted_question || u.summary, text: newText, hasImage });
    return;
  }

  // Only Help Center links go to Sales (the team wiki is internal / L3 confidential)
  const links = entries.filter((e) => e.url && e.id.startsWith('HC-') && ans.sources.includes(e.id)).map((e) => ({ title: e.title, url: e.url }));
  // No matching article? Still point Sales to the Help Center search, which always shows the latest content
  if (!links.length && platform) links.push({ title: u.sales_language === 'zh' ? '在 Help Center 搜索相关文章' : 'Search the Help Center for this topic', url: helpCenterSearchUrl(platform, u.search_terms) });
  // Answers that lean on past-chat entries nobody has reviewed yet get a gentle warning
  const unverified = entries.some((e) => ans.sources.includes(e.id) && /未审核/.test(e.lastChecked));
  const learned = entries.some((e) => ans.sources.includes(e.id) && e.id.startsWith('LRN-'));
  let reply = formatTierA(u.sales_language, ans.conclusion, ans.client_script, links, u.interpreted_question);
  if (learned) {
    reply += u.sales_language === 'zh'
      ? "\n\n<font color='orange'>⚠️ 此答案来自团队近期的回复，尚未正式审核，发给客户前请先确认。</font>"
      : "\n\n<font color='orange'>⚠️ Based on a recent team reply, not yet formally reviewed. Please double-check before sending to the client.</font>";
  } else if (unverified) {
    reply += u.sales_language === 'zh'
      ? "\n\n<font color='orange'>⚠️ 此答案参考了过往个案，规则可能已更新，发给客户前请先确认。</font>"
      : "\n\n<font color='orange'>⚠️ Based on a past case — rules may have changed. Please double-check before sending to the client.</font>";
  }
  await sendCard(last.messageId, 'A', u.sales_language, reply);
  await logQa({
    time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
    tier: 'A', status: 'answer', summary: u.summary, reply, sources: ans.sources,
  });
}

async function tierC(last: Incoming, summary: string, lang: 'en' | 'zh', searchUrl?: string): Promise<void> {
  await logQa({
    time: new Date().toISOString(), chatId: last.chatId, messageId: last.messageId, askerId: last.senderId,
    tier: 'C', status: 'no_source', summary, reply: '', sources: [],
  });
  await escalate({ root: last.messageId, chatId: last.chatId, askerId: last.senderId, lang, kind: 'C',
    reason: 'no answer in the knowledge base', question: summary, text: summary, hasImage: last.imageKeys.length > 0, searchUrl });
}

// ---------------------------------------------------------------------------
// Escalation to a human: make sure the case has what the team needs first
// ---------------------------------------------------------------------------
interface EscalateOpts {
  root: string; chatId: string; askerId: string; lang: 'en' | 'zh'; kind: 'B' | 'C';
  reason: string; question: string; text: string; hasImage: boolean; searchUrl?: string; attempt?: number; note?: string;
}
const intakes = new Map<string, EscalateOpts>(); // threads where we asked Sales for case details

async function escalate(o: EscalateOpts): Promise<void> {
  const info = await extractCaseInfo(o.text);
  const needsAccount = (o.kind === 'B' || info.account_specific) && !info.account_number;
  const zh = o.lang === 'zh';

  if (needsAccount && (o.attempt ?? 0) < 1) {
    // Ask once for the details before bothering the team
    const ask = zh
      ? `为了让 Trading Support 同事尽快处理，请在这个帖子回复：\n1. **MT 交易账号或 Client ID**（必填）\n2. 错误信息的**截图**（如有）\n3. **订单号 / 单号**（如相关）`
      : `So the Trading Support team can check this quickly, please reply in this thread with:\n1. **MT account number or Client ID** (required)\n2. A **screenshot** of the error (if any)\n3. The **order / ticket number** (if relevant)`;
    const pre = o.kind === 'B' ? tierBReply(o.lang) : (o.note ? (zh ? `常见原因：${o.note}\n\n需要同事查看这个账户。` : `Common reasons: ${o.note}\n\nThis needs the team to check the account.`) : '');
    const body = pre ? `${pre}\n\n${ask}` : ask;
    await sendCard(o.root, o.kind === 'B' ? 'B' : 'Q', o.lang, body);
    intakes.set(o.root, o);
    await logQa({ time: new Date().toISOString(), chatId: o.chatId, messageId: o.root, askerId: o.askerId,
      tier: o.kind, status: 'intake', summary: o.question, reply: ask, sources: [] });
    dbg('asked Sales for case details', { root: o.root, kind: o.kind });
    return;
  }

  // Tell Sales it's with the team
  let confirm: string;
  if (o.kind === 'B') confirm = tierBReply(o.lang);
  else {
    const now = isOnShift(new Date(), config.timezone) || config.testMode;
    confirm = zh
      ? (now ? '已通知 Trading Support 同事，他们会直接在这个帖子回复你。' : '现在是非上班时间，已登记，同事上班后会在这个帖子回复你。')
      : (now ? "I've notified the Trading Support team — an agent will reply to you right here in this thread." : "We're outside working hours. It's logged, and an agent will reply here once on shift.");
    if (o.searchUrl) confirm += zh ? `\n\n你也可以先在 [Help Center 搜索](${o.searchUrl}) 看看有没有相关说明。` : `\n\nMeanwhile you can [search the Help Center](${o.searchUrl}) for this topic.`;
  }
  if (o.note && o.kind === 'C') confirm = (zh ? `常见原因：${o.note}\n\n需要同事查看这个账户。` : `Common reasons: ${o.note}\n\nThis needs the team to check the account.`) + '\n\n' + confirm;
  await sendCard(o.root, o.kind === 'B' ? 'B' : 'C', o.lang, confirm);

  // What the agent sees
  const details = [
    `Account / Client ID: ${info.account_number || 'not provided'}`,
    `Order / ticket: ${info.order_number || '-'}`,
    `Screenshot: ${o.hasImage ? 'yes (in this thread)' : 'no'}`,
    `Summary: ${o.question}`,
  ].join('\n');
  await handOff(o.root, o.reason, details, o.chatId, o.askerId);
  intakes.delete(o.root);
  await logQa({ time: new Date().toISOString(), chatId: o.chatId, messageId: o.root, askerId: o.askerId,
    tier: o.kind, status: 'handed_off', summary: o.question, reply: confirm, sources: [] });
}

function tierBReply(lang: 'en' | 'zh'): string {
  return lang === 'zh'
    ? '这个问题需要 Trading Support 团队人工核实，同事会在这个帖子回复你（非上班时间则在同事上班后回复）。在此之前请勿向客户做任何承诺。'
    : 'This case needs a manual review by the Trading Support team. An agent will reply here in this thread (outside working hours: once on shift). Please do not make any commitment to the client before then.';
}

function formatTierA(lang: 'en' | 'zh', conclusion: string, script: string, links: { title: string; url: string }[], understood?: string): string {
  const more = links.length
    ? (lang === 'zh' ? '\n\n**Help Center 相关文章**\n' : '\n\n**Related Help Center article**\n') + links.map((l) => `- [${l.title}](${l.url})`).join('\n')
    : '';
  // Show how the bot read the question, so Sales can correct it if it guessed wrong
  const q = understood
    ? (lang === 'zh' ? `<font color='grey'>理解为：${understood}</font>\n\n` : `<font color='grey'>Understood as: ${understood}</font>\n\n`)
    : '';
  return lang === 'zh'
    ? `${q}**结论**\n${conclusion}\n\n**可转给客户的话术**\n${script}${more}`
    : `${q}**Answer**\n${conclusion}\n\n**Message you can forward to the client**\n${script}${more}`;
}

const CARD: Record<'A' | 'B' | 'C' | 'Q' | 'G', { color: CardColor; en: string; zh: string }> = {
  A: { color: 'green', en: 'Answer', zh: '回答' },
  B: { color: 'orange', en: 'Needs manual review', zh: '需要人工复核' },
  C: { color: 'grey', en: 'Passed to the team', zh: '已转交团队' },
  Q: { color: 'blue', en: 'A few more details needed', zh: '需要补充资料' },
  G: { color: 'green', en: 'Help Center guide', zh: 'Help Center 操作指南' },
};

async function sendCard(messageId: string, kind: 'A' | 'B' | 'C' | 'Q' | 'G', lang: 'en' | 'zh', body: string): Promise<void> {
  const c = CARD[kind];
  const note = lang === 'zh'
    ? 'Trading Support 助手自动回复 · 由团队复核'
    : 'Auto-reply from the Trading Support assistant · reviewed by the team';
  await replyCard(messageId, lang === 'zh' ? c.zh : c.en, c.color, body, note);
}

function formatTranscript(history: ChatMessage[], askerId: string): string {
  // Only the asker's own recent messages (last 15 minutes): enough to join a question split over several messages,
  // without mixing in other people's questions or older, unrelated topics.
  const since = Date.now() - 15 * 60 * 1000;
  const mine = history.filter((m) => m.senderId === askerId && m.createTime >= since);
  return mine
    .map((m) => {
      const img = m.imageKeys.length ? ` [${m.imageKeys.length} screenshot(s)]` : '';
      return `ASKER: ${m.text}${img}`;
    })
    .join('\n');
}

