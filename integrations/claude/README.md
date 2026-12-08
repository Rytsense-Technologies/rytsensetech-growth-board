# Use SEO Board from Claude Code / Claude Desktop / Cursor

```bash
claude mcp add --transport http seo-board https://YOUR-API-HOST/mcp --header "Authorization: Bearer sbk_YOUR_TOKEN"
```

Cursor / other MCP clients (`mcp.json`):

```json
{ "mcpServers": { "seo-board": { "url": "https://YOUR-API-HOST/mcp", "headers": { "Authorization": "Bearer sbk_YOUR_TOKEN" } } } }
```

The same `SKILL.md` as OpenClaw (`../openclaw/SKILL.md`) works as a Claude skill.
