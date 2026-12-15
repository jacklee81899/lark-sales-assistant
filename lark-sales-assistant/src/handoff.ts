/**
 * Human handover: when the bot can't answer, it @mentions the Trading Support agents inside the same thread,
 * so they get a Lark notification and reply to Sales right there.
 *  - On shift (Mon-Fri 10:00-24:00, team time zone): mention immediately.
 *  - Off shift: keep it in data/pending-handoffs.json and mention everyone at 10:00 on the next working day.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { config } from './config.js';
import { larkClient } from './lark.js';
import { bridgeOn, bridgeEvent } from './bridge.js';

const PENDING = new URL('../data/pending-handoffs.json', import.meta.url);

interface Pending { rootMessageId: string; reason: string; summary: string; time: string }

export function isOnShift(now: Date, tz: string): boolean {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const h = Number(parts.find((p) => p.type === 'hour')?.value);
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(wd) && h >= 10;
}

function mentions(): string {
  return [...config.handoverOpenIds].map((id) => `<at user_id="${id}"></at>`).join(' ');
}

async function postMention(p: Pending, overnight: boolean): Promise<void> {
  const head = overnight ? '[From outside working hours] ' : '';
  const text = `${mentions()} ${head}Please help with this one (${p.reason}).\n${p.summary}`;
  const res: any = await larkClient.im.message.reply({
    path: { message_id: p.rootMessageId },
    data: { msg_type: 'text', content: JSON.stringify({ text }), reply_in_thread: true },
  });
  // Buzz the agents (Lark in-app urgent alert). Needs the im:message.urgent scope; without it we just log and carry on.
  const mid = res?.data?.message_id;
  if (mid && config.buzz) {
    try {
      await larkClient.im.message.urgentApp({
        path: { message_id: mid },
        params: { user_id_type: 'open_id' },
        data: { user_id_list: [...config.handoverOpenIds] },
      });
    } catch (e: any) {
      console.error('[handoff] buzz failed (is im:message.urgent approved?)', e?.response?.data ?? e?.message);
    }
  }
}

function readPending(): Pending[] {
  try { return existsSync(PENDING) ? JSON.parse(readFileSync(PENDING, 'utf8')) : []; } catch { return []; }
}
function writePending(list: Pending[]): void {
  mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
  writeFileSync(PENDING, JSON.stringify(list, null, 2), 'utf8');
}

/** Returns true if the team was notified now, false if it was queued for the next shift. */
export async function handOff(rootMessageId: string, reason: string, summary: string, chatId = '', askerId = ''): Promise<boolean> {
  // Production: Trading Support EN opens the ticket and assigns an online agent (it queues if nobody is online)
  if (bridgeOn()) {
    bridgeEvent({ type: 'handoff', root: rootMessageId, chatId, askerId, reason, summary: summary.slice(0, 700) });
    return true;
  }
  if (!config.handoverOpenIds.size) return false;
  const p: Pending = { rootMessageId, reason, summary: summary.slice(0, 700), time: new Date().toISOString() };
  if (config.testMode || isOnShift(new Date(), config.timezone)) {
    await postMention(p, false);
    return true;
  }
  writePending([...readPending(), p]);
  return false;
}

/** Called every minute: at the start of a shift, notify the team about everything that came in overnight. */
export async function flushPending(): Promise<void> {
  if (!isOnShift(new Date(), config.timezone)) return;
  const list = readPending();
  if (!list.length) return;
  writePending([]);
  for (const p of list) {
    try { await postMention(p, true); } catch (e) { console.error('[handoff] could not notify', e); }
  }
}
