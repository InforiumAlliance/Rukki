import { DISCORD_API_BASE } from "./oauth.js";
import { ephemeral, type EphemeralResponse } from "./commands.js";

export const GATEWAY_VERSION = 10;

export const INTENTS = {
  GUILDS: 1 << 0,
  GUILD_MESSAGES: 1 << 9,
} as const;

export interface GatewayPayload {
  op: number;
  t?: string | null;
  s?: number | null;
  d?: unknown;
}

export function buildIdentifyPayload(token: string, intents: number): GatewayPayload {
  return {
    op: 2,
    d: {
      token,
      intents,
      properties: { os: "linux", browser: "rukki", device: "rukki" },
    },
  };
}

export function buildHeartbeatPayload(lastSeq: number | null): GatewayPayload {
  return { op: 1, d: lastSeq };
}

export class GatewayUrlError extends Error {
  status: number;
  body: string;
  retryAfterMs: number | null;
  constructor(status: number, body: string, retryAfterMs: number | null = null) {
    const hint =
      status === 429
        ? ` — rate limited${retryAfterMs ? `, retry after ${Math.ceil(retryAfterMs / 1000)}s` : ""}. Cloudflare 1015 means egress IP banned — back off, don't hammer.`
        : "";
    super(`Failed to fetch gateway URL (${status}): ${body.slice(0, 800)}${hint}`);
    this.name = "GatewayUrlError";
    this.status = status;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMsFromHeaders(res: Response): number | null {
  const h = res.headers.get("retry-after") ?? res.headers.get("Retry-After");
  if (h) {
    const n = Number(h);
    if (Number.isFinite(n)) return n * 1000;
  }
  return null;
}

export async function fetchGatewayUrl(botToken: string): Promise<string> {
  const res = await fetch(`${DISCORD_API_BASE}/gateway/bot`, {
    headers: { Authorization: `Bot ${botToken}` },
  });
  if (!res.ok) {
    const body = await res.text();
    let retryAfterMs: number | null = null;
    if (res.status === 429) {
      retryAfterMs = parseRetryAfterMsFromHeaders(res);
      if (retryAfterMs === null) {
        try {
          const j = JSON.parse(body) as { retry_after?: number };
          if (typeof j.retry_after === "number" && Number.isFinite(j.retry_after)) retryAfterMs = Math.ceil(j.retry_after * 1000);
        } catch {}
      }
      // Cloudflare 1015 has no Retry-After — default to 60s
      if (retryAfterMs === null) retryAfterMs = 60_000;
    }
    throw new GatewayUrlError(res.status, body, retryAfterMs);
  }
  const json = (await res.json()) as { url: string };
  return json.url;
}

export interface GatewayOptions {
  token: string;
  intents: number;
  onDispatch: (type: string, data: Record<string, unknown>) => void | Promise<void>;
  onReady?: () => void;
  onError?: (err: unknown) => void;
}

export interface GatewayHandle {
  close(): void;
}

interface WSLike {
  send(data: string): unknown;
  close(): unknown;
}

export function connectGateway(opts: GatewayOptions): { handle: Promise<GatewayHandle> } {
  let closedByUs = false;
  let lastSeq: number | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let backoffMs = 1000;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const handle: GatewayHandle = {
    close() {
      closedByUs = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (retryTimer) clearTimeout(retryTimer);
    },
  };

  const handleObj = { handle };

  function scheduleReconnect(delayMs: number): void {
    if (closedByUs) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connectWithBackoff();
    }, delayMs);
  }

  async function connectWithBackoff(): Promise<void> {
    if (closedByUs) return;
    try {
      await connectOnce();
      backoffMs = 1000;
    } catch (err) {
      const retryAfter = err instanceof GatewayUrlError ? err.retryAfterMs : null;
      const delay = retryAfter ?? backoffMs;
      opts.onError?.(err);
      if (!closedByUs) {
        const nextDelay = retryAfter ?? Math.min(backoffMs * 2, 60_000);
        if (!retryAfter) backoffMs = nextDelay;
        else backoffMs = Math.min(Math.max(backoffMs * 2, delay), 60_000);
        scheduleReconnect(delay);
      }
    }
  }

