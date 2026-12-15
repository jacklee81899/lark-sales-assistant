import { appendFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import type { KbEntry } from './kb.js';

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY

export interface ImageInput {
  data: string; // base64
  mediaType: string;
}

/** Ask the model for JSON and parse it defensively (one retry if the reply is not valid JSON). */
async function askJson<T>(model: string, system: string, content: Anthropic.ContentBlockParam[], maxTokens: number): Promise<T> {
  let lastText = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await anthropic.messages.create({
      model,
      max_tokens: Math.max(1024, attempt === 0 ? maxTokens : maxTokens * 2),
      system: attempt === 0 ? system : system + '\n\nIMPORTANT: reply with ONE valid JSON object only. No text before or after it.',
      messages: [{ role: 'user', content }],
    });
    try {
      appendFileSync(new URL('../data/usage.jsonl', import.meta.url), JSON.stringify({ t: new Date().toISOString(), model, in: res.usage?.input_tokens ?? 0, out: res.usage?.output_tokens ?? 0 }) + '\n');
    } catch { /* ignore */ }
    lastText = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    if (!lastText.trim()) lastText = `[empty reply: stop_reason=${res.stop_reason}, blocks=${res.content.map((b) => b.type).join(',') || 'none'}]`;
    const start = lastText.indexOf('{');
    const end = lastText.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(lastText.slice(start, end + 1)) as T;
      } catch { /* retry */ }
    }
  }
  throw new Error(`model did not return valid JSON: ${lastText.slice(0, 200)}`);
}

function imageBlocks(images: ImageInput[]): Anthropic.ContentBlockParam[] {
  return images.slice(0, 5).map((img) => ({
    type: 'image' as const,
    source: { type: 'base64' as const, media_type: img.mediaType as 'image/png', data: img.data },
  }));
}

// ---------------------------------------------------------------------------
// Gate 1 (cheap model): is this a business question for Trading Support at all?
// ---------------------------------------------------------------------------
export async function isBusinessQuestion(messages: string[], hasImage: boolean): Promise<{ isQuestion: boolean; index: number }> {
  try {
    return await isBusinessQuestionInner(messages, hasImage);
  } catch (e: any) {
    console.error('[gate] failed, treating as a question:', e?.message ?? e);
    return { isQuestion: true, index: messages.length - 1 };
  }
}

async function isBusinessQuestionInner(messages: string[], hasImage: boolean): Promise<{ isQuestion: boolean; index: number }> {
  if (!messages.some((m) => m.trim()) && !hasImage) return { isQuestion: false, index: messages.length - 1 };
  const out = await askJson<{ is_question: boolean; question_index: number }>(
    config.gateModel,
    `You filter messages in a Lark group where Sales staff of a CFD/forex broker ask the Trading Support team questions.
You get the sender's latest messages, numbered. Decide if they contain a real work question or request that Trading Support should answer
(trading conditions, platform issues, MT4/MT5 errors, orders, deposits, withdrawals, accounts, rules, client complaints).
Greetings, thanks, "ok", jokes, chit-chat, file names and announcements are NOT questions.
Sales write very short, messy requests with internal shorthand, and these ARE questions, e.g. "clear nb" (clear a negative balance),
"BA withdraw" (BlackArrow withdrawal), "ib rebate?", "leverage change", "vps", "LD deposit", "cp cannot login". When in doubt, answer true.
question_index = the number of the message that contains the main question.
Reply with JSON only: {"is_question": true|false, "question_index": number}`,
    [{ type: 'text', text: messages.map((m, i) => `[${i}] ${m || '(screenshot)'}`).join('\n') + `\nHas screenshot: ${hasImage}` }],
    60,
  );
  const idx = Number.isInteger(out.question_index) && out.question_index >= 0 && out.question_index < messages.length ? out.question_index : messages.length - 1;
  return { isQuestion: out.is_question === true, index: idx };
}

