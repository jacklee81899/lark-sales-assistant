import { config } from './config.js';
import { wsClient, lark } from './lark.js';
import { onMessageEvent } from './handler.js';
import { loadKb } from './kb.js';
import { syncAllHelpCenters } from './helpcenter.js';
import { flushPending } from './handoff.js';
import { flushLearning, scanResolvedThreads } from './learn.js';
import { execFile } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TSX = fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url));

/** Run one of the scripts/ helpers in the background and keep its output in data/<name>.log */
function runScript(name: string): Promise<void> {
  return new Promise((resolve) => {
    execFile(process.execPath, [TSX, `scripts/${name}.ts`], { cwd: ROOT, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
      writeFileSync(new URL(`../data/${name}.log`, import.meta.url), `${new Date().toISOString()}\n${stdout}\n${stderr}\n${err ? 'ERROR: ' + err.message : 'OK'}\n`, 'utf8');
      console.log(`[${name}] ${err ? 'failed, see data/' + name + '.log' : 'done'}`);
      resolve();
    });
  });
}

/** Wiki + group list, refreshed at start and daily */
async function syncWikiAndChats(): Promise<void> {
  await runScript('list-chats');
  await runScript('sync-wiki');
  await loadKb(true);
  // One-off jobs: drop a flag file in data/ to run them on the next start
  for (const job of ['export-history', 'backfill-learn', 'learn-status', 'try-q', 'self-test']) {
    const flag = new URL(`../data/run-${job}.flag`, import.meta.url);
    if (existsSync(flag)) {
      unlinkSync(flag);
      await runScript(job);
      await loadKb(true);
    }
  }
}

/** Pull the latest Help Center articles, then reload the knowledge base. */
async function syncHelpCenters(): Promise<void> {
  try {
    for (const r of await syncAllHelpCenters()) {
      console.log(`[helpcenter] ${r.platform}: ${r.mode}, ${r.written} articles, ${r.removed} removed${r.note ? ' — ' + r.note : ''}`);
    }
    await loadKb(true);
  } catch (err) {
    console.error('[helpcenter] sync failed', err);
  }
}

async function main() {
  await syncHelpCenters();
  // Re-sync every 24 hours so Help Center edits, new and deleted articles follow automatically
  setInterval(syncHelpCenters, 24 * 60 * 60 * 1000);
  syncWikiAndChats(); // runs in the background; the bot is answering meanwhile
  setInterval(() => flushPending().catch((e) => console.error('[handoff]', e)), 60 * 1000);
  setInterval(() => flushLearning().catch((e) => console.error('[learn]', e)), 60 * 1000);
  setInterval(() => scanResolvedThreads().catch((e) => console.error('[learn]', e)), 30 * 60 * 1000);
  setTimeout(() => scanResolvedThreads().catch((e) => console.error('[learn]', e)), 2 * 60 * 1000);
  setInterval(syncWikiAndChats, 24 * 60 * 60 * 1000);

  const dispatcher = new lark.EventDispatcher({}).register({
    'im.message.receive_v1': async (data: any) => {
      // Return quickly so Lark does not redeliver; real work happens after the debounce timer.
      try {
        onMessageEvent(data);
      } catch (err) {
        console.error('[main] event error', err);
      }
    },
  });

  wsClient.start({ eventDispatcher: dispatcher });
  console.log(
    `[main] Sales Assistant running. Test mode: ${config.testMode}. ` +
      `Watching ${config.allowedChatIds.size || 'all'} group(s); ignoring ${config.teamOpenIds.size} team member(s).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
