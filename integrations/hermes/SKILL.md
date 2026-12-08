---
name: seo-board
description: Run your company's AI SEO department from chat. Check SEO health, AI-search visibility (ChatGPT, Perplexity, Gemini), start agent waves, and approve content drafts. Use when the user asks about SEO, rankings, AI visibility, site issues, or content to publish.
---

# SEO Board (AI SEO department)

SEO Board is an open-source SEO department: agents crawl the site, read Google Search Console / GA4 / PageSpeed,
check whether AI answer engines recommend the brand, write answer pages, and **prove** fixes live before calling them done.

## Connect (MCP)

This skill talks to SEO Board over MCP (Streamable HTTP).

1. In SEO Board → **Agents → MCP agent tokens**, create a token. Pick scopes:
   - `read`: overview, issues, AI visibility, drafts, playbooks (default)
   - `run`: start waves, add buyer questions
   - `approve`: approve/reject drafts and risky operations on the human's behalf
2. Add the server to Hermes Agent (`~/.hermes/config.yaml`):

```yaml
mcp_servers:
  seo-board:
    url: "https://YOUR-API-HOST/mcp"
    headers:
      Authorization: "Bearer sbk_YOUR_TOKEN"
```

3. Drop this folder into `~/.hermes/skills/seo-board/`. Hermes' learning loop can also import
   `get_playbooks` output as a skill, so live-verified fixes become reusable Hermes skills.

> The config snippet above is an example: the exact MCP config keys can differ between Hermes Agent versions. Check https://hermes-agent.nousresearch.com/docs for your version; the URL + `Authorization` header are what matter.

## How to use the tools

- Start every conversation with `seo_overview`.
- "How visible are we in ChatGPT?" → `ai_visibility`. Report which engines mention the brand and which competitors they name instead.
- "What should we fix?" → `list_issues` with `priority: "high"`.
- "Run the weekly AI check" → `run_wave` with `aeo-weekly`. "Write pages for the gaps" → `run_wave` with `content-engine`.
- "What's waiting for me?" → `list_drafts` with `status: "draft"` and `list_approvals`.
- Only call `decide_draft` / `decide_approval` after the human **explicitly** approves in chat. Quote the draft title back first.
- `get_playbooks` returns fixes that were live-verified before; prefer them when advising.

## Rules

- Never claim a fix is done unless SEO Board shows it Verified.
- Never invent rankings or traffic numbers; quote only what the tools return.
