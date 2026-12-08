# SEO Board: business plan (written as the company owner)

Date: 2026-12-08 · Companion to [PRODUCT-PLAN.md](PRODUCT-PLAN.md) (what to build) · This doc: who buys, why, how we win, how we make money.

## 1. The bet in one paragraph

Every company with a website pays for search: an SEO hire ($60–120k/yr), an agency ($1.5–10k/mo), or tools (Ahrefs, Semrush, Surfer: $300–1,500/mo) that still need a human to act. Buyers now also ask ChatGPT, Perplexity and Gemini, and nobody owns "are we recommended by AI?". **SEO Board is an AI SEO department you can switch on**: it senses (Google data + crawl + AI answer engines), plans (ranked, briefed work), acts (tasks, drafts, PRs, CMS posts, gated by approval) and **proves** (live re-check before anything is called done). It runs on any model, including free local ones, and it is open source, so any company or agency can adopt it without vendor lock-in.

## 2. Who buys (ICP, in order)

| Segment | Pain | What they buy | Why us |
|---|---|---|---|
| **1. Agencies (5–50 staff)** running SEO for 10–200 clients | Margin squeezed by labour; clients ask "what did you do this month?" | Multi-site workspace, white-label reports, AI-visibility as a new upsell | One board for all clients, agents do the grunt work, proof-of-work report |
| **2. B2B SMB / mid-market (no SEO hire)** | Know SEO matters, can't hire; agencies feel opaque | "SEO department in a box" | Cheaper than a hire, transparent, approves before anything ships |
| **3. In-house SEO teams (1–5 people)** at scale-ups | Too much audit noise, too few engineers | Prioritised dev tasks + PR proposals + verification | Closes the "we fixed it… did we?" loop |
| **4. Self-hosters / regulated (gov, health, fintech)** | Can't send data to SaaS | Open-source self-host + local models (Ollama) | Nobody else in the category is self-hostable |

**Beachhead: agencies.** One agency sale = many sites, and agencies resell AI visibility to their clients, so they sell for us.

## 3. Competitive map

| | Gushwork | Ahrefs/Semrush | Surfer/Jasper | Agencies | **SEO Board** |
|---|---|---|---|---|---|
| Finds problems | partial | ✅ | – | ✅ | ✅ |
| Writes & ships content | ✅ | – | ✅ | ✅ | ✅ (approval-gated) |
| AI-search visibility tracking | ✅ | add-on | – | rarely | ✅ per question × engine |
| Fixes technical SEO | – | – | – | ✅ slow | ✅ tasks/PRs |
| **Proves fixes are live** | – | – | – | – | ✅ **unique** |
| Any model / local model | – | – | – | – | ✅ |
| Open source / self-host | – | – | – | – | ✅ |
| Price entry | $900/mo | $129+/mo | $99+/mo | $2k+/mo | **$0 self-host / $149 cloud** |

**Moat over time:** (1) verified-fix playbooks: every Verified fix teaches the agents what worked (a data asset competitors don't have); (2) agency distribution; (3) open-source community and integrations (MCP, OpenClaw/Hermes skills).

## 4. Business model: open core

| Plan | Price | For | Includes |
|---|---|---|---|
| **Community** (self-host, MIT) | $0 | devs, self-hosters | All agents, any model incl. Ollama, single org |
| **Cloud Starter** | $149/mo | SMB, 1 site | Hosted, 25 AI-visibility questions × 3 engines weekly, 10 drafts/mo, bring-your-own key or included credits |
| **Cloud Growth** | $499/mo | scale-ups, 3 sites | 100 questions, 50 drafts/mo, WordPress/webhook publish, Slack/WhatsApp via MCP, PR proposals |
| **Agency** | $999/mo + $49/site | agencies | Unlimited users, white-label reports, client portal, 25 sites included |
| **Enterprise / self-host support** | from $1,500/mo | regulated | SSO, audit export, on-prem model routing, SLA |

Usage add-ons: AI credits at cost +30% when customers don't bring keys. Free local models keep our own COGS near zero for heavy agent work: cheap models do mining and checks, and premium models only write and judge (see model routing).

**Unit economics target (Cloud Growth):** COGS ≈ $40–70/site/mo (LLM + hosting) → 85%+ gross margin. CAC via agencies/content ≈ $600 → payback < 2 months.

## 5. Go-to-market

1. **Dogfood:** Rytsense runs its own site on SEO Board (already live). Publish the before/after AI-visibility numbers as the first case study.
2. **Open-source launch:** GitHub + "AI SEO department" positioning; ClawHub/Hermes skill so OpenClaw and Hermes users discover it in their agent.
3. **Free "AI Visibility Check":** lead magnet. A visitor enters a domain and 5 questions and gets a mention/citation report by email; this converts to a trial.
4. **Agency partner programme:** 30% rev-share for 12 months, white-label, migration help from spreadsheets.
5. **Content flywheel:** the product writes our own AEO pages (eat our own cooking).

## 6. 12-month milestones

| Quarter | Product | Business |
|---|---|---|
| Q1 | Safe approvals, model router, MCP server, playbooks (this sprint); Stripe; self-serve onboarding | 10 design partners (5 agencies), $5k MRR |
| Q2 | Agency workspace + white-label PDF; AI-visibility trend + share of voice; GA4 lead attribution | 40 paying, $25k MRR |
| Q3 | Job queue workers, Langfuse tracing, Webflow/Shopify/Ghost publishers, OpenClaw skill on ClawHub | 120 paying, $70k MRR |
| Q4 | Playbook marketplace, SOC2 prep, SSO | 250 paying, $150k MRR |

## 7. KPIs we run the company on

- **Activation:** % of new sites with GSC connected + first wave run within 24h (target 60%).
- **Value:** verified fixes per site per month; AI mention-rate lift after 60 days.
- **Retention:** logo churn < 3%/mo; NRR > 110% (sites added by agencies).
- **Trust:** zero unapproved writes; % agent actions reverted by humans.

## 8. Risks and answers

| Risk | Answer |
|---|---|
| AI engines change answers / block automated queries | Use official APIs only (OpenAI, Perplexity, Gemini); store raw answers; report trends, not single answers |
| Agent ships something harmful | Autonomy ladder, per-operation approvals consumed once, revision-bound draft approval, restricted egress, Applied ≠ Verified |
| LLM costs explode | Model router tiers + free local models + per-org budgets |
| "Open source means no revenue" | Cloud convenience, agency features, support: classic open core (GitLab, Supabase, PostHog) |
| Gushwork-style services add a human team | We give agencies the same leverage; they are our channel, not our competitor |
