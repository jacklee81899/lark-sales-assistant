import { appendFile, mkdir } from 'node:fs/promises';
import { config } from './config.js';
import type { Tier } from './router.js';

/**
 * Every handled question is written here (one JSON line each).
 * Version 1 writes a local file; the Lark Base writer + Monday report come next.
 * The local file doubles as a backup of what the bot said.
 */
export interface QaRecord {
  time: string;
  chatId: string;
  messageId: string;
  askerId: string;
  tier: Tier;
  status: string; // answer | clarify | no_source | review_draft
  summary: string;
  reply: string; // what was posted to the group ('' if nothing)
  draft?: string; // Tier B internal draft
  sources: string[];
  triggers?: string[];
}

export async function logQa(rec: QaRecord): Promise<void> {
  await mkdir(new URL('./', config.logFile), { recursive: true });
  await appendFile(config.logFile, JSON.stringify(rec) + '\n', 'utf8');
}
