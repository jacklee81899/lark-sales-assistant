import test from 'node:test';
import assert from 'node:assert/strict';
process.env.LARK_APP_ID ||= 'test';
process.env.LARK_APP_SECRET ||= 'test';
process.env.KB_DIR = 'demo/kb';
const { loadKb, parseEntry, searchKb } = await import('../src/kb.js');

test('finds the right entry in English and Chinese', async () => {
  const kb = await loadKb();
  assert.equal(searchKb(kb, 'client forgot mt5 password, how to reset ah')[0]?.entry.id, 'DEMO-01');
  assert.equal(searchKb(kb, '客户想改杠杆怎么做')[0]?.entry.id, 'DEMO-02');
});

test('returns nothing when nothing fits', async () => {
  assert.deepEqual(searchKb(await loadKb(), 'does the mobile app have dark mode?'), []);
});

test("one platform's entries never show up in another platform's group", async () => {
  const kb = (await loadKb()).map((e) => ({ ...e, platform: 'Platform A' }));
  assert.ok(searchKb(kb, 'reset mt5 password', 4, 'Platform A').length);
  assert.deepEqual(searchKb(kb, 'reset mt5 password', 4, 'Platform B'), []);
});

test('reads files saved with Windows line endings', () => {
  assert.equal(parseEntry('---\r\nid: X-1\r\ntitle: Hello\r\n---\r\nBody', 'x.md')?.title, 'Hello');
});
