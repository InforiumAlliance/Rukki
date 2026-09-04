export const RUKKI_COMMANDS = [
  {
    name: "set",
    description: "Set up Rukki for this server",
    type: 1,
    options: [
      {
        name: "channel",
        description: "Channel where partner ads will be posted",
        type: 7,
        required: true,
      },
    ],
  },
  {
    name: "schedule",
    description: "Schedule partnership posting (requires ad + channel first)",
    type: 1,
    options: [
      { name: "days", description: "Days, comma separated (Mon,Sun)", type: 3, required: true },
      { name: "time", description: "Local time HH:MM", type: 3, required: true },
      { name: "timezone", description: "Your timezone — e.g. Asia/Kolkata, IST, or UTC", type: 3, required: true },
      { name: "count", description: "Partnerships per run (1 to your plan limit — Free=5)", type: 4, required: false, min_value: 1, max_value: 50 },
    ],
  },
  {
    name: "ad",
    description: "Save your partnership advertisement",
    type: 1,
    options: [
      {
        name: "ad",
        description: "Paste new ad text (required for save/edit — leave empty to preview current)",
        type: 3,
        required: false,
      },
      {
        name: "action",
        description: "Default: save (one ad per server). Use edit to update, preview to look",
        type: 3,
        required: false,
        choices: [
          { name: "edit", value: "edit" },
          { name: "preview", value: "preview" },
        ],
      },
    ],
  },
  {
    name: "usage",
    description: "Show your partnership usage",
    type: 1,
    options: [],
  },
  {
    name: "upgrade",
    description: "See plans and upgrade",
    type: 1,
    options: [],
  },
] as const;

export const ANALYZER_COMMAND = {
  name: "analyzer",
  description: "Rukki AI Analyzer — Know What Your Server Needs Next",
  type: 1,
  options: [],
} as const;

export const COMMAND_TREE = [
  { name: "rukki", description: "Rukki partnership automation", type: 1, options: RUKKI_COMMANDS.map((c) => ({ ...c, name: c.name })) },
  ANALYZER_COMMAND,
];

