/**
 * Turn the last N months of Sales <-> Trading Support conversations into DRAFT knowledge-base entries.
 *
 * Sources (both optional, use either or both):
 *   1. Lark group chats:  HISTORY_CHAT_IDS=oc_xxx,oc_yyy     (bot must be in the group; scope: read all group messages)
 *   2. Lark Base records: HISTORY_BASE_APP_TOKEN=... HISTORY_BASE_TABLE_ID=...  (bot added to the Base; scope: bitable:app:readonly)
 *
 * Output:
 *   data/history/*.jsonl      raw export (backup, never committed to git)
 *   kb/_drafts/*.md           draft Q&A entries; the bot IGNORES this folder.
 *                             A team member reviews each draft and moves the good ones into kb/history/.
 *
 * Run: npx tsx scripts/export-history.ts            (default 6 months; HISTORY_MONTHS=3 to change)
 */
import 'dotenv/config';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import * as lark from '@larksuiteoapi/node-sdk';
import Anthropic from '@anthropic-ai/sdk';

const MONTHS = Number(process.env.HISTORY_MONTHS || 6);
const SINCE_MS = Date.now() - MONTHS * 30 * 24 * 3600 * 1000;
// Who counts as SUPPORT in old chats. Separate from TEAM_OPEN_IDS so testing can keep that one empty.
const TEAM = new Set((process.env.HISTORY_TEAM_OPEN_IDS || process.env.TEAM_OPEN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean));
if (!TEAM.size) { console.error('Set HISTORY_TEAM_OPEN_IDS (Trading Support members) in .env first.'); process.exit(1); }
const MODEL = process.env.ANSWER_MODEL || 'claude-sonnet-5-5';

const client = new lark.Client({
  appId: process.env.LARK_APP_ID!,
  appSecret: process.env.LARK_APP_SECRET!,
  domain: process.env.LARK_DOMAIN === 'feishu' ? lark.Domain.Feishu : lark.Domain.Lark,
});
const anthropic = new Anthropic();

const RAW_DIR = new URL('../data/history/', import.meta.url);
const DRAFT_DIR = new URL('../kb/_drafts/', import.meta.url);

interface Msg { time: number; sender: string; isTeam: boolean; text: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { await sleep(250); return await fn(); }
    catch (e: any) {
      if (e?.response?.data?.code === 99991400 && attempt < 5) { await sleep(2000 * (attempt + 1)); continue; }
      throw e;
    }
  }
}

// ---------------------------------------------------------------- Lark chats
async function exportChat(chatId: string): Promise<Msg[]> {
  const msgs: Msg[] = [];
  let pageToken: string | undefined;
  do {
    const res = await withRetry(() => client.im.message.list({
      params: {
        container_id_type: 'chat',
        container_id: chatId,
        start_time: String(Math.floor(SINCE_MS / 1000)),
        sort_type: 'ByCreateTimeAsc',
        page_size: 50,
        page_token: pageToken,
      },
    }));
    for (const m of res.data?.items ?? []) {
      if (m.msg_type !== 'text' && m.msg_type !== 'post') continue;
      let text = '';
      try {
        const c = JSON.parse(m.body?.content ?? '{}');
        text = c.text ?? (c.content ?? []).flat().map((e: any) => e.text ?? '').join('');
      } catch { /* ignore */ }
      if (!text.trim()) continue;
      const sender = m.sender?.id ?? '';
      msgs.push({ time: Number(m.create_time), sender, isTeam: TEAM.has(sender), text: text.trim() });
    }
    pageToken = res.data?.has_more ? res.data.page_token : undefined;
  } while (pageToken);
  await appendFile(new URL(`chat-${chatId}.jsonl`, RAW_DIR), msgs.map((m) => JSON.stringify(m)).join('\n') + '\n');
  return msgs;
}

/** Split a chat into conversations: a question from a non-team member plus replies within 24 hours. */
function toConversations(msgs: Msg[]): string[] {
  const convs: string[] = [];
  let cur: Msg[] = [];
  for (const m of msgs) {
    const gap = cur.length ? m.time - cur[cur.length - 1].time : 0;
    if (cur.length && (gap > 24 * 3600 * 1000 || cur.length >= 30)) {
      if (cur.some((x) => x.isTeam) && cur.some((x) => !x.isTeam)) convs.push(render(cur));
      cur = [];
    }
    cur.push(m);
  }
  if (cur.some((x) => x.isTeam) && cur.some((x) => !x.isTeam)) convs.push(render(cur));
  return convs;
}

function render(ms: Msg[]): string {
  return ms.map((m) => `${m.isTeam ? 'SUPPORT' : 'SALES'}: ${m.text}`).join('\n');
}

