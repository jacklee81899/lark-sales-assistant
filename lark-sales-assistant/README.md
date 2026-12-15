# Lark Sales Assistant

An AI assistant for a trading-support team that answers internal Sales questions in Lark group chats, **bot first, human second**, and hands anything risky or account-specific to a human agent.

Built with TypeScript, the Lark Open Platform (long connection, no public URL needed) and the Claude API. Architecture inspired by `ofoxai/lark-claude-bot`.

## What it does

- **Answers Sales questions** in Lark groups (threads), 7 days a week: a conclusion for Sales plus a ready-to-forward client message (English / Chinese) and Help Center links.
- **Understands messy questions**: shorthand (NB, IB, CP, SL/TP…), mixed languages, screenshots. Asks a short clarifying question when the meaning is unclear.
- **Filters before answering** ("rather not answer than answer wrong"):
  - Tier A: answered from the knowledge base only
  - Tier B: money / compensation / risk / disputes → internal draft + human review, never a promise
  - Tier C: nothing reliable found, or needs a specific client's account → handed to the team
  - A post-answer check blocks anything that sounds like a commitment
- **Collects case details before hand-off**: account / client ID (required), screenshot and order number (optional).
- **Hybrid retrieval**: keyword search (IDF, stemming) for candidates, then an LLM re-rank by meaning.
- **Knowledge sources**: Lark Wiki (daily sync), Zendesk Help Center export, and…
- **Learns from the team automatically**: when agents answer in a thread (directly or via a ticket bot), the thread is turned into a reusable knowledge entry once it goes quiet or is marked resolved; case-specific answers become drafts; `#wrong` removes an entry.
- **Ticket bot integration (optional)**: hands off to an existing helpdesk bot that opens a ticket and assigns an online agent (`src/bridge.ts`).
- **Off-hours handling**, usage/token logging, and a 30-question self-test harness.

## Flow

```
Sales posts ─▶ gate (is it a question?) ─▶ understand (summary, language, shorthand, screenshots)
           ─▶ retrieve (keyword candidates ─▶ LLM re-rank) ─▶ tier rules
           ├─ A: answer card (+ client message, links)
           ├─ Q: clarifying question
           ├─ B: draft for review ─┐
           └─ C: needs the team ───┴─▶ ask for account details ─▶ hand-off (mention or ticket bot)
Agent replies in thread ─▶ auto-learn ─▶ knowledge base
```

## Project layout

| Path | Purpose |
|---|---|
| `src/main.ts` | Starts the Lark long connection and background jobs |
| `src/handler.ts` | Message flow: debounce, gate, understand, tiers, hand-off |
| `src/ai.ts` | All Claude calls (gate, understand, answer, re-rank, learn) |
| `src/retrieval.ts`, `src/kb.ts` | Knowledge base loading and search |
| `src/router.ts` | Hard rules for money / risk / dispute and promise detection |
| `src/learn.ts` | Auto-learning from agents' thread replies |
| `src/handoff.ts`, `src/bridge.ts` | Hand-off to humans / ticket bot |
| `src/helpcenter.ts` | Zendesk Help Center import |
| `scripts/` | Wiki sync, history export, backfill, self-test |
| `kb/example/` | Example knowledge entry format |

## Setup

```bash
npm install
cp .env.example .env              # Lark app ID/secret, Claude API key, chat IDs, agent IDs
cp helpcenters.example.json helpcenters.json
npm run dev
```

Lark app scopes: `im:message`, `im:message.group_msg`, `im:resource`, `im:chat:readonly`, `wiki:wiki:readonly`, `docx:document:readonly` (optional `im:message.urgent` for Buzz).

## Notes

- Company data (knowledge base, logs, IDs, keys) is not included in this repository.
- Answers that rely on unreviewed or learned entries are flagged for Sales to double-check.
