import test from 'node:test';
import assert from 'node:assert/strict';
Object.assign(process.env, { LARK_APP_ID: 'test', LARK_APP_SECRET: 'test', ANSWER_MODEL: '', GATE_MODEL: ' ', TIMEZONE: '', LARK_DOMAIN: '', DEBOUNCE_SECONDS: '', HISTORY_COUNT: 'abc', DEBOUNCE_LONG_SECONDS: '0' });
const { config } = await import('../src/config.js');

test('settings left blank in .env use the defaults', () => {
  assert.match(config.answerModel, /^claude-/);
  assert.match(config.gateModel, /^claude-/);
  assert.equal(config.timezone, 'Asia/Kuala_Lumpur');
  assert.equal(config.larkDomain, 'lark');
  assert.equal(config.debounceMs, 10_000);
  assert.equal(config.historyCount, 15);
  assert.equal(config.debounceLongMs, 0);
});
