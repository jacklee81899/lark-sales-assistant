import 'dotenv/config';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name} (see .env.example)`);
  return v;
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
  larkDomain: (process.env.LARK_DOMAIN ?? 'lark') as 'lark' | 'feishu',

  gateModel: process.env.GATE_MODEL ?? 'claude-haiku-5-5',
  answerModel: process.env.ANSWER_MODEL ?? 'claude-sonnet-5-5',

  teamOpenIds: list('TEAM_OPEN_IDS'),
  // Agents the bot @mentions when it can't answer
  handoverOpenIds: list('HANDOVER_OPEN_IDS'),
  buzz: process.env.HANDOVER_BUZZ !== 'false',
  agentOpenIds: new Set(list('KB_AGENT_OPEN_IDS')),
  learnChatIds: new Set([...list('ALLOWED_CHAT_IDS'), ...list('HISTORY_CHAT_IDS')]),
  allowedChatIds: list('ALLOWED_CHAT_IDS'),

  timezone: process.env.TIMEZONE ?? 'Asia/Kuala_Lumpur',
  // Wait after a message that looks complete (ends with ? / long enough) vs. one that looks unfinished ("hi", a screenshot alone)
  debounceMs: Number(process.env.DEBOUNCE_SECONDS ?? 10) * 1000,
  debounceLongMs: Number(process.env.DEBOUNCE_LONG_SECONDS ?? 30) * 1000,
  historyCount: Number(process.env.HISTORY_COUNT ?? 15),
  testMode: process.env.TEST_MODE === 'true',

  kbDir: new URL('../kb/', import.meta.url),
  logFile: new URL('../data/qa-log.jsonl', import.meta.url),
};
