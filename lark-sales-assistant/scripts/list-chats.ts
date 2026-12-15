/**
 * Helper for filling in .env:
 *   - lists every group the bot is in, with its chat_id  -> ALLOWED_CHAT_IDS / HISTORY_CHAT_IDS
 *   - lists the members of each group with their open_id -> TEAM_OPEN_IDS (pick your team members)
 *
 * Run: npm run list-chats
 */
import 'dotenv/config';
import * as lark from '@larksuiteoapi/node-sdk';
import { writeFileSync, mkdirSync } from 'node:fs';
const lines: string[] = [];
const out = (t: string) => { console.log(t); lines.push(t); };

const client = new lark.Client({
  appId: process.env.LARK_APP_ID!,
  appSecret: process.env.LARK_APP_SECRET!,
  domain: process.env.LARK_DOMAIN === 'feishu' ? lark.Domain.Feishu : lark.Domain.Lark,
});

async function main() {
  const chats = await client.im.chat.list({ params: { page_size: 100 } });
  const items = chats.data?.items ?? [];
  if (!items.length) {
    console.log('The bot is not in any group yet. Add it to a group first (group settings > Bots > Add bot).');
    return;
  }
  for (const c of items) {
    out(`\n=== ${c.name}\n    chat_id: ${c.chat_id}`);
    let pageToken: string | undefined;
    do {
      const res = await client.im.chatMembers.get({
        path: { chat_id: c.chat_id! },
        params: { member_id_type: 'open_id', page_size: 100, page_token: pageToken },
      });
      for (const m of res.data?.items ?? []) out(`    ${m.name ?? '(no name)'}  ->  ${m.member_id}`);
      pageToken = res.data?.has_more ? res.data.page_token : undefined;
    } while (pageToken);
  }
  mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../data/chats.txt', import.meta.url), lines.join('\n'), 'utf8');
  console.log('\nCopy the chat_id values into ALLOWED_CHAT_IDS, and your team members\' open_id values into TEAM_OPEN_IDS (comma-separated).');
}

main().catch((e) => { console.error(e?.response?.data ?? e); process.exit(1); });
