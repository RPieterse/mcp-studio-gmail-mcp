# Gmail

Control Gmail from your assistant — list unread messages, read, search, draft, send, and trash emails via the Gmail API.

## Install

In MCP Studio, open **Settings → Install MCP** and paste this repo's URL.

The install hooks declared in `widget.manifest.json` run automatically:

```bash
npm install
npm run build
```

## Setup

Authorize this MCP from Studio's settings panel. You'll need:

- **Google OAuth Client ID**
- **Google OAuth Client Secret**

## Quick commands

- `/unread` — List unread emails in the inbox
- `/search_email` — Search Gmail with a query (uses Gmail search operators)
- `/send_email` — Send an email via Gmail

---

Manifest id: `com.mcpstudio.gmail`
