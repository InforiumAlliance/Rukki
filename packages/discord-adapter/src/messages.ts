import { DISCORD_API_BASE } from "./oauth.js";
import { stripInvisibleChars } from "./sanitize.js";

export interface PostOutcome {
  ok: boolean;
  messageId: string | null;
  errorCode: string | null;
  retryable: boolean;
}

export interface AdLayoutInput {
  serverName: string;
  description: string;
  inviteUrl: string;
  cta?: string | null;
  category?: string | null;
  tags?: readonly string[] | null;
}

const REFLOW_MIN_CHARS = 160;

// Slash-command options collapse newlines, so many saved ads arrive as one
// giant line. Each collapsed "\n" turned into a single space, meaning runs of
// 2+ spaces are FOSSILIZED line breaks (2 spaces = newline, 3 = blank line).
// Decode them, then give separator rules and bullet/section markers their own
// lines so the structure the author intended is rebuilt.
export function reflowAdDescription(description: string): string {
  let text = description.replace(/\r\n?/g, "\n");
  const boldRuns = (text.match(/\*\*/g) ?? []).length;
  if (boldRuns % 2 === 1) text = text.replace(/\*\*/g, "");

  // Fossilized breaks only exist when the slash-command option flattened the
  // ENTIRE ad into one physical line. Genuinely multi-line ads keep their
  // author formatting untouched (indentation and all).
  const collapsed = !text.includes("\n");

  const lines = text.split("\n").flatMap((line) => {
    if (!collapsed && line.length <= REFLOW_MIN_CHARS) return [line];
    let t = collapsed
      ? line.replace(/ {2,}/g, (m) => "\n".repeat(Math.min(m.length - 1, 2)))
      : line.replace(/ {2,}/g, " ");
    t = t.replace(/ *\n */g, "\n");
    t = t.replace(/\s*([-=_]{3,})\s*/g, "\n\n$1\n\n");
    t = t.replace(/[^\S\n]+(?=[⋆•●])/g, "\n");
    t = t.replace(/[^\S\n]+(?=-\s)/g, "\n");
    return t.split("\n");
  });

  return lines
    .join("\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

/**
 * Discord's markdown renderer collapses runs of spaces and strips leading
 * indentation, which destroys decorative ad layouts users deliberately type
 * (aligned columns, indented sections). Converting space runs to non-breaking
 * spaces (U+00A0) makes Discord render them exactly as authored.
 */
export function preserveDiscordSpacing(text: string): string {
  return text
    .replace(/\t/g, "    ")
    .split("\n")
    .map((line) => {
      const lead = /^( +)/.exec(line)?.[1]?.length ?? 0;
      const body = line.slice(lead);
      const fixedBody = body.replace(/ {2,}/g, (m) => "\u00A0".repeat(m.length));
      return "\u00A0".repeat(lead) + fixedBody;
    })
    .join("\n");
}

export function renderAdLayout(ad: AdLayoutInput): string {
  const rawName = String(ad.serverName ?? "");
  const cleanedName = stripInvisibleChars(rawName)
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/[`*_~>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const label = cleanedName.length > 0 ? cleanedName : "Partner Server";

  const tags = (ad.tags ?? []).filter((t) => t.trim().length > 0);
  const footer = [
    "────────────────────────",
    ad.category && ad.category.trim().length > 0 ? `Category: ${ad.category.trim()}` : "",
    tags.length > 0 ? `Tags: ${tags.join(", ")}` : "",
    `Join: ${ad.inviteUrl}`,
    ad.cta && ad.cta.trim().length > 0 ? `> ${ad.cta.trim()}` : "",
  ].filter((l) => l !== "");

  return [
    `**${label}**`,
    "",
    preserveDiscordSpacing(reflowAdDescription(ad.description.trim())),
    ...footer,
  ].join("\n");
}

const CHUNK_SIZE = 1900;

export function chunkAdContent(content: string, max = CHUNK_SIZE): string[] {
  if (content.length <= max) return [content];
  const chunks: string[] = [];
  let rest = content;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < Math.floor(max / 2)) cut = max;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks;
}

async function postOnce(
  botToken: string,
  channelId: string,
  content: string,
): Promise<PostOutcome & { retryAfterMs: number | null }> {
  try {
    const res = await fetch(`${DISCORD_API_BASE}/channels/${channelId}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bot ${botToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        content,
        // plain partnership ads must never ping anyone
        allowed_mentions: { parse: [] },
      }),
    });
    if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { id?: string };
      return { ok: true, messageId: body.id ?? null, errorCode: null, retryable: false, retryAfterMs: null };
    }
    const retryable = res.status === 429 || res.status >= 500;
    let retryAfterMs: number | null = null;
    if (res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
      retryAfterMs = typeof body.retry_after === "number" ? Math.ceil(body.retry_after * 1000) : 1500;
    }
    return { ok: false, messageId: null, errorCode: `HTTP_${res.status}`, retryable, retryAfterMs };
  } catch (err) {
    return {
      ok: false,
      messageId: null,
      errorCode: err instanceof Error ? err.message.slice(0, 120) : "network_error",
      retryable: true,
      retryAfterMs: 1000,
    };
  }
}

export async function postMessageToChannel(input: {
  botToken: string;
  channelId: string;
  content: string;
}): Promise<PostOutcome> {
  const chunks = chunkAdContent(input.content);
  let firstMessageId: string | null = null;

  for (const chunk of chunks) {
    let attempt = 0;
    for (;;) {
      const r = await postOnce(input.botToken, input.channelId, chunk);
      if (r.ok) {
        if (firstMessageId === null) firstMessageId = r.messageId;
        break;
      }
      attempt += 1;
      if (!r.retryable || attempt >= 4) {
        return { ok: false, messageId: null, errorCode: r.errorCode, retryable: r.retryable };
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(r.retryAfterMs ?? 1000, 15_000)));
    }
  }
  return { ok: true, messageId: firstMessageId, errorCode: null, retryable: false };
}