  async function connectOnce(): Promise<WSLike> {
    const url = await fetchGatewayUrl(opts.token);
    const ws = new WebSocket(`${url}?v=${GATEWAY_VERSION}&encoding=json`) as unknown as WSLike & {
      onopen: ((ev?: unknown) => void) | null;
      onmessage: ((ev: MessageEvent) => void) | null;
      onclose: ((ev?: unknown) => void) | null;
      onerror: ((ev?: unknown) => void) | null;
    };

    return await new Promise<WSLike>((resolveOpen, rejectOpen) => {
      let identified = false;

      ws.onopen = () => {
        /* wait for HELLO */
      };

      ws.onmessage = (ev: MessageEvent) => {
        const payload = JSON.parse(String(ev.data)) as GatewayPayload;

        if (payload.op === 10 && typeof payload.d === "object" && payload.d !== null) {
          const interval = (payload.d as { heartbeat_interval: number }).heartbeat_interval;
          heartbeatTimer = setInterval(() => {
            ws.send(JSON.stringify(buildHeartbeatPayload(lastSeq)));
          }, Math.max(5_000, interval - 500));
          ws.send(JSON.stringify(buildIdentifyPayload(opts.token, opts.intents)));
          return;
        }

        if (payload.op === 11 || payload.op === 1) {
          if (payload.op === 1) ws.send(JSON.stringify(buildHeartbeatPayload(lastSeq)));
          return;
        }

        if (payload.s !== undefined && payload.s !== null) lastSeq = payload.s;

        if (payload.t === "READY") {
          identified = true;
          backoffMs = 1000;
          opts.onReady?.();
          resolveOpen(ws);
          return;
        }

        if (payload.t !== null && payload.t !== undefined && payload.d) {
          void Promise.resolve(opts.onDispatch(payload.t, payload.d as Record<string, unknown>)).catch(
            (err) => opts.onError?.(err),
          );
        }
      };

      ws.onclose = () => {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (closedByUs) return;
        opts.onError?.(new Error(`gateway closed (identified=${identified}); retrying in ${backoffMs}ms`));
        scheduleReconnect(backoffMs);
        backoffMs = Math.min(backoffMs * 2, 60_000);
      };

      ws.onerror = (ev) => {
        if (!identified) rejectOpen(ev ?? new Error("gateway websocket error"));
        else opts.onError?.(ev);
      };
    });
  }

  handleObj.handle = {
    ...handle,
  } as GatewayHandle;

  const promise = (async () => {
    await connectWithBackoff();
    return handleObj.handle;
  })();

  return { handle: promise };
}

export async function respondInteraction(
  interactionId: string,
  interactionToken: string,
  response: EphemeralResponse,
): Promise<void> {
  const res = await fetch(`${DISCORD_API_BASE}/interactions/${interactionId}/${interactionToken}/callback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(response),
  });
  if (!res.ok) throw new Error(`Interaction callback failed (${res.status}): ${await res.text()}`);
}

export async function deferInteractionEphemeral(interactionId: string, interactionToken: string): Promise<void> {
  const res = await fetch(`${DISCORD_API_BASE}/interactions/${interactionId}/${interactionToken}/callback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: 5, data: { flags: 64 } }),
  });
  if (!res.ok) throw new Error(`Interaction defer failed (${res.status}): ${await res.text()}`);
}

export async function editInteractionOriginal(
  applicationId: string,
  interactionToken: string,
  content: string,
  components?: unknown[],
): Promise<void> {
  const res = await fetch(
    `${DISCORD_API_BASE}/webhooks/${applicationId}/${interactionToken}/messages/@original`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, flags: 64, ...(components ? { components } : {}) }),
    },
  );
  if (!res.ok) throw new Error(`Interaction edit failed (${res.status}): ${await res.text()}`);
}

export async function respondWithModal(
  interactionId: string,
  interactionToken: string,
  modal: unknown,
): Promise<void> {
  const res = await fetch(`${DISCORD_API_BASE}/interactions/${interactionId}/${interactionToken}/callback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: 9, data: modal }),
  });
  if (!res.ok) throw new Error(`Modal callback failed (${res.status}): ${await res.text()}`);
}

export { ephemeral };
