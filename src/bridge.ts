/**
 * Bridge to the Trading Support EN helpdesk bot (lark-helpdesk-bot, Python) running on the same computer.
 * Lark does not let one bot see another bot's messages, so the two talk through a shared file:
 *   BRIDGE_DIR/events.jsonl  - one JSON line per event, written here, read by the helpdesk bot
 * Events:
 *   engaged  - Sales Assistant is handling this post (answered / asked a question). Helpdesk: don't open a ticket.
 *   ignored  - not a question for us. Helpdesk: do what it did before (its own filters, then a ticket).
 *   handoff  - Sales Assistant could not solve it. Helpdesk: open the ticket now and assign an online agent.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = process.env.BRIDGE_DIR || '';
export const bridgeOn = (): boolean => !!DIR && process.env.HANDOFF_VIA_HELPDESK === 'true';

export function bridgeEvent(e: { type: 'engaged' | 'ignored' | 'handoff'; root: string; chatId: string; askerId: string; messageIds?: string[]; reason?: string; summary?: string }): void {
  if (!bridgeOn()) return;
  try {
    mkdirSync(DIR, { recursive: true });
    appendFileSync(join(DIR, 'events.jsonl'), JSON.stringify({ ...e, time: Date.now() }) + '\n', 'utf8');
  } catch (err: any) {
    console.error('[bridge] could not write', err?.message ?? err);
  }
}