export class CommandRegistrationError extends Error {
  status: number;
  body: string;
  retryAfterMs: number | null;
  constructor(status: number, body: string, retryAfterMs: number | null = null) {
    const hint =
      status === 429
        ? ` — rate limited${retryAfterMs ? `, retry after ${Math.ceil(retryAfterMs / 1000)}s` : ""}. Cloudflare 1015 means the egress IP (Render shared IP) is temporarily banned — do NOT retry aggressively.`
        : "";
    super(`Discord command registration failed (${status}): ${body.slice(0, 800)}${hint}`);
    this.name = "CommandRegistrationError";
    this.status = status;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(res: Response, body: string): number | null {
  const header = res.headers.get("retry-after") ?? res.headers.get("Retry-After");
  if (header) {
    const n = Number(header);
    if (Number.isFinite(n)) return n * 1000;
  }
  try {
    const json = JSON.parse(body) as { retry_after?: number };
    if (typeof json.retry_after === "number" && Number.isFinite(json.retry_after)) return Math.ceil(json.retry_after * 1000);
  } catch {
    // not JSON — ignore
  }
  return null;
}

export async function registerSlashCommands(input: {
  applicationId: string;
  botToken: string;
  guildId?: string | null;
  commands?: unknown;
}): Promise<number> {
  const url = input.guildId
    ? `https://discord.com/api/v10/applications/${input.applicationId}/guilds/${input.guildId}/commands`
    : `https://discord.com/api/v10/applications/${input.applicationId}/commands`;
  const payload = input.commands
    ? (input.commands as unknown[])
    : [
        {
          name: "rukki",
          description: "Rukki partnership automation",
          options: RUKKI_COMMANDS,
        },
        ANALYZER_COMMAND,
      ];
  const res = await fetch(url, {
    method: "PUT",
    headers: { Authorization: `Bot ${input.botToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.text();
    const retryAfterMs = res.status === 429 ? parseRetryAfterMs(res, body) : null;
    throw new CommandRegistrationError(res.status, body, retryAfterMs);
  }
  return res.status;
}

export interface EphemeralResponse {
  type: 4;
  data: { flags: 64; content: string; components?: unknown[] };
}

export function ephemeral(content: string): EphemeralResponse {
  return { type: 4, data: { flags: 64, content } };
}

export const AD_PASTE_BUTTON_CUSTOM_ID = "rukki_ad_modal";
export const AD_MODAL_TEXT_CUSTOM_ID = "rukki_ad_text";

export function adPasteButtonRow(): unknown[] {
  return [
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 1,
          label: "📝 Paste ad (keeps formatting)",
          custom_id: AD_PASTE_BUTTON_CUSTOM_ID,
        },
      ],
    },
  ];
}

export interface AdPasteModal {
  custom_id: string;
  title: string;
  components: unknown[];
}

export function adPasteModal(prefill?: string | null): AdPasteModal {
  const field: Record<string, unknown> = {
    type: 4,
    style: 2,
    custom_id: AD_MODAL_TEXT_CUSTOM_ID,
    label: "Full ad text (line breaks kept)",
    min_length: 10,
    max_length: 4000,
    required: true,
  };
  const text = (prefill ?? "").trim();
  if (text.length > 0) field.value = text.slice(0, 4000);
  return {
    custom_id: AD_PASTE_BUTTON_CUSTOM_ID,
    title: "Paste your partnership ad",
    components: [
      {
        type: 1,
        components: [field],
      },
    ],
  };
}

export function modalAdValue(interaction: {
  data?: {
    components?: Array<{
      components?: Array<{ custom_id?: string; value?: string }>;
    }>;
  };
}): string | null {
  for (const row of interaction.data?.components ?? []) {
    for (const comp of row.components ?? []) {
      if (comp.custom_id === AD_MODAL_TEXT_CUSTOM_ID) return comp.value ?? null;
    }
  }
  return null;
}

export function optionMap(interaction: {
  data: { options?: Array<{ name: string; value?: unknown; options?: Array<{ name: string; value: unknown }> }> };
}): Record<string, unknown> {
  const root = interaction.data.options?.[0];
  const hasSubOptions = Array.isArray(root?.options);
  const flat = hasSubOptions
    ? (root!.options as Array<{ name: string; value: unknown }>)
    : root
      ? [root as { name: string; value?: unknown }]
      : [];
  const out: Record<string, unknown> = {};
  for (const opt of flat) {
    if (opt && opt.name) out[opt.name] = opt.value;
  }
  return out;
}

export const ANALYZER_BUTTONS = {
  overview: "analyzer:overview",
  activity: "analyzer:activity",
  events: "analyzer:events",
  topics: "analyzer:topics",
  recommendations: "analyzer:recommendations",
  refresh: "analyzer:refresh",
} as const;

export function analyzerButtonRow(): unknown[] {
  return [
    {
      type: 1,
      components: [
        { type: 2, style: 1, label: "Overview", custom_id: ANALYZER_BUTTONS.overview },
        { type: 2, style: 2, label: "Activity", custom_id: ANALYZER_BUTTONS.activity },
        { type: 2, style: 2, label: "Events", custom_id: ANALYZER_BUTTONS.events },
        { type: 2, style: 2, label: "Topics", custom_id: ANALYZER_BUTTONS.topics },
        { type: 2, style: 3, label: "Recommendations", custom_id: ANALYZER_BUTTONS.recommendations },
      ],
    },
    {
      type: 1,
      components: [{ type: 2, style: 1, label: "🔄 Refresh Analysis", custom_id: ANALYZER_BUTTONS.refresh }],
    },
  ];
}

export function buildAnalyzerEmbed(data: {
  health: string;
  trend: string;
  score?: number | undefined;
  topRecommendation?: string;
  periodDays?: number;
}): { content: string; components: unknown[] } {
  const healthEmoji = data.health === "healthy" ? "✅" : data.health === "needs_attention" ? "⚠️" : data.health === "at_risk" ? "🔴" : "ℹ️";
  const trendEmoji = data.trend === "rising" ? "📈" : data.trend === "declining" ? "📉" : data.trend === "stable" ? "➡️" : "〰️";
  const content = [
    "**Rukki AI Analyzer**",
    "*Know What Your Server Needs Next.*",
    "",
    `${healthEmoji} **Community Health:** ${data.health} ${data.score !== undefined ? `(${data.score}/100)` : ""}`,
    `${trendEmoji} **Activity Trend:** ${data.trend}${data.periodDays ? ` (last ${data.periodDays}d)` : ""}`,
    "",
    data.topRecommendation ? `**Top Recommendation:** ${data.topRecommendation}` : "**Top Recommendation:** Run analysis to get recommendations",
    "",
    "_Based on historical server activity, event participation, and conversation trends._",
  ].join("\n");
  return { content, components: analyzerButtonRow() };
}
