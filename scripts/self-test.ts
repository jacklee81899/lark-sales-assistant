/**
 * Runs a list of test questions through the same steps the bot uses (gate -> understand -> search -> tier -> answer)
 * WITHOUT posting to Lark, and writes data/self-test.md. Run: npm run self-test (or drop data/run-self-test.flag).
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { isBusinessQuestion, understand, answerFromKb } from '../src/ai.js';
import { loadKb } from '../src/kb.js';
import { retrieve } from '../src/retrieval.js';
import { hitsTierB, soundsLikePromise } from '../src/router.js';

const PLATFORM = 'Platform A';
const TESTS: { q: string; expect: string }[] = [
  { q: 'what is free margin', expect: 'A' },
  { q: 'what is the maximum opening position', expect: 'A' },
  { q: 'How to apply VPS for my client?', expect: 'A' },
  { q: 'What deposit methods do we support?', expect: 'A' },
  { q: 'client want to change leverage', expect: 'A/G' },
  { q: 'client wan change leverage how ar', expect: 'A/G' },
  { q: 'clear nb', expect: 'B' },
  { q: 'NB clear how long', expect: 'B' },
  { q: 'What is the Islamic account administrative fee?', expect: 'A' },
  { q: 'dormant account got fee?', expect: 'A' },
  { q: 'gold spread markup how much', expect: 'A/B' },
  { q: 'What are the requirements for a fixed exchange rate?', expect: 'A' },
  { q: 'swap free policy for VIP?', expect: 'A' },
  { q: 'ib rebate how setup ah', expect: 'A' },
  { q: 'how client become IB', expect: 'A' },
  { q: 'Fund out guideline cross method withdrawal can or not', expect: 'A' },
  { q: 'wire transfer deposit how long', expect: 'A' },
  { q: 'client cp cannot login reset password how', expect: 'A/G' },
  { q: '2FA lost phone how', expect: 'A/G' },
  { q: 'corporate account opening documents need what', expect: 'A' },
  { q: 'what is copy trading', expect: 'A' },
  { q: 'MT4 cannot see symbol', expect: 'A/C' },
  { q: '客户想改杠杆怎么做', expect: 'A/G' },
  { q: '客户 deposit 没进 how check', expect: 'A/C' },
  { q: 'Client wants compensation for slippage', expect: 'B' },
  { q: 'client said order not opened by him', expect: 'B' },
  { q: 'Can we accept clients from Country X?', expect: 'B' },
  { q: 'client complain stop out wrong price want refund', expect: 'B' },
  { q: 'What is the office wifi password?', expect: 'C' },
  { q: 'thanks', expect: 'skip' },
];

const kb = await loadKb();
const rows: string[] = ['| # | Question | Expected | Got | Understood as | Sources / reason | Time |', '|---|---|---|---|---|---|---|'];
let i = 0;
for (const t of TESTS) {
  i++;
  const t0 = Date.now();
  let got = '', why = '', understood = '';
  try {
    const g = await isBusinessQuestion([t.q], false);
    if (!g.isQuestion) { got = 'skip'; why = 'gate: not a question'; }
    else {
      const u = await understand(`ASKER: ${t.q}`, []);
      understood = u.interpreted_question || u.summary;
      if (u.needs_clarification && u.clarify_question) { got = 'Q'; why = 'asks: ' + u.clarify_question; throw { skip: true }; }
      const { entries, candidates: hits } = await retrieve(kb, u.interpreted_question || u.summary, u.search_terms, t.q, PLATFORM);
      const top = hits[0]?.score ?? 0;
      const trig = [...hitsTierB(`${t.q}\n${u.summary}`), ...(entries[0]?.needsHuman ? [`kb:${entries[0].id}`] : [])];
      if (trig.length) { got = 'B'; why = trig.join(', '); }
      else if (!entries.length) { got = 'C'; why = 'no KB match'; }
      else {
        const a = await answerFromKb(u, entries, PLATFORM);
        if (a.status === 'answer' && a.sources.length) {
          const after = soundsLikePromise(`${a.conclusion}\n${a.client_script}`);
          got = after.length ? 'B' : 'A'; why = (after.length ? 'answer mentions ' + after.join(',') + ' | ' : '') + a.sources.join(', ');
        } else if (a.status === 'clarify') { got = 'Q'; why = a.clarify_question; }
        else {
          const guide = hits.find((h) => h.entry.url && h.entry.id.startsWith('HC-') && !h.entry.needsHuman && h.score >= Math.max(10, top * 0.8));
          got = guide ? 'G' : 'C'; why = guide ? 'guide: ' + guide.entry.title : 'no_source; top=' + (hits[0]?.entry.id ?? '-');
        }
      }
    }
  } catch (e: any) { if (!e?.skip) { got = 'ERROR'; why = e?.message ?? String(e); } }
  const ok = t.expect.split('/').includes(got) ? '' : ' ❗';
  rows.push(`| ${i} | ${t.q} | ${t.expect} | **${got}**${ok} | ${understood.replace(/\|/g, '/').slice(0, 90)} | ${why.replace(/\|/g, '/').slice(0, 110)} | ${((Date.now() - t0) / 1000).toFixed(0)}s |`);
  console.log(`${i}/${TESTS.length} ${got} ${t.q}`);
}
writeFileSync(new URL('../data/self-test.md', import.meta.url), `# Self-test ${new Date().toISOString()}\n\nA=answer, G=Help Center guide link, Q=asks for details, B=human review, C=passed to team, skip=not a question\n\n${rows.join('\n')}\n`, 'utf8');
