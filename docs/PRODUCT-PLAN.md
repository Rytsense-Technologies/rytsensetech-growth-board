# SEO Board → "AI SEO Department" product plan

Date: 2026-12-08 · Branch: `seo-board-product` → `ArunKanagarajak/seo_board` (product) and `Rytsense-Technologies/rytsensetech-growth-board` (Rytsense's own live board)

## 1. Where we are today (honest inventory)

| Layer | Status | Notes |
|---|---|---|
| Multi-tenant API (Express on Render) | **Built** | orgs → sites → members/roles, team login, support access, audit log |
| Data + auth + vault (Supabase) | **Built** | 7 migrations, RLS, Vault for Google refresh tokens + org API keys |
| UI (Cloudflare Pages) | **Built** | Growth Board, SEO Work, Ops, Report, PSI, Tasks, Ask, Agents, Admin |
| Connectors | **Built** | GSC, GA4, Clarity, PageSpeed, Anthropic, GitHub token, CMS webhook |
| Department agents | **Built (audit side)** | 19 roles + orchestrator, 7 waves, autonomy ladder off→suggest→task→pr→ship |
| Proof loop | **Built** | Addressed → live verify → Verified (or auto-unticks) |
| AI-search visibility (AEO/GEO) | **Missing** | No idea if ChatGPT / Perplexity / Gemini mention the brand |
| Content production (write → publish) | **Missing** | Only "content refresh" issues; nothing gets written |
| Any-model LLM layer | **Missing** | Hard-wired to Anthropic; no free/open-source model path |
| llms.txt / AI-crawler readiness | **Missing** | |
| Lead attribution | **Missing** | GA4 is read for traffic only, no conversion tie-back |
| Billing / self-serve signup | **Missing** | Out of scope until pilots prove value |

**In one line:** today SEO Board is a strong *audit + ops + proof* product. Gushwork sells *growth output* (pages, AI-search mentions, leads). The gap is the **production half of the SEO department**.

## 2. What Gushwork actually sells (read 2026-12-08, marketing copy)

- **AEO "Feeds"**: finds buyer questions → writes a page per question → schema + llms.txt → tracks mentions in ChatGPT / Gemini / Perplexity / Google AI.
- **Meta ads** with lead verification, **Autopilot** budget split (ads vs AEO).
- **Outreach** on buying signals; **sales back-office**: lead qualification, quotes, follow-ups, invoices, collections.
- Human approval on ads/direction; "live in 30 days"; from **$900/mo**, B2B service/industrial verticals.
- No GSC/GA4/CMS integrations named publicly; no verification/proof story.

## 3. Positioning: "Gushwork's growth engine + an auditable SEO department, open source"

What we keep that Gushwork doesn't have: **live proof before "Verified"**, real GSC/GA4 data, an autonomy ladder buyers can trust, self-host / bring-your-own-model, open source.

What we add to match them: the **AEO engine** (questions → pages → publish → AI-mention tracking) and **any-model** brains.

What we deliberately skip for now: ads buying, invoicing/collections (not an SEO department's job; huge compliance surface).

## 4. Open-source pieces you listed, and what to do with them

| Name | What it is (as best known) | Use in SEO Board |
|---|---|---|
| **OpenClaw** | Open-source personal agent runtime: connects LLMs to chat channels (Slack/WhatsApp/Telegram), skills, cron | **Channel/front door**: let a client's team talk to the SEO department in Slack/WhatsApp. Integrate by calling our REST API as an OpenClaw skill. Don't embed it in the API. |
| **Hermes Agent** (Nous Research) | Open-source self-improving agent with persistent memory + skills | **Pattern to copy** for `agent_memories` → skills that learn from Verified fixes. Hermes *models* (Nous) also run on Ollama/OpenRouter = free brains via the new LLM gateway. |
| **Mausbot, Instinct, AnyModelBot** | Could not verify what these are from the names alone | Send links and I'll evaluate. "AnyModelBot"'s idea (any model) is now covered by `server/src/llm/gateway.js`. |

Other OSS that fits directly: **Ollama** (free local models), **OpenRouter** (one key, hundreds of models incl. free tier), **LiteLLM** (if you outgrow our gateway), **Playwright** (already in), **Crawl4AI** (deeper crawling), **Langfuse** (agent tracing/cost), **Postiz** (OSS social scheduling for distribution), **n8n** (customer-side automations via webhooks).

## 5. Target agent org chart (the "SEO department")

| Team | Agents | Status |
|---|---|---|
| Sense | recon, crawler, rank-watch, psi, **ai-visibility** | ai-visibility **new** |
| Strategy | analyst, content, links, local-geo, **question-miner** | question-miner **new** |
| Technical | technical, onpage, schema, **llms-txt** | llms-txt **new** |
| Production | brief-writer, **content-writer** | content-writer **new** |
| Ship | director, fixer-pr, fixer-cms, **publisher** | publisher **new** (WordPress REST / webhook, draft-first, approval-gated) |
| Prove | qc-verify, verify, computer | existing |
| Report / growth | reporter, outreach | existing |

Total after this change: **24 agents + orchestrator, 9 waves** (`aeo-weekly`, `content-engine` added).

## 6. Roadmap

### Phase 1 — Growth engine (this commit)
- [x] Any-model LLM gateway: Anthropic, OpenAI, OpenRouter, Groq, Gemini, Perplexity, **Ollama (free/local)**, ordered fallback, per-org keys from vault.
- [x] `question-miner`: buyer questions from GSC queries + domain seeds → `aeo_prompts`.
- [x] `ai-visibility`: asks each configured engine every prompt, records brand mention / domain citation / competitor domains → `aeo_checks` + issues when invisible.
- [x] `content-writer`: one page draft per uncovered question (markdown, FAQ, JSON-LD) → `content_drafts` (template fallback with no model).
- [x] `llms-txt`: builds llms.txt from sitemap/homepage; opens an issue if the site has none.
- [x] `publisher`: pushes approved drafts to WordPress as **draft posts** or to a CMS webhook; needs autonomy `ship` + approval.
- [x] Waves `aeo-weekly`, `content-engine`; API: `/api/sites/current/aeo`, `/api/sites/current/content-drafts`, approve/reject draft.
- [x] UI: **AI Visibility** page (`aeo.html`) + new waves/keys in Agents.

### Phase 2 — Prove growth (next)
- AI-mention share-of-voice trend chart, competitor leaderboard per prompt.
- GA4 conversion pull (key events) → "AI-search / organic leads" on the board; UTM + referrer for chatgpt.com / perplexity.ai.
- Draft → published → indexed (GSC URL Inspection) → ranking → clicks: one timeline per page.
- Refresh agent: re-write pages whose AEO checks or GSC clicks decay.

### Phase 3 — Channels & distribution
- OpenClaw skill + Slack/WhatsApp: "what changed this week?", approve drafts from chat.
- Postiz/LinkedIn repurposing of each published page; digital-PR/backlink prospect lists (draft-only outreach).
- Webflow, Shopify, Ghost, Strapi publishers.

### Phase 4 — Product business
- Self-serve signup + Stripe plans (e.g. Free self-host · Pro $299 · Agency $899 multi-site).
- Langfuse tracing + per-org token budgets; job queue (agent_jobs) worker instead of request-bound waves.
- White-label for agencies, custom domains.

## 7. Production-grade checklist
- Every write path is autonomy-gated + approval-gated (unchanged contract).
- No agent claims rankings it can't measure; AEO checks store the raw answer for audit.
- LLM failures degrade to templates; no wave fails because a model is down.
- Keys: org vault first, host env second; never in Pages.
- Tests: `npm run test:product` covers gateway, mention detection, question mining, llms.txt.
