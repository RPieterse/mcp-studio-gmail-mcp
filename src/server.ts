import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { google, gmail_v1 } from "googleapis";

const ACCESS_TOKEN = process.env.GOOGLE_ACCESS_TOKEN;

if (!ACCESS_TOKEN) {
  console.error("GOOGLE_ACCESS_TOKEN is required");
  process.exit(1);
}

const oauth2Client = new google.auth.OAuth2();
oauth2Client.setCredentials({ access_token: ACCESS_TOKEN });
const gmail = google.gmail({ version: "v1", auth: oauth2Client });

const USER = "me";

function ok(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function err(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

function headersOf(msg: gmail_v1.Schema$Message) {
  const map = new Map<string, string>();
  for (const h of msg.payload?.headers ?? []) {
    if (h.name && h.value) map.set(h.name.toLowerCase(), h.value);
  }
  return map;
}

function summarize(msg: gmail_v1.Schema$Message) {
  const h = headersOf(msg);
  return {
    id: msg.id,
    thread_id: msg.threadId,
    from: h.get("from") ?? "",
    to: h.get("to") ?? "",
    subject: h.get("subject") ?? "",
    date: h.get("date") ?? "",
    snippet: msg.snippet ?? "",
    unread: msg.labelIds?.includes("UNREAD") ?? false,
  };
}

function decodeBody(payload?: gmail_v1.Schema$MessagePart): string {
  if (!payload) return "";
  if (payload.body?.data) {
    return Buffer.from(payload.body.data, "base64url").toString("utf8");
  }
  for (const part of payload.parts ?? []) {
    if (part.mimeType === "text/plain" && part.body?.data) {
      return Buffer.from(part.body.data, "base64url").toString("utf8");
    }
  }
  for (const part of payload.parts ?? []) {
    const nested = decodeBody(part);
    if (nested) return nested;
  }
  return "";
}

function buildRfc822(args: {
  to: string;
  subject: string;
  body: string;
  cc?: string;
  bcc?: string;
}): string {
  const lines = [`To: ${args.to}`];
  if (args.cc) lines.push(`Cc: ${args.cc}`);
  if (args.bcc) lines.push(`Bcc: ${args.bcc}`);
  lines.push(`Subject: ${args.subject}`);
  lines.push("Content-Type: text/plain; charset=UTF-8");
  lines.push("");
  lines.push(args.body);
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

const server = new Server(
  { name: "gmail", version: "0.0.1" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_unread",
      description: "List unread messages in the inbox with sender, subject, and snippet.",
      inputSchema: {
        type: "object",
        properties: {
          max_results: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 20,
            description: "Maximum number of messages to return.",
          },
        },
      },
    },
    {
      name: "search_emails",
      description:
        "Search Gmail using Gmail query syntax (e.g. 'from:alice@example.com', 'has:attachment newer_than:7d').",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Gmail search query." },
          max_results: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 20,
          },
        },
        required: ["query"],
      },
    },
    {
      name: "get_email",
      description: "Fetch a full message — headers and plain-text body — by message id.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Gmail message id." },
        },
        required: ["id"],
      },
    },
    {
      name: "send_email",
      description: "Send an email immediately from the authenticated account.",
      inputSchema: {
        type: "object",
        properties: {
          to: { type: "string", description: "Recipient address." },
          subject: { type: "string" },
          body: { type: "string", description: "Plain-text body." },
          cc: { type: "string" },
          bcc: { type: "string" },
        },
        required: ["to", "subject", "body"],
      },
    },
    {
      name: "draft_email",
      description: "Create a draft email (does not send).",
      inputSchema: {
        type: "object",
        properties: {
          to: { type: "string" },
          subject: { type: "string" },
          body: { type: "string" },
          cc: { type: "string" },
          bcc: { type: "string" },
        },
        required: ["to", "subject", "body"],
      },
    },
    {
      name: "delete_email",
      description:
        "Move a message to Trash. Set permanent=true to permanently delete (irreversible).",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Gmail message id." },
          permanent: {
            type: "boolean",
            default: false,
            description: "If true, bypasses Trash and permanently deletes.",
          },
        },
        required: ["id"],
      },
    },
    {
      name: "mark_as_read",
      description: "Remove the UNREAD label from a message.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
    {
      name: "mark_as_unread",
      description: "Add the UNREAD label to a message.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  const args = (req.params.arguments ?? {}) as Record<string, unknown>;

  try {
    switch (name) {
      case "list_unread": {
        const max = (args.max_results as number) ?? 20;
        const list = await gmail.users.messages.list({
          userId: USER,
          q: "is:unread in:inbox",
          maxResults: max,
        });
        const ids = list.data.messages ?? [];
        const detailed = await Promise.all(
          ids.map((m) =>
            gmail.users.messages.get({
              userId: USER,
              id: m.id!,
              format: "metadata",
              metadataHeaders: ["From", "To", "Subject", "Date"],
            }),
          ),
        );
        const summaries = detailed.map((r) => summarize(r.data));
        return ok(JSON.stringify({ count: summaries.length, messages: summaries }, null, 2));
      }

      case "search_emails": {
        const query = args.query as string;
        const max = (args.max_results as number) ?? 20;
        const list = await gmail.users.messages.list({
          userId: USER,
          q: query,
          maxResults: max,
        });
        const ids = list.data.messages ?? [];
        const detailed = await Promise.all(
          ids.map((m) =>
            gmail.users.messages.get({
              userId: USER,
              id: m.id!,
              format: "metadata",
              metadataHeaders: ["From", "To", "Subject", "Date"],
            }),
          ),
        );
        const summaries = detailed.map((r) => summarize(r.data));
        return ok(JSON.stringify({ count: summaries.length, messages: summaries }, null, 2));
      }

      case "get_email": {
        const id = args.id as string;
        const res = await gmail.users.messages.get({
          userId: USER,
          id,
          format: "full",
        });
        const summary = summarize(res.data);
        const body = decodeBody(res.data.payload);
        return ok(JSON.stringify({ ...summary, body }, null, 2));
      }

      case "send_email": {
        const raw = buildRfc822({
          to: args.to as string,
          subject: args.subject as string,
          body: args.body as string,
          cc: args.cc as string | undefined,
          bcc: args.bcc as string | undefined,
        });
        const res = await gmail.users.messages.send({
          userId: USER,
          requestBody: { raw },
        });
        return ok(`Sent. id=${res.data.id} thread=${res.data.threadId}`);
      }

      case "draft_email": {
        const raw = buildRfc822({
          to: args.to as string,
          subject: args.subject as string,
          body: args.body as string,
          cc: args.cc as string | undefined,
          bcc: args.bcc as string | undefined,
        });
        const res = await gmail.users.drafts.create({
          userId: USER,
          requestBody: { message: { raw } },
        });
        return ok(`Draft created. id=${res.data.id} message=${res.data.message?.id}`);
      }

      case "delete_email": {
        const id = args.id as string;
        const permanent = (args.permanent as boolean) ?? false;
        if (permanent) {
          await gmail.users.messages.delete({ userId: USER, id });
          return ok(`Permanently deleted ${id}.`);
        }
        await gmail.users.messages.trash({ userId: USER, id });
        return ok(`Moved ${id} to Trash.`);
      }

      case "mark_as_read": {
        const id = args.id as string;
        await gmail.users.messages.modify({
          userId: USER,
          id,
          requestBody: { removeLabelIds: ["UNREAD"] },
        });
        return ok(`Marked ${id} as read.`);
      }

      case "mark_as_unread": {
        const id = args.id as string;
        await gmail.users.messages.modify({
          userId: USER,
          id,
          requestBody: { addLabelIds: ["UNREAD"] },
        });
        return ok(`Marked ${id} as unread.`);
      }

      default:
        return err(`unknown tool: ${name}`);
    }
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    return err(`Gmail API error: ${message}`);
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
