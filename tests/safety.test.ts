import test from 'node:test';
import assert from 'node:assert/strict';
import { hitsTierB, soundsLikePromise } from '../src/router.js';

test('money, dispute and risk questions always go to a person', () => {
  for (const q of ['Client wants compensation', 'can we REFUND him?', 'account frozen by risk team', 'he did not open this order',
    '客户要求赔偿', '滑点太大', '账户被冻结', '被爆仓了']) assert.ok(hitsTierB(q).length, q);
});

test('routine questions are not held back', () => {
  for (const q of ['how to reset password', 'what is free margin', '怎么改杠杆']) assert.deepEqual(hitsTierB(q), [], q);
});

test('an answer that sounds like a promise is blocked', () => {
  for (const a of ['We will compensate you', 'You are eligible for a refund', 'It will be reimbursed', '我们会赔偿您的损失']) assert.ok(soundsLikePromise(a).length, a);
});

test('explaining a policy is not a promise', () => {
  for (const a of ['You are not eligible for a refund', 'Refund requests are reviewed by the team']) assert.deepEqual(soundsLikePromise(a), [], a);
});
