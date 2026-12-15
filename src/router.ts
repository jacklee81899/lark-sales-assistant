/**
 * Hard safety rules. If any of these words appear, the case is Tier B (draft only, human review Monday).
 * This check runs in code BEFORE and AFTER the AI, so the AI can never downgrade a money/risk case.
 * Add or remove words here as the team learns. Matching is case-insensitive.
 */
const TIER_B_KEYWORDS = [
  // compensation / money back
  'compensat', 'refund', 'reimburse', 'make good', 'credit back', 'adjust balance', 'balance adjustment',
  '赔偿', '赔付', '补偿', '退款', '退还', '调账', '补回',
  // disputes / complaints
  'dispute', 'complain', 'complaint', 'unfair', 'scam', 'regulator', 'lawyer', 'legal', 'chargeback',
  '投诉', '争议', '不公平', '骗', '监管', '律师', '起诉',
  // risk control
  'risk control', 'risk team', 'frozen', 'freeze', 'suspend', 'blocked account', 'kyc reject', 'abuse', 'arbitrage', 'hedging abuse',
  '风控', '冻结', '封号', '暂停', '违规', '套利',
  // unauthorised trading / account security
  'not opened by', "didn't open", 'did not open', 'not open by', 'unauthori', 'hacked', 'someone login', '不是我开', '没开过', '被盗', '盗号',
  // compliance / country eligibility
  'jurisdiction', 'accept client', 'clients from', 'client from iran', 'sanction', 'restricted countr', 'allowed countr', 'which countries',
  '哪些国家', '国家可以开户', '制裁',
  // trade execution disputes
  'slippage', 'requote', 'stop out dispute', 'wrong price', 'off quote', 'price spike', 'negative balance',
  '滑点', '重新报价', '爆仓', '强平', '价格异常', '负余额', '插针',
];

export type Tier = 'A' | 'B' | 'C';

export function hitsTierB(text: string): string[] {
  const t = text.toLowerCase();
  return TIER_B_KEYWORDS.filter((k) => t.includes(k.toLowerCase()));
}

/**
 * Check on the bot's OWN answer before it is sent: only block answers that sound like a promise or an outcome,
 * not answers that merely explain a policy that happens to mention "refund" or "risk".
 */
const PROMISE_PATTERNS = [
  /we (will|can|shall) (compensate|refund|reimburse|credit|adjust)/i,
  /(will|shall) be (compensated|reimbursed)/i,
  /(?<!not |n't |in)eligible for (a )?(compensation|refund)/i,
  /我们(会|将|可以)(赔偿|赔付|补偿|退款|退还|调整)/,
  /(会|将)(获得|得到)(赔偿|补偿|退款)/,
];
export function soundsLikePromise(text: string): string[] {
  return PROMISE_PATTERNS.filter((r) => r.test(text)).map((r) => r.source.slice(0, 30));
}
