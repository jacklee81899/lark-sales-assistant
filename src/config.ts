import 'dotenv/config';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name} (see .env.example)`);
  return v;
}

/** A setting left blank in .env counts as "not set", so the default applies. */
function optional(name: string, fallback: string): string {
  return process.env[name]?.trim() || fallback;
}

/** Same for numbers; anything that is not a number falls back to the default. 0 is allowed. */
function num(name: string, fallback: number): number {
  const n = Number(optional(name, String(fallback)));
  return Number.isFinite(n) ? n : fallback;
}

function list(name: string): Set<string> {
  return new Set(
    (process.env[name] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export const config = {
  larkAppId: required('LARK_APP_ID'),
  larkAppSecret: required('LARK_APP_SECRET'),
  larkDomain: optional('LARK_DOMAIN', 'lark') as 'lark' | 'feishu',

  gateModel: optional('GATE_MODEL', 'claude-haiku-5-5'),
  answerModel: optional('ANSWER_MODEL', 'claude-sonnet-5-5'),

  teamOpenIds: list('TEAM_OPEN_IDS'),
  // Agents the bot @mentions when it can't answer
  handoverOpenIds: list('HANDOVER_OPEN_IDS'),
  buzz: process.env.HANDOVER_BUZZ !== 'false',
  agentOpenIds: new Set(list('KB_AGENT_OPEN_IDS')),
  learnChatIds: new Set([...list('ALLOWED_CHAT_IDS'), ...list('HISTORY_CHAT_IDS')]),
  allowedChatIds: list('ALLOWED_CHAT_IDS'),

  timezone: optional('TIMEZONE', 'Asia/Kuala_Lumpur'),
  // Wait after a message that looks complete (ends with ? / long enough) vs. one that looks unfinished ("hi", a screenshot alone)
  debounceMs: num('DEBOUNCE_SECONDS', 10) * 1000,
  debounceLongMs: num('DEBOUNCE_LONG_SECONDS', 30) * 1000,
  historyCount: num('HISTORY_COUNT', 15),
  testMode: process.env.TEST_MODE === 'true',

  // KB_DIR = another knowledge folder (relative to the project). The demo uses demo/kb.
  kbDir: new URL(`../${optional('KB_DIR', 'kb').replace(/\/+$/, '')}/`, import.meta.url),
  logFile: new URL('../data/qa-log.jsonl', import.meta.url),
};