// ---------------------------------------------------------------------------
// Step 2: understand the real question from the recent chat + screenshots
// ---------------------------------------------------------------------------
export interface Understanding {
  summary: string; // the real question in one or two sentences (English)
  interpreted_question: string; // the question rewritten clearly and completely, in the asker's language
  needs_clarification: boolean; // true when the question has several plausible meanings or is missing what it is about
  clarify_question: string; // one short question back to the asker, offering the likely options
  search_terms: string[]; // words to look up in the knowledge base (English + Chinese)
  sales_language: 'en' | 'zh'; // language Sales wrote in
  client_language: 'en' | 'zh'; // language the client script should use (default = sales_language)
  screenshot_findings: string; // what the screenshots show (errors, order numbers, prices), or ""
  missing_info: string[]; // details needed before anyone could answer
}

export async function understand(transcript: string, images: ImageInput[]): Promise<Understanding> {
  return askJson<Understanding>(
    config.answerModel,
    `You help the Trading Support team of a CFD/forex broker. Read a Lark group transcript (oldest first)
and any screenshots. Work out what the LAST asker really needs.
- Screenshots are often MT4/MT5 errors, order tickets or account pages: read error text, order/ticket numbers, symbols, prices, times.
- summary: ONE short sentence stating only the asker's latest question. Use earlier messages just to resolve references like "this" or "that client"; do not repeat older questions, BOT replies or stray messages.
- Sales often write unclear questions: typos, broken grammar, mixed English/Chinese/Malay, missing words, internal shorthand.
  Rewrite it as interpreted_question: one clear, complete question in the asker's language, choosing the MOST LIKELY meaning
  instead of giving up. Internal shorthand: BA = BlackArrow (license/entity), NB = negative balance, LD = Local Depositor,
  IB = Introducing Broker, KOL = influencer partner, SL/TP = stop loss / take profit, FXBO = back office CRM, CP = Client Portal,
  MT4/MT5 = MetaTrader, VPS = virtual private server for EA trading, EA = expert advisor (trading robot), D/W = deposit / withdrawal.
- needs_clarification = true when you are NOT confident what the asker means or needs: the message
  has several plausible meanings, or it says something happened without saying what they need (e.g. "user already submit ba" —
  submitted what, and what is the problem?). Then write clarify_question: ONE short question in the asker's language that
  offers the 2-3 most likely meanings as options, e.g. "Do you mean (a) ... or (b) ...?". If one meaning is clearly most likely,
  set needs_clarification = false and answer that meaning.
- If the transcript ends with the asker answering an earlier clarifying question, combine both and set needs_clarification = false.
- If the MEANING is clear but the cause is unknown (e.g. "client unable to trade", "deposit not received", "cannot login"),
  do NOT ask: set needs_clarification = false. The answer will list the common causes and checks, and what details to send if still stuck.
- Never invent context that the asker did not write (e.g. do not assume BA, NB or an earlier topic unless the asker mentions it).
- List missing_info only for details that are truly required to answer (e.g. which payment method, submission date, account type).
- search_terms: 3-8 short keywords in BOTH English and Chinese that would match a knowledge-base entry.
Reply with JSON only, matching:
{"summary": string, "interpreted_question": string, "needs_clarification": boolean, "clarify_question": string, "search_terms": string[], "sales_language": "en"|"zh", "client_language": "en"|"zh",
 "screenshot_findings": string, "missing_info": string[]}`,
    [...imageBlocks(images), { type: 'text', text: `Transcript:\n${transcript}` }],
    800,
  );
}

// ---------------------------------------------------------------------------
// Step 3: answer ONLY from the knowledge base, or say it can't
// ---------------------------------------------------------------------------
export interface Answer {
  status: 'answer' | 'clarify' | 'no_source' | 'needs_account_check';
  conclusion: string; // for Sales, in sales_language
  client_script: string; // ready to forward, in client_language
  sources: string[]; // KB ids actually used
  clarify_question: string; // when status = clarify, in sales_language
}

