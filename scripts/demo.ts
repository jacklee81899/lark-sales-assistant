/**
 * Try the bot in your terminal. No Lark app needed.
 *
 *   npm run demo                      six sample questions, then type your own
 *   npm run demo -- "your question"   one question
 *   npm run demo -- --ai              same, with Claude (needs ANTHROPIC_API_KEY)
 *
 * Offline mode uses the real safety rules (src/router.ts) and the real keyword search (src/kb.ts) and prints the
 * matching entry as written. It does not call any AI, so it cannot rephrase, read shorthand or re-rank.
 * All knowledge in demo/kb is fictional.
 */
import 'dotenv/config';
import { createInterface } from 'node:readline/promises';

// The demo never connects to Lark, so placeholders are enough for the settings check
process.env.LARK_APP_ID ||= 'demo';
process.env.LARK_APP_SECRET ||= 'demo';
process.env.KB_DIR = 'demo/kb';

const { loadKb, searchKb } = await import('../src/kb.js');
const { hitsTierB, soundsLikePromise } = await import('../src/router.js');

const args = process.argv.slice(2);
const useAi = args.includes('--ai');
const asked = args.filter((a) => a !== '--ai').join(' ').trim();
if (useAi && !process.env.ANTHROPIC_API_KEY) {
  console.error('--ai needs ANTHROPIC_API_KEY in .env. Run "npm run demo" for the offline version.');
  process.exit(1);
}

const SAMPLES = [
  'client forgot mt5 password, how to reset ah',
  '客户想改杠杆怎么做',
  'client says slippage was huge, he wants compensation',
  '客户说被爆仓不公平，要求赔偿',
  'does the mobile app have dark mode?',
  'ok thanks!',
];

const colour = (n: number) => (s: string) => (process.stdout.isTTY || process.env.FORCE_COLOR ? `\x1b[${n}m${s}\x1b[0m` : s);
const bold = colour(1), grey = colour(90), green = colour(32), orange = colour(33), blue = colour(36);

type Lang = 'en' | 'zh';
const T = {
  en: { answer: 'Answer', script: 'Forward to client', review: 'A person will review this. Please do not promise the client anything yet.', none: 'Nothing reliable in the knowledge base, so the bot does not guess.' },
  zh: { answer: '结论', script: '可转给客户', review: '需要人工复核，同事会跟进。在此之前请勿向客户做任何承诺。', none: '知识库里没有可靠答案，机器人不会乱猜。' },
};

function section(body: string, name: string, lang: Lang): string {
  const part = body.split(/^## /m).find((p) => p.startsWith(name)) ?? '';
  return part.match(new RegExp(`^${lang.toUpperCase()}: (.*)$`, 'm'))?.[1] ?? '';
}

function answered(lang: Lang, conclusion: string, script: string, sources: string): void {
  console.log(green(`  ● ${bold('ANSWERED')}`) + grey(`  source: ${sources}`));
  console.log(`    ${bold(T[lang].answer)}: ${conclusion}`);
  console.log(`    ${bold(T[lang].script)}: ${script}`);
}
function review(lang: Lang, why: string[]): void {
  console.log(orange(`  ● ${bold('HUMAN REVIEW')}`) + grey(`  matched: ${why.join(', ')}`));
  console.log(`    ${T[lang].review}`);
}
function passed(lang: Lang): void {
  console.log(blue(`  ● ${bold('PASSED TO THE TEAM')}`));
  console.log(`    ${T[lang].none}`);
}

async function ask(q: string): Promise<void> {
  console.log(`\n${bold('Sales:')} ${q}`);
  const lang: Lang = /[\u4e00-\u9fff]/.test(q) ? 'zh' : 'en';
  if (useAi) return askAi(q);

  if (/^(ok|okay|thanks?|thank you|hi|hello|noted|好的|谢谢|收到)[\s!.,~]*(thanks?|thank you|谢谢)?[\s!.]*$/i.test(q)) {
    console.log(grey('  ○ ignored: not a question'));
    return;
  }
  const hit = searchKb(await loadKb(), q, 1)[0]?.entry;
  const why = [...hitsTierB(q), ...(hit?.needsHuman ? [`entry ${hit.id} needs a person`] : [])];
  if (why.length) return review(lang, why);
  if (!hit) return passed(lang);
  answered(lang, section(hit.body, 'Conclusion', lang), section(hit.body, 'Client script', lang), hit.title);
}

/** The same steps as src/handler.ts, without the Lark messages. */
async function askAi(q: string): Promise<void> {
  const { isBusinessQuestion, understand, answerFromKb } = await import('../src/ai.js');
  const { retrieve } = await import('../src/retrieval.js');
  const gate = await isBusinessQuestion([q], false);
  if (!gate.isQuestion) return console.log(grey('  ○ ignored: not a question'));
  const u = await understand(`ASKER: ${q}`, []);
  const lang: Lang = u.sales_language === 'zh' ? 'zh' : 'en';
  console.log(grey(`  understood as: ${u.interpreted_question || u.summary}`));
  const { entries } = await retrieve(await loadKb(), u.interpreted_question || u.summary, u.search_terms, q);
  const why = [...hitsTierB(`${q}\n${u.summary}`), ...(entries[0]?.needsHuman ? [`entry ${entries[0].id} needs a person`] : [])];
  if (why.length) return review(lang, [...new Set(why)]);
  if (u.needs_clarification && u.clarify_question) return console.log(blue(`  ● ${bold('ASKS BACK')}`) + `  ${u.clarify_question}`);
  if (!entries.length) return passed(lang);
  const a = await answerFromKb(u, entries);
  if (a.status === 'clarify') return console.log(blue(`  ● ${bold('ASKS BACK')}`) + `  ${a.clarify_question}`);
  if (a.status !== 'answer' || !a.sources.length) return passed(lang);
  const promise = soundsLikePromise(`${a.conclusion}\n${a.client_script}`);
  if (promise.length) return review(lang, ['the drafted answer sounded like a promise']);
  answered(lang, a.conclusion, a.client_script, a.sources.join(', '));
}

// Load quietly: the bot's own start-up line is noise here
const log = console.log;
console.log = () => {};
await loadKb();
console.log = log;

console.log(bold('Lark Sales Assistant demo') + grey(useAi ? '  (with Claude, fictional knowledge)' : '  (offline: no Lark, no API key, fictional knowledge)'));
for (const q of asked ? [asked] : SAMPLES) await ask(q);

if (!asked && process.stdin.isTTY) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(grey('\nType a question, or press Enter to quit.'));
  for (;;) {
    const q = (await rl.question('\n> ')).trim();
    if (!q) break;
    await ask(q);
  }
  rl.close();
}
