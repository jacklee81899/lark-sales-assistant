/**
 * Sync the Trading Support EN Lark Wiki into kb/wiki/ as Markdown files.
 * Reads every page (including sub-pages) through the Lark Open API, so it is complete and repeatable.
 *
 * Needs: the bot app added as a member (read) of the wiki space, and scopes wiki:wiki:readonly + docx:document:readonly.
 * Run:   npx tsx scripts/sync-wiki.ts            (weekly, e.g. every Friday before the weekend)
 *
 * Pages whose title matches HUMAN_TITLES are marked "需要人工: 是" (always Tier B).
 * Files you hand-wrote in kb/wiki/ are kept; synced files are prefixed "sync-".
 */
import 'dotenv/config';
import { mkdir, writeFile, readdir, unlink } from 'node:fs/promises';
import * as lark from '@larksuiteoapi/node-sdk';

const SPACE_ID = process.env.WIKI_SPACE_ID ?? '';
const OUT = new URL('../kb/wiki/', import.meta.url);

// Titles that describe money, risk or investigations: answers must go through a human.
const HUMAN_TITLES = /compensation|negative balance|risk|credit clearance|termination|auto open|escalation|adjust|refund|赔|风控|负余额/i;
// Internal onboarding / admin pages the bot should not use.
const SKIP_TITLES = /new joiner|roadmap|access checklist|how to use this space|untitled/i;

const client = new lark.Client({
  appId: process.env.LARK_APP_ID!,
  appSecret: process.env.LARK_APP_SECRET!,
  domain: process.env.LARK_DOMAIN === 'feishu' ? lark.Domain.Feishu : lark.Domain.Lark,
});

interface Node { title: string; nodeToken: string; objToken: string; objType: string; hasChild: boolean; path: string[] }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lark limits how fast we may call it: pause between calls and retry when told to slow down. */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      await sleep(250);
      return await fn();
    } catch (e: any) {
      const code = e?.response?.data?.code;
      if (code === 99991400 && attempt < 5) { await sleep(2000 * (attempt + 1)); continue; }
      throw e;
    }
  }
}

async function listChildren(parent: string | undefined, path: string[]): Promise<Node[]> {
  const out: Node[] = [];
  let pageToken: string | undefined;
  do {
    const res = await withRetry(() => client.wiki.spaceNode.list({
      path: { space_id: SPACE_ID },
      params: { page_size: 50, page_token: pageToken, parent_node_token: parent },
    }));
    for (const n of res.data?.items ?? []) {
      const node: Node = {
        title: n.title ?? 'Untitled',
        nodeToken: n.node_token ?? '',
        objToken: n.obj_token ?? '',
        objType: n.obj_type ?? '',
        hasChild: !!n.has_child,
        path,
      };
      out.push(node);
      if (node.hasChild) out.push(...(await listChildren(node.nodeToken, [...path, node.title])));
    }
    pageToken = res.data?.has_more ? res.data.page_token : undefined;
  } while (pageToken);
  return out;
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'page';
}

function keywordsFrom(title: string, text: string): string[] {
  const words = new Set<string>();
  for (const w of title.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 3) words.add(w);
  // Headings often name the cases the page covers
  for (const line of text.split('\n')) {
    if (line.length < 60 && /^[A-Z0-9#].*[a-z]/.test(line)) {
      for (const w of line.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 5) words.add(w);
    }
  }
  return [...words].slice(0, 20);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  // Remove previously synced files so deleted wiki pages disappear from the KB
  const writtenFiles = new Set<string>();

  const nodes = await listChildren(undefined, []);
  let written = 0;
  for (const n of nodes) {
    if (n.objType !== 'docx' || SKIP_TITLES.test(n.title)) continue;
    let res: any;
    try {
      res = await withRetry(() => client.docx.document.rawContent({ path: { document_id: n.objToken } }));
    } catch (e: any) {
      console.log(`SKIPPED (${e?.response?.data?.msg ?? e?.message}): ${[...n.path, n.title].join(' > ')}`);
      continue;
    }
    const text = (res.data?.content ?? '').trim();
    if (text.length < 80) continue; // index pages with only a sub-page list

    const needsHuman = HUMAN_TITLES.test([...n.path, n.title].join(' '));
    const today = new Date().toISOString().slice(0, 10);
    const md = `---
id: WIKI-${slug([...n.path, n.title].join(" "))}
分类: ${n.path.join(' > ') || 'Wiki'}
需要人工: ${needsHuman ? '是' : '否'}
关键词: [${keywordsFrom(n.title, text).join(', ')}]
标题: ${n.title.replace(/\n/g, ' ')}
链接: https://${process.env.LARK_WIKI_HOST ?? 'your-tenant.larksuite.com'}/wiki/${n.nodeToken}
来源: Lark Wiki · ${[...n.path, n.title].join(' > ')}
最后核对: ${today}
---

# ${n.title}

${text}
`;
    const fname = `sync-${slug([...n.path, n.title].join(" "))}.md`;
    await writeFile(new URL(fname, OUT), md, "utf8");
    writtenFiles.add(fname);
    written++;
    console.log(`${needsHuman ? '[B]' : '   '} ${[...n.path, n.title].join(' > ')}`);
  }
  // Remove pages that disappeared from the wiki only AFTER the new ones are written, so the bot never sees a half-empty KB
  if (written > 0) for (const f of await readdir(OUT)) if (f.startsWith('sync-') && !writtenFiles.has(f)) await unlink(new URL(f, OUT));
  console.log(`\nSynced ${written} page(s) into kb/wiki/. Review the keywords of new pages, then restart the bot.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
