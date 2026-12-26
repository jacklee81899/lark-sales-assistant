# Lark Sales Assistant

[![tests](https://github.com/jacklee81899/lark-sales-assistant/actions/workflows/tests.yml/badge.svg)](https://github.com/jacklee81899/lark-sales-assistant/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![Node 20+](https://img.shields.io/badge/node-20%2B-blue.svg)

**An AI support bot for Lark / Feishu groups that would rather not answer than answer wrong.**

It answers routine questions from your own knowledge base with Claude. Anything about refunds,
compensation, disputes or risk goes to a person, and that rule is plain code, so the AI cannot
talk its way around it.

[中文说明](README.zh-CN.md)

![Terminal demo: a password question is answered, a compensation request goes to human review, an unknown question is passed to the team](docs/demo.gif)

## Try it in one minute

No Lark app and no API key needed. The demo uses fictional knowledge.

```bash
git clone https://github.com/jacklee81899/lark-sales-assistant.git
cd lark-sales-assistant
npm install
npm run demo
```

The offline demo runs the real safety rules and keyword search, without AI. To see Claude read messy
questions and write the replies, put `ANTHROPIC_API_KEY` in `.env` and run `npm run demo -- --ai`.

## What happens to each question

| The question | What the bot does |
|---|---|
| Has a clear answer in the knowledge base | Replies in the thread with the answer and a message ready to forward to the client |
| Mentions money, compensation, a dispute or risk control | Drafts notes for the log, promises nothing, and hands over to a person |
| Is about one client's account | Asks for the account number, then hands over |
| Is unclear | Asks one short question back |
| Has no reliable answer | Says so and hands over |
| Is a greeting or "thanks" | Stays quiet |

```mermaid
flowchart LR
    Q["Question in a Lark group"] --> G{"Real question?"}
    G -- no --> X["Stay quiet"]
    G -- yes --> U["Work out what they mean<br/>(typos, shorthand, screenshots)"]
    U --> S["Search the knowledge base"]
    S --> R{"Money, dispute<br/>or risk words?"}
    R -- yes --> H["Hand over to a person"]
    R -- no --> K{"Reliable answer?"}
    K -- no --> H
    K -- yes --> P{"Sounds like<br/>a promise?"}
    P -- yes --> H
    P -- no --> A["Answer in the thread"]
    H --> L["Person replies"] --> M["Bot saves it as knowledge"]
```

## Why it is careful

- **The safety check runs before and after the AI.** A keyword list in
  [`src/router.ts`](src/router.ts) decides first. A second check blocks any drafted answer that
  sounds like a commitment.
- **Answers come only from your entries.** The prompt forbids outside knowledge, and no matching
  entry means no answer.
- **Brands stay apart.** Give each group its own platform, and one platform's articles never appear
  in another's group.
- **Learned answers are marked.** When the bot picks something up from an agent's reply, it tells
  Sales the answer has not been reviewed. `#wrong` in the thread removes it.

No filter is perfect. Edit the keyword list for your own business and test in a private group first.

## Set it up in Lark

You need Node.js 20+, a Lark or Feishu custom app, and a Claude API key. There is no server or public
URL to set up: the bot dials out to Lark, so any computer that stays on can run it.

1. In the [Lark developer console](https://open.larksuite.com/app) (Feishu:
   [open.feishu.cn](https://open.feishu.cn/app)), create a custom app and turn on **Bot**.
2. Add these scopes: `im:message`, `im:message.group_msg`, `im:resource`, `im:chat:readonly`.
   For wiki sync add `wiki:wiki:readonly` and `docx:document:readonly`.
3. Under **Events & Callbacks**, choose **persistent connection** and subscribe to
   `im.message.receive_v1`.
4. Publish a version and have your Lark admin approve it.
5. Copy the settings and fill in the three required ones:
   ```bash
   cp .env.example .env
   ```
6. Add the bot to a test group, run `npm run list-chats`, and put that group's ID in
   `ALLOWED_CHAT_IDS`.
7. Add your agents to `HANDOVER_OPEN_IDS`. Without it, nobody is notified on a hand-over.
8. Start it with `npm start`.

On Windows you can double-click the numbered `.bat` files instead.

## Give it knowledge

Put Markdown files anywhere under `kb/`:

```markdown
---
id: KB-0001
title: What is free margin?
category: Trading basics
needs_human: no
keywords: [free margin, equity, 可用保证金]
source: Trading handbook
last_checked: 2026-01-01
---

Free margin = equity - used margin.
```

Set `needs_human: yes` to send a topic to a person every time. The bot can also read:

- **A Lark Wiki space**, synced daily (`WIKI_SPACE_ID`)
- **A Zendesk Help Center**, by API token or manual export (`helpcenters.example.json`)
- **Your agents' replies** in threads, learned automatically (`KB_AGENT_OPEN_IDS`)

## Adapt it

It was written for a trading-support team, so the prompts and keyword list use that vocabulary.
For another field, change two files: the prompts in [`src/ai.ts`](src/ai.ts) and the keywords in
[`src/router.ts`](src/router.ts).

| Path | What it does |
|---|---|
| `src/handler.ts` | The message flow from question to reply |
| `src/router.ts` | Safety rules |
| `src/ai.ts` | Every Claude prompt |
| `src/kb.ts`, `src/retrieval.ts` | Knowledge base and search |
| `src/learn.ts` | Learning from agents' replies |
| `src/handoff.ts`, `src/bridge.ts` | Hand-over to people or a ticket bot |

Run `npm test` and `npm run typecheck` after a change.

## Privacy

Questions, screenshots and matching knowledge entries are sent to the Claude API. Logs stay on your
computer in `data/`, which Git ignores, as it does `.env` and your `kb/` files.

## Works with

[lark-helpdesk-bot](https://github.com/jacklee81899/lark-helpdesk-bot) turns the hand-overs into
tickets with assignment and SLA timers.

## Contributing

Issues and pull requests are welcome, especially keyword lists for other industries. If this helps
your team, a ⭐ helps others find it.

Architecture inspired by `ofoxai/lark-claude-bot`. MIT licensed.