// ---------------------------------------------------------------- Lark Base
async function exportBase(appToken: string, tableId: string): Promise<string[]> {
  const rows: string[] = [];
  let pageToken: string | undefined;
  do {
    const res = await withRetry(() => client.bitable.appTableRecord.list({
      path: { app_token: appToken, table_id: tableId },
      params: { page_size: 500, page_token: pageToken },
    }));
    for (const r of res.data?.items ?? []) {
      const created = Number((r as any).created_time ?? Date.now());
      if (created < SINCE_MS) continue;
      const fields = Object.entries(r.fields ?? {})
        .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
        .join('\n');
      rows.push(fields);
    }
    pageToken = res.data?.has_more ? res.data.page_token : undefined;
  } while (pageToken);
  await writeFile(new URL('base-records.jsonl', RAW_DIR), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return rows;
}

// ---------------------------------------------------------------- extraction
interface Draft { question_variants: string[]; category: string; needs_human: boolean; keywords: string[]; conclusion: string; client_script_en: string; client_script_zh: string; caveats: string }

async function extract(batch: string[], label: string): Promise<Draft[]> {
  for (let attempt = 0; attempt < 2; attempt++) {
  const res = await anthropic.messages.create({
    model: MODEL,
    max_tokens: 12000,
    system: `You turn past Sales <-> Trading Support conversations at a CFD/forex broker into DRAFT knowledge-base entries.
Rules:
- Only create an entry when SUPPORT gave a clear, general answer that would apply to other clients too. Skip one-off cases.
- Merge conversations that ask the same thing.
- Never invent rules, numbers or times that are not in the conversation.
- needs_human = true for anything about compensation, refunds, balance adjustments, risk, disputes, complaints or investigations.
- Remove client names, account numbers, order numbers, emails and phone numbers.
Reply with JSON only: {"entries": [{"question_variants": string[], "category": string, "needs_human": boolean,
"keywords": string[] (English and Chinese), "conclusion": string, "client_script_en": string, "client_script_zh": string, "caveats": string}]}`,
    messages: [{ role: 'user', content: `Source: ${label}\n\n` + batch.map((c, i) => `--- Conversation ${i + 1}\n${c}`).join('\n\n') }],
  });
  const text = res.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('');
  try {
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).entries ?? [];
  } catch {
    console.warn(`could not parse a batch (attempt ${attempt + 1}, stop_reason=${res.stop_reason})`);
  }
  }
  return [];
}

let counter = 0;
async function writeDraft(d: Draft, source: string): Promise<void> {
  counter++;
  const id = `HIST-${String(counter).padStart(4, '0')}`;
  const md = `---
id: ${id}
分类: ${d.category}
需要人工: ${d.needs_human ? '是' : '否'}
关键词: [${d.keywords.join(', ')}]
来源: ${source}（${MONTHS} 个月历史，AI 整理草稿）
最后核对: （审核后填写）
核对人: （审核后填写）
---

## 问题（Sales 常见问法）
${d.question_variants.map((q) => `- ${q}`).join('\n')}

## 结论（给 Sales 看）
${d.conclusion}

## 客户话术（可直接转发）
EN: ${d.client_script_en}
中文：${d.client_script_zh}

## 注意事项
${d.caveats || '（无）'}
`;
  await writeFile(new URL(`${id}.md`, DRAFT_DIR), md, 'utf8');
}

async function main() {
  await mkdir(RAW_DIR, { recursive: true });
  await mkdir(DRAFT_DIR, { recursive: true });

  const chatIds = (process.env.HISTORY_CHAT_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const chatId of chatIds) {
    const msgs = await exportChat(chatId);
    const convs = toConversations(msgs);
    console.log(`chat ${chatId}: ${msgs.length} messages, ${convs.length} Q&A conversations`);
    for (let i = 0; i < convs.length; i += 6) {
      for (const d of await extract(convs.slice(i, i + 6), `Lark chat ${chatId}`)) await writeDraft(d, 'Lark 群聊历史');
    }
  }

  const appToken = process.env.HISTORY_BASE_APP_TOKEN;
  const tableId = process.env.HISTORY_BASE_TABLE_ID;
  if (appToken && tableId) {
    const rows = await exportBase(appToken, tableId);
    console.log(`Lark Base: ${rows.length} records in the last ${MONTHS} months`);
    for (let i = 0; i < rows.length; i += 20) {
      for (const d of await extract(rows.slice(i, i + 20), 'Lark Base inquiry log')) await writeDraft(d, 'Lark Base 工单记录');
    }
  }

  console.log(`\nWrote ${counter} draft(s) to kb/_drafts/. Review them, fill in 最后核对/核对人, and move good ones to kb/history/.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