export async function answerFromKb(u: Understanding, entries: KbEntry[], platform?: string): Promise<Answer> {
  const kbText = entries
    .map((e) => `### ${e.id} — ${e.title} (source: ${e.source}; last updated: ${e.lastChecked})\n${e.body.slice(0, 12000)}`)
    .join('\n\n');

  return askJson<Answer>(
    config.answerModel,
    `You are the weekend assistant for the Trading Support team of a CFD/forex broker. You answer Sales staff.
STRICT RULES:
1. Use ONLY the knowledge-base entries provided. Never use outside knowledge, never guess numbers, times or rules.
2. If the entries answer PART of the question, answer that part and say plainly what is not covered (e.g. "the exact amount is not listed; check the account T&C"). Return "no_source" only if the entries do not help at all.
3. For "something is not working" questions (cannot trade, cannot login, deposit not received), give the common causes and checks from the entries as a short numbered checklist, plus which details (MT account, screenshot of the error) to send if it is still not solved. Prefer answering the most likely meaning of the question. Return status "clarify" (with ONE short question) ONLY when the right answer truly depends on a detail you do not have (e.g. which platform or payment method) and a general answer would be misleading.
3b. If the question is about ONE client's account (e.g. "why is his equity zero", "why was his order closed", "check this account")
   and the entries do not explain the cause, return status "needs_account_check" — the team will check the account. In conclusion, give
   (if the entries support it) 1-3 general possible reasons in plain words; otherwise leave conclusion "". Do not ask Sales for the MT login if
   they already gave a client ID or account number — either is fine.
4. Never promise compensation, refunds, balance adjustments or outcomes of reviews. Never blame the client or the company.
4b. Write like a helpful Trading Support colleague. NEVER mention "the knowledge base", "the entries", "sources", "I cannot" or
   what is "not explained/covered". Never comment on whether an ID is a CRM ID or an MT login.
5. conclusion: 1-4 sentences for Sales in ${u.sales_language === 'zh' ? 'Chinese' : 'English'}.
6. client_script: a short, calm, polite message Sales can forward to the client, in ${u.client_language === 'zh' ? 'Chinese' : 'English'}.
7. sources: the ids of the entries you actually relied on.
Reply with JSON only:
{"status": "answer"|"clarify"|"no_source"|"needs_account_check", "conclusion": string, "client_script": string, "sources": string[], "clarify_question": string}`,
    [
      {
        type: 'text',
        text:
          (platform ? `The asker is in the ${platform} Sales group: assume the client is under ${platform} unless they say otherwise.\n` : '') +
          `Question (as understood): ${u.interpreted_question || u.summary}\n` +
          `Summary: ${u.summary}\n` +
          `Screenshot findings: ${u.screenshot_findings || '(none)'}\n` +
          `Possibly missing details: ${u.missing_info.join('; ') || '(none)'}\n\n` +
          `Knowledge base entries:\n${kbText}`,
      },
    ],
    1000,
  );
}

// ---------------------------------------------------------------------------
// Tier B: prepare a draft for Monday review (never sent to the group)
// ---------------------------------------------------------------------------
export async function draftForReview(u: Understanding, entries: KbEntry[], triggers: string[]): Promise<string> {
  const kbText = entries.map((e) => `### ${e.id}\n${e.body}`).join('\n\n') || '(no matching entries)';
  const res = await anthropic.messages.create({
    model: config.answerModel,
    max_tokens: 800,
    system: `Prepare an internal DRAFT for the Trading Support team to review on Monday. It will NOT be sent automatically.
Include: (1) case summary, (2) relevant SOP points from the entries, (3) suggested reply to Sales,
(4) what to check before replying. Never promise compensation or any outcome. Write in English.`,
    messages: [
      {
        role: 'user',
        content: `Flagged for review because of: ${triggers.join(', ')}\nSummary: ${u.summary}\nScreenshot findings: ${u.screenshot_findings || '(none)'}\n\nEntries:\n${kbText}`,
      },
    ],
  });
  return res.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

// ---------------------------------------------------------------------------
// Follow-up inside a thread the bot already answered
// ---------------------------------------------------------------------------
export type FollowUp = 'unresolved' | 'thanks' | 'new_question';

export async function classifyFollowUp(botReply: string, followUp: string): Promise<FollowUp> {
  const out = await askJson<{ intent: FollowUp }>(
    config.gateModel,
    `A Sales person replied inside a thread where the Trading Support assistant already answered.
Classify the reply:
- "unresolved": the answer did not help, is unclear, the guide did not work, they still need a person, or they add details to the same problem
- "thanks": thanks, ok, solved, acknowledgement
- "new_question": a different, new question
Reply with JSON only: {"intent": "unresolved" | "thanks" | "new_question"}`,
    [{ type: 'text', text: `Assistant's earlier reply:\n${botReply.slice(0, 1500)}\n\nSales reply:\n${followUp}` }],
    40,
  );
  return out.intent ?? 'unresolved';
}

// ---------------------------------------------------------------------------
// Case details needed before a human picks it up
// ---------------------------------------------------------------------------
export interface CaseInfo { account_specific: boolean; account_number: string; order_number: string }

export async function extractCaseInfo(text: string): Promise<CaseInfo> {
  try {
    const out = await askJson<CaseInfo>(
      config.gateModel,
      `From a Sales message about a client of a CFD/forex broker, extract case details.
- account_specific: true if checking it needs a specific client's account (cannot trade, login, deposit/withdrawal not received,
  orders, stop out, balance, compensation, account restrictions). false for general policy / how-to / definition questions.
- account_number: the MT4/MT5 trading account, client ID or CRM ID if given (any of them is fine), else "".
- order_number: an order / ticket / position / deposit / withdrawal reference if given, else "".
Reply with JSON only: {"account_specific": boolean, "account_number": string, "order_number": string}`,
      [{ type: 'text', text }],
      80,
    );
    return { account_specific: !!out.account_specific, account_number: String(out.account_number ?? '').trim(), order_number: String(out.order_number ?? '').trim() };
  } catch {
    const acct = text.match(/\b\d{5,10}\b/)?.[0] ?? '';
    return { account_specific: true, account_number: acct, order_number: '' };
  }
}

// ---------------------------------------------------------------------------
// Re-rank search candidates by meaning
// ---------------------------------------------------------------------------
export async function rerank(question: string, items: { id: string; title: string; snippet: string }[]): Promise<string[]> {
  const out = await askJson<{ relevant: string[] }>(
    config.gateModel,
    `You pick knowledge-base entries that help answer a Sales question at a CFD/forex broker.
Return the ids of entries that are really about the question, most useful first (max 4). Ignore entries that only share words.
Reply with JSON only: {"relevant": string[]}`,
    [{ type: 'text', text: `Question: ${question}\n\nEntries:\n` + items.map((i) => `[${i.id}] ${i.title}\n${i.snippet.replace(/\s+/g, ' ')}`).join('\n\n') }],
    200,
  );
  return (out.relevant ?? []).filter((id) => items.some((i) => i.id === id));
}

// ---------------------------------------------------------------------------
// Turn an agent's answer into a general knowledge-base entry
// ---------------------------------------------------------------------------
export interface LearnedEntry { useful: boolean; reason?: string; answer_type: 'general' | 'case_specific' | 'no_answer'; title: string; category: string; needs_human: boolean; keywords: string[]; question_variants: string[]; conclusion: string; client_script_en: string; client_script_zh: string; caveats: string }

export async function learnEntry(thread: string, forced: boolean): Promise<LearnedEntry | null> {
  return askJson<LearnedEntry>(
    config.answerModel,
    `Below is a Lark thread between Sales and Trading Support agents (AGENT) at a CFD/forex broker.
Every thread is recorded. Classify it with answer_type:
- "general": the AGENTs explained something that applies to other clients too (a rule, a cause, a process, how something works).
  Agents usually reply casually with a short explanation — that is enough.
- "case_specific": the AGENTs handled this one client's case (checked the account, made a decision for this case) with no general rule
  that can be reused. Still write the entry: describe the type of issue, what the team checked and concluded, so the team has a draft next time.
- "no_answer": the AGENTs only asked for details / said they are checking, and never gave an answer.
useful = true unless answer_type is "no_answer".
Always write the entry (for no_answer, a short record of what was asked):
- Keep only what applies generally. Remove client names, account numbers, order numbers and case-specific amounts.
- Use only what the AGENTs said. Do not add facts. Write client_script_en / client_script_zh yourself as a polite rewording of the agents' explanation.
- needs_human = true if it involves compensation, refunds, balance adjustments, risk decisions or disputes.
- keywords: 5-12 short words in English and Chinese, include Sales shorthand if relevant (NB, BA, IB, CP...).
Reply with JSON only: {"useful": boolean, "answer_type": "general"|"case_specific"|"no_answer", "reason": string, "title": string, "category": string, "needs_human": boolean, "keywords": string[],
"question_variants": string[], "conclusion": string, "client_script_en": string, "client_script_zh": string, "caveats": string}`,
    [{ type: 'text', text: thread }],
    1800,
  );
}
