"use client";

import { useEffect, useState, useCallback } from "react";
import { LineChart, BarChart, Donut, Kpi } from "./charts";

interface Metrics {
  totals: {
    users: number;
    guilds: number;
    partnershipsCompleted: number;
    adsCreated: number;
    queueDepth: number;
    runningJobs: number;
    emergencyStop: boolean;
  };
  consumptionTrend: Array<{ day: string; count: number }>;
  guilds: Array<{
    guildId: string;
    name: string;
    status: string;
    paused: boolean | null;
    nextRunAt: string | null;
    timezone?: string | null;
    scheduleDays?: number[] | null;
    scheduleTime?: string | null;
    scheduleCount?: number | null;
    consumed: number;
    reserved: number;
    remaining: number;
    allowance: number;
    granted?: number;
    credited?: number;
    debited?: number;
    planId?: string;
  }>;
}

const EMPTY_METRICS: Metrics = {
  totals: { users: 0, guilds: 0, partnershipsCompleted: 0, adsCreated: 0, queueDepth: 0, runningJobs: 0, emergencyStop: false },
  consumptionTrend: [],
  guilds: [],
};

interface LedgerRow {
  id: string;
  when: string;
  type: string;
  label: string;
  quantity: number;
  direction: "in" | "out";
  status: string;
  reason: string | null;
  partnershipId: string | null;
  createdBy: string | null;
}

type Tab = "overview" | "guilds" | "ad" | "ledger" | "audit" | "danger" | "analyzer";

export default function AdminPage() {
  const [token, setToken] = useState("");
  const [authed, setAuthed] = useState(false);
  const [metrics, setMetrics] = useState<Metrics>(EMPTY_METRICS);
  const [audit, setAudit] = useState<Array<Record<string, unknown>>>([]);
  const [tab, setTab] = useState<Tab>("overview");
  const [msg, setMsg] = useState("");
  const [msgOk, setMsgOk] = useState(true);
  const [search, setSearch] = useState("");
  const [ledgerGuild, setLedgerGuild] = useState("");
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [adGuild, setAdGuild] = useState("");
  const [adText, setAdText] = useState("");
  const [adVersion, setAdVersion] = useState<number | null>(null);
  const [analyzerGuild, setAnalyzerGuild] = useState("");
  const [analyzer, setAnalyzer] = useState<Record<string, unknown> | null>(null);

  const call = useCallback(
    async (path: string, init?: RequestInit, tok?: string) => {
      const t = tok ?? token;
      try {
        const res = await fetch(path, {
          ...init,
          headers: { "x-admin-token": t, "content-type": "application/json", ...(init?.headers ?? {}) },
        });
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        return { status: res.status, body };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Network failure (API down, proxy ECONNREFUSED, CORS) — don't crash the overlay
        return { status: 0, body: { error: msg } };
      }
    },
    [token],
  );

  const refresh = useCallback(
    async (tok?: string) => {
      const m = await call("/api/admin/metrics", undefined, tok);
      if (m.status !== 200) return false;
      setMetrics(m.body as unknown as Metrics);
      const a = await call("/api/admin/audit", undefined, tok);
      setAudit((a.body.audit as Array<Record<string, unknown>>) ?? []);
      return true;
    },
    [call],
  );

  useEffect(() => {
    if (!authed) return;
    void refresh();
    const iv = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(iv);
  }, [authed, refresh]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!ledgerGuild) return setLedger([]);
      const r = await call(`/api/admin/guilds/${ledgerGuild}/ledger`);
      if (!cancelled && r.status === 200) setLedger((r.body.ledger as LedgerRow[]) ?? []);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [ledgerGuild, msg, call]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!adGuild) return setAdText("");
      const r = await call(`/api/admin/guilds/${adGuild}/ad`);
      if (!cancelled && r.status === 200) {
        const a = (r.body as { ad: { version: number; text: string } | null }).ad;
        setAdText(a?.text ?? "");
        setAdVersion(a?.version ?? null);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [adGuild, msg, call]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!analyzerGuild) return setAnalyzer(null);
      const r = await call(`/api/guilds/${analyzerGuild}/analyzer`);
      if (!cancelled && r.status === 200) setAnalyzer(r.body as Record<string, unknown>);
      else if (!cancelled) setAnalyzer({ error: (r.body as { error?: string }).error ?? `HTTP ${r.status}` } as Record<string, unknown>);
    }
    void load();
    return () => { cancelled = true; };
  }, [analyzerGuild, msg, call]);

  async function saveAd() {
    if (!adGuild) {
      say(false, "Pick a server first.");
      return;
    }
    if (adText.trim().length === 0) {
      say(false, "Paste the full ad text (multi-line is kept exactly as you paste it).");
      return;
    }
    const r = await call(`/api/admin/guilds/${adGuild}/ad`, {
      method: "POST",
      body: JSON.stringify({ ad: adText }),
    });
    if (r.status === 200) {
      const b = r.body as { version: number; warnings: string[] };
      setAdVersion(b.version);
      say(true, `✓ Ad saved as version ${b.version}${b.warnings.length ? ` — ${b.warnings.join("; ")}` : ""}. Line breaks are preserved.`);
    } else {
      say(false, `✕ Could not save ad: ${errText(r)}`);
    }
  }

  function login() {
    sessionStorage.setItem("admin_token", token);
    void (async () => {
      const m = await call("/api/admin/metrics", undefined, token);
      if (m.status === 0) {
        say(false, `Failed to fetch — API not reachable: ${(m.body as { error?: string }).error ?? "network error"}. Is the API running on http://localhost:8080? Restart with npm run dev:all and check the terminal for ECONNREFUSED / FST_ERR_DUPLICATED_ROUTE.`);
        return;
      }
      if (m.status !== 200) {
        say(false, `Invalid admin token. (${errText(m as { status: number; body: Record<string, unknown> })})`);
        return;
      }
      // success — mirror refresh logic without extra fetch
      setMetrics(m.body as unknown as Metrics);
      const a = await call("/api/admin/audit", undefined, token);
      setAudit((a.body.audit as Array<Record<string, unknown>>) ?? []);
      setAuthed(true);
      say(true, "✓ Signed in.");
    })();
  }

  function say(ok: boolean, text: string) {
    setMsgOk(ok);
    setMsg(text);
  }

  async function act(path: string, body?: unknown) {
    const r = await call(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
    say(r.status === 200, `${r.status === 200 ? "✓ Done" : "✕ Failed"} — ${JSON.stringify(r.body)}`);
    await refresh();
  }

  function parseAmount(raw: string): number | null {
    const n = Number(raw);
    if (!raw.trim() || !Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
      say(false, "Enter a whole number of 1 or more.");
      return null;
    }
    return n;
  }

  function errText(r: { status: number; body: Record<string, unknown> }): string {
    const b = r.body as { error?: unknown; message?: unknown; statusCode?: unknown };
    const detail = b.error ?? b.message;
    if (r.status === 0) return `Failed to fetch — API not reachable: ${typeof detail === "string" && detail.length ? detail : "network error"} — check that npm run dev:all is running and http://localhost:8080/health is up`;
    if (typeof detail === "string" && detail.length > 0) return `${detail} (HTTP ${r.status})`;
    if (r.status === 504 || r.status === 502) return `gateway timeout — the run is still processing, check the LEDGER tab in a moment (HTTP ${r.status})`;
    return `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`;
  }

  async function adjustCredits(guildId: string, name: string, action: "credit" | "debit", rawAmount: string) {
    const amount = parseAmount(rawAmount);
    if (amount === null) return;
    const r = await call(`/api/admin/guilds/${guildId}/credits`, {
      method: "POST",
      body: JSON.stringify({ action, amount, reason: `admin ${action} ${amount}` }),
    });
    if (r.status === 200) {
      const bal = (r.body as { balance?: { remaining: number; granted?: number; allowance: number } }).balance;
      say(true, `${action === "credit" ? "➕ Added" : "➖ Removed"} ${amount} credit(s) ${action === "credit" ? "to" : "from"} "${name}". Now available: ${bal?.remaining ?? "?"} of ${bal?.granted ?? bal?.allowance ?? "?"}.`);
    } else {
      say(false, `✕ Could not ${action}: ${errText(r)}`);
    }
    await refresh();
  }

  async function startPartnerships(guildId: string, rawCount: string) {
    const count = parseAmount(rawCount);
    if (count === null) return;
    say(true, "⏳ Starting partnerships — posting ads both ways…");
    const r = await call(`/api/admin/guilds/${guildId}/partnerships/run`, {
      method: "POST",
      body: JSON.stringify({ count }),
    });
    if (r.status !== 200) {
      say(false, `✕ Could not start: ${errText(r)}`);
      await refresh();
      return;
    }
    for (let i = 0; i < 72; i++) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const s = await call(`/api/admin/guilds/${guildId}/partnerships/run-status`);
      if (s.status !== 200) continue;
      const st = s.body as { status: string; result?: { message: string }; error?: string };
      if (st.status === "done" && st.result) {
        say(true, st.result.message);
        await refresh();
        return;
      }
      if (st.status === "error") {
        say(false, `✕ Run failed: ${st.error ?? "unknown"}`);
        await refresh();
        return;
      }
      if (i > 0 && i % 4 === 0) say(true, `⏳ Still posting ads… (${Math.round((i * 2500) / 1000)}s elapsed)`);
    }
    say(false, "⏱ Run is taking unusually long — check the LEDGER tab for what completed.");
    await refresh();
  }

  async function setTarget(guildId: string, value: string) {
    const amount = Number(value);
    if (!Number.isInteger(amount) || amount < 0) {
      say(false, "Enter a whole number ≥ 0");
      return;
    }
    const r = await call(`/api/admin/guilds/${guildId}/allowance`, {
      method: "POST",
      body: JSON.stringify({ amount, reason: `admin set partnership target ${amount}` }),
    });
    say(
      r.status === 200,
      r.status === 200
        ? `✓ Monthly target set to ${amount}/mo (was ${(r.body as { previous?: number }).previous}).`
        : `✕ ${JSON.stringify(r.body)}`,
    );
    await refresh();
  }

  async function setPlan(guildId: string, planId: string) {
    const r = await call(`/api/admin/guilds/${guildId}/plan`, {
      method: "POST",
      body: JSON.stringify({ planId, reason: `admin set plan to ${planId} via admin panel` }),
    });
    say(
      r.status === 200,
      r.status === 200
        ? `✓ Plan set to ${(r.body as { planName?: string }).planName} (${planId}) — ${(r.body as { allowance?: number }).allowance}/mo, AI ${((r.body as { aiEnabled?: boolean }).aiEnabled ? "enabled" : "disabled")}.`
        : `✕ ${JSON.stringify(r.body)}`,
    );
    await refresh();
  }

  if (!authed) {
    return (
      <main style={{ maxWidth: 420, margin: "5rem auto", padding: "0 1rem" }}>
        <h1>Rukki Admin</h1>
        <p style={{ color: "#8b93ad", marginBottom: "1rem" }}>
          Privileged access console — all actions are audit-logged.
        </p>
        <div className="card">
          <div className="field">
            <label htmlFor="tok">Admin API token</label>
            <input
              id="tok"
              type="password"
              value={token}
              suppressHydrationWarning
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && login()}
            />
          </div>
          <button onClick={login} suppressHydrationWarning>Sign in</button>
          <p className="err">{msg}</p>
        </div>
      </main>
    );
  }

  const t = metrics.totals;
  const filteredGuilds = metrics.guilds.filter((g) =>
    `${g.guildId} ${g.name}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <main style={{ maxWidth: 1180, margin: "2rem auto", padding: "0 1.5rem" }}>
      <header className="row" style={{ justifyContent: "space-between", marginBottom: "1rem" }}>
        <h1>Rukki Admin</h1>
        <div className="row">
          {t.emergencyStop && <span className="err">■ EMERGENCY STOP ACTIVE</span>}
          <button
            onClick={() => {
              sessionStorage.removeItem("admin_token");
              setAuthed(false);
            }}
          >
            Sign out
          </button>
        </div>
      </header>

      <nav className="row" role="tablist" aria-label="Sections" style={{ marginBottom: "1.25rem" }}>
        {(["overview", "guilds", "ad", "ledger", "audit", "danger", "analyzer"] as Tab[]).map((x) => (
          <button key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}
            style={{ background: tab === x ? "#3559e8" : "#171a24" }}>
            {x.toUpperCase()}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 11, color: "#8b93ad" }}>auto-refresh 15s</span>
      </nav>

      {msg && (
        <pre className="card" style={{ color: msgOk ? "#7ee2a8" : "#ff8080", whiteSpace: "pre-wrap" }}>{msg}</pre>
      )}

      {tab === "overview" && (
        <>
          <section className="grid">
            <Kpi title="SERVERS" value={t.guilds} />
            <Kpi title="USERS" value={t.users} />
            <Kpi title="COMPLETED PARTNERSHIPS" value={t.partnershipsCompleted} tone="ok" hint="all-time consumptions" />
            <Kpi title="ADS CREATED" value={t.adsCreated} />
            <Kpi title="QUEUE DEPTH" value={t.queueDepth} tone={t.queueDepth > 50 ? "warn" : undefined} hint={`${t.runningJobs} running`} />
          </section>

          <div className="card" style={{ marginTop: "1rem" }}>
            <h3>Partnership consumption — last 14 days</h3>
            <LineChart data={(metrics.consumptionTrend ?? []).map((d) => ({ label: d.day, value: d.count }))} />
          </div>

          <div className="grid" style={{ marginTop: "1rem" }}>
            <div className="card">
              <h3>Quota usage by server</h3>
              <BarChart
                data={metrics.guilds.slice(0, 6).map((g) => ({ label: g.name.slice(0, 8), value: g.consumed }))}
                color="#4f7cff"
              />
            </div>
            <div className="card">
              <h3>In-flight vs completed</h3>
              <Donut
                segments={[
                  { label: "Completed", value: t.partnershipsCompleted, color: "#37d67a" },
                  { label: "Reserved (in flight)", value: metrics.guilds.reduce((a, g) => a + g.reserved, 0), color: "#ffb84d" },
                  { label: "Remaining allowance", value: metrics.guilds.reduce((a, g) => a + g.remaining, 0), color: "#2b4acb" },
                ]}
              />
            </div>
          </div>
        </>
      )}

      {tab === "guilds" && (
        <>
          <input placeholder="Search guild id or name…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 280, marginBottom: "0.75rem" }} />
          <table className="card">
            <thead>
              <tr>
                <th>Guild</th>
                <th>Status</th>
                <th>Plan</th>
                <th>Credits balance</th>
                <th>Schedule</th>
                <th>Monthly target</th>
                <th>Run partnerships now</th>
                <th>Add / remove credits</th>
                <th>Other</th>
              </tr>
            </thead>
            <tbody>
              {filteredGuilds.map((g) => (
                <tr key={g.guildId}>
                  <td>{g.name}<br /><code style={{ fontSize: 10, color: "#8b93ad" }}>{g.guildId}</code></td>
                  <td>{g.paused ? <span className="warn">paused</span> : <span className="ok">active</span>}</td>
                  <td>
                    <select
                      value={String(g.planId ?? "free")}
                      onChange={(e) => void setPlan(g.guildId, e.target.value)}
                      style={{ padding: "0.3rem 0.4rem", fontSize: 11, background: g.planId === "pro" || g.planId === "max" ? "#1f3a5f" : "#171a24", border: "1px solid #2a2f45", borderRadius: 4, color: g.planId === "pro" || g.planId === "max" ? "#7ee2a8" : "#8b93ad" }}
                      title="Set plan — Pro/Max unlocks AI Analyzer"
                    >
                      <option value="free">Free (5/mo)</option>
                      <option value="basic">Basic (15/mo)</option>
                      <option value="pro">Pro (30/mo + AI)</option>
                      <option value="max">Max (50/mo + AI)</option>
                    </select>
                  </td>
                  <td style={{ fontSize: 12, lineHeight: 1.5 }}>
                    <strong>{g.remaining} left</strong> of {g.granted ?? g.allowance}
                    <br />
                    <span style={{ color: "#8b93ad" }}>
                      used {g.consumed}{g.reserved > 0 ? ` · held ${g.reserved}` : ""}
                      {(g.credited ?? 0) > 0 ? ` · bonus +${g.credited}` : ""} (base {g.allowance})
                    </span>
                  </td>
                  <td style={{ fontSize: 11, lineHeight: 1.4 }}>
                    {(() => {
                      if (!g.nextRunAt) return g.paused ? <span className="warn">paused</span> : "—";
                      try {
                        const tz = g.timezone ?? "UTC";
                        const d = new Date(g.nextRunAt);
                        const local = new Intl.DateTimeFormat("en-GB", {
                          timeZone: tz,
                          month: "2-digit",
                          day: "2-digit",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        }).format(d);
                        const days = g.scheduleDays?.map((n) => ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][n]).join(",") ?? "";
                        return (
                          <>
                            <span title={g.nextRunAt}>{local}</span>
                            <br />
                            <span style={{ color: "#8b93ad", fontSize: 10 }}>{tz}{days ? ` • ${days} ${g.scheduleTime ?? ""}` : ""}{g.scheduleCount ? ` ×${g.scheduleCount}` : ""}</span>
                          </>
                        );
                      } catch {
                        return new Date(g.nextRunAt).toLocaleString();
                      }
                    })()}
                  </td>
                  <td>
                    <form
                      className="row"
                      style={{ gap: 4 }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const input = (e.target as HTMLFormElement).querySelector<HTMLInputElement>("input[name='target']");
                        void setTarget(g.guildId, input?.value ?? "");
                      }}
                    >
                      <input
                        name="target"
                        type="number"
                        min={0}
                        placeholder={`${g.allowance}`}
                        style={{ width: 64, padding: "0.3rem 0.4rem" }}
                        title="Partnerships this server should get per month"
                      />
                      <button type="submit" style={{ padding: "0.3rem 0.6rem", fontSize: 12 }}>Set</button>
                    </form>
                  </td>
                  <td>
                    <form
                      className="row"
                      style={{ gap: 4 }}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const input = (e.target as HTMLFormElement).querySelector<HTMLInputElement>("input[name='runCount']");
                        void startPartnerships(g.guildId, input?.value ?? "");
                      }}
                    >
                      <input
                        name="runCount"
                        type="number"
                        min={1}
                        max={50}
                        placeholder="how many"
                        style={{ width: 74, padding: "0.3rem 0.4rem" }}
                        title="Number of partnerships to run right now (uses credits)"
                      />
                      <button type="submit" style={{ padding: "0.3rem 0.6rem", fontSize: 12, background: "#1f7a3d", borderColor: "#1f7a3d" }}>▶ Start</button>
                    </form>
                  </td>
                  <td>
                    <form
                      className="row"
                      style={{ gap: 4 }}
                      onSubmit={(e) => e.preventDefault()}
                    >
                      <CreditControls guild={g} onApply={adjustCredits} />
                    </form>
                  </td>
                  <td>
                    <div className="row">
                      <button onClick={() => void act(`/api/admin/guilds/${g.guildId}/pause`)}>Pause</button>
                      <button onClick={() => void act(`/api/admin/guilds/${g.guildId}/resume`)}>Resume</button>
                    </div>
                  </td>
                </tr>
              ))}
              {!filteredGuilds.length && <tr><td colSpan={9}>No servers connected yet.</td></tr>}
            </tbody>
          </table>

          <p style={{ color: "#8b93ad", fontSize: 12, margin: "0.5rem 0 0" }}>
            How credits work: each partnership exchange uses <strong>1 credit</strong> — your ad is posted in the
            partner's channel and their ad is posted in yours. “Monthly target” is the base allowance that resets on
            the 1st of every month; <strong>＋ Add</strong> gives bonus credits on top of it, <strong>− Remove</strong>{" "}
            takes capacity away. <strong>▶ Start</strong> immediately creates that many partnerships, posting ads both
            ways until credits run out or partners run out.
          </p>
        </>
      )}

      {tab === "ad" && (
        <div className="card">
          <h3>Paste / edit a server&apos;s ad</h3>
          <p style={{ color: "#8b93ad", fontSize: 12, marginBottom: "0.75rem" }}>
            Paste the whole ad here — <strong>line breaks and formatting are kept exactly</strong> (unlike the Discord
            /rukki ad command, which flattens multi-line text). Must include a discord.gg invite.
          </p>
          <div className="row" style={{ marginBottom: "0.75rem" }}>
            <select
              value={adGuild}
              onChange={(e) => setAdGuild(e.target.value)}
              style={{ minWidth: 280 }}
            >
              <option value="">— choose a server —</option>
              {metrics.guilds.map((g) => (
                <option key={g.guildId} value={g.guildId}>{g.name} ({g.guildId.slice(0, 10)}…)</option>
              ))}
            </select>
            {adVersion !== null && <span style={{ color: "#8b93ad", fontSize: 12 }}>current: v{adVersion}</span>}
            <span style={{ flex: 1 }} />
            <button onClick={() => void saveAd()}>💾 Save ad</button>
          </div>
          <textarea
            value={adText}
            suppressHydrationWarning
            onChange={(e) => setAdText(e.target.value)}
            rows={18}
            placeholder={"ITSUKI CREW\n------------------------------------------\n⋆ Welcome to itsuki crew\n\n⋆ Server info :-\n- Active staff / mod\n...\n\nhttps://discord.gg/your-invite"}
            style={{ width: "100%", minHeight: 320, fontFamily: "monospace", fontSize: 13, whiteSpace: "pre", resize: "vertical" }}
          />
        </div>
      )}

      {tab === "ledger" && (
        <>
          <div className="row" style={{ marginBottom: "0.75rem" }}>
            <select value={ledgerGuild} onChange={(e) => setLedgerGuild(e.target.value)} style={{ minWidth: 280 }}>
              <option value="">— choose a server —</option>
              {metrics.guilds.map((g) => (
                <option key={g.guildId} value={g.guildId}>{g.name} ({g.guildId.slice(0, 10)}…)</option>
              ))}
            </select>
          </div>
          <table className="card">
            <thead>
              <tr><th>When</th><th>What happened</th><th>Change</th><th>Reason</th><th>Related partnership</th></tr>
            </thead>
            <tbody>
              {ledger.map((row) => (
                <tr key={row.id}>
                  <td style={{ fontSize: 11 }}>{row.when.replace("T", " ").slice(0, 19)}</td>
                  <td>{row.label}</td>
                  <td style={{ color: row.direction === "in" ? "#37d67a" : "#ffb84d" }}>
                    {row.direction === "in" ? "+" : "−"}{Math.abs(row.quantity)}
                  </td>
                  <td style={{ fontSize: 11, color: "#8b93ad" }}>{row.reason ?? "—"}</td>
                  <td style={{ fontSize: 10 }}><code>{row.partnershipId ?? "—"}</code></td>
                </tr>
              ))}
              {!ledgerGuild && <tr><td colSpan={5}>Pick a server above to see its credit history.</td></tr>}
              {ledgerGuild && !ledger.length && <tr><td colSpan={5}>No credit activity yet for this server.</td></tr>}
            </tbody>
          </table>
        </>
      )}

      {tab === "audit" && (
        <table className="card">
          <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Request</th></tr></thead>
          <tbody>
            {audit.map((a, i) => (
              <tr key={i}>
                <td style={{ fontSize: 11 }}>{String(a.createdAt ?? "").replace("T", " ").slice(0, 19)}</td>
                <td>{String(a.actorAdminId)}</td>
                <td>{String(a.action)}</td>
                <td>{String(a.targetType)}/{String(a.targetId)}</td>
                <td style={{ fontSize: 10, color: "#8b93ad" }}>{String(a.requestId).slice(0, 24)}</td>
              </tr>
            ))}
            {!audit.length && <tr><td colSpan={5}>No audit entries yet.</td></tr>}
          </tbody>
        </table>
      )}

      {tab === "danger" && (
        <>
          <div className="card err" style={{ borderColor: "#ff6b6b" }}>
            <h3>Emergency stop</h3>
            <p style={{ marginBottom: "0.75rem" }}>
              Immediately halts new partnership matching platform-wide. In-flight deliveries finish; nothing new is scheduled.
            </p>
            <div className="row">
              <button onClick={() => void act("/api/admin/emergency/stop-all", { enabled: true })} style={{ background: "#c0392b", borderColor: "#c0392b" }}>
                ■ STOP ALL MATCHING
              </button>
              <button onClick={() => void act("/api/admin/emergency/stop-all", { enabled: false })} style={{ background: "#1f7a3d", borderColor: "#1f7a3d" }}>
                ▶ Resume all
              </button>
              <span className="warn">{t.emergencyStop ? "CURRENTLY STOPPED" : "running normally"}</span>
            </div>
          </div>

          <div className="card" style={{ marginTop: "1rem", borderColor: "#ffb84d" }}>
            <h3>Reset partnership data</h3>
            <p style={{ marginBottom: "0.75rem" }}>
              Wipes the usage ledger: <strong>Completed partnerships goes back to 0</strong> and every server gets its
              full limit back (bonus credits are also cleared). Servers, users, and ads are kept.
            </p>
            <div className="row">
              <button
                style={{ background: "#a06a00", borderColor: "#a06a00" }}
                onClick={() => {
                  if (window.confirm("Reset all partnership counters and usage limits? Servers, users, and ads are kept.")) {
                    void act("/api/admin/reset/partnerships", {}).then(() =>
                      say(true, "✓ Partnership counters reset to 0 — all servers have fresh limits. Servers, users, and ads untouched."),
                    );
                  }
                }}
              >
                ⟲ Reset completed partnerships &amp; limits
              </button>
            </div>
          </div>
        </>
      )}

      {tab === "analyzer" && (
        <div className="card">
          <h2>AI Analyzer — Know What Your Server Needs Next.</h2>
          <p style={{ color: "#8b93ad", fontSize: 12, marginBottom: "0.75rem" }}>Evidence-based recommendations. Pro/Max only. Data stays privacy-conscious with configurable retention.</p>
          <div className="row" style={{ marginBottom: "0.75rem" }}>
            <select value={analyzerGuild} onChange={(e) => setAnalyzerGuild(e.target.value)} style={{ minWidth: 280 }}>
              <option value="">— choose a server —</option>
              {metrics.guilds.map((g) => (
                <option key={g.guildId} value={g.guildId}>{g.name} ({g.planId ?? "free"})</option>
              ))}
            </select>
            <button onClick={async () => {
              if (!analyzerGuild) return say(false, "Pick a server first.");
              const r = await call(`/api/guilds/${analyzerGuild}/analyzer/refresh`, { method: "POST", body: JSON.stringify({ periodDays: 30 }) });
              say(r.status===200, r.status===200 ? `✓ Analysis refreshed: ${JSON.stringify((r.body as { run?: { state: string } }).run?.state)}` : `✕ ${JSON.stringify(r.body)}`);
            }}>🔄 Refresh Analysis</button>
          </div>
          {!analyzerGuild && <p style={{ color: "#8b93ad" }}>Pick a server to view Community Health, Activity Trend, Engagement, Events, Topics, Best Times, and Recommendations.</p>}
          {analyzerGuild && !analyzer && <p>Loading…</p>}
          {analyzer && (analyzer as { error?: string }).error && <pre className="err" style={{ whiteSpace: "pre-wrap" }}>{String((analyzer as { error: string }).error)}</pre>}
          {analyzer && (analyzer as { run?: Record<string, unknown> }).run && (() => {
            const a = analyzer as { run: { health: { health: string; score: number; factors: string[] }; activityTrend: { trend: string; changePercent: number; evidence: string[] }; dataQuality: string; periodDays: number }; recommendations?: Array<{ title: string; recommendation: string; reason: string; confidence: number }> };
            const run = a.run;
            const recs = a.recommendations ?? [];
            return (
              <>
                <div className="grid" style={{ marginTop: "0.75rem" }}>
                  <div className="card"><h4>Community Health</h4><p style={{ fontSize: 18, fontWeight: 700 }}>{run.health.health} ({run.health.score}/100)</p><small style={{ color: "#8b93ad" }}>{run.health.factors.join(", ")}</small></div>
                  <div className="card"><h4>Activity Trend</h4><p style={{ fontSize: 16 }}>{run.activityTrend.trend} {run.activityTrend.changePercent}%</p><small style={{ color: "#8b93ad" }}>{run.activityTrend.evidence.join("; ")}</small></div>
                  <div className="card"><h4>Data Quality</h4><p>{run.dataQuality} — {run.periodDays}d</p></div>
                </div>
                <div className="card" style={{ marginTop: "0.75rem" }}>
                  <h4>Recommended Actions</h4>
                  {recs.length ? recs.map((r, i) => (
                    <div key={i} style={{ borderLeft: "3px solid #3559e8", paddingLeft: "0.75rem", marginBottom: "0.75rem" }}>
                      <strong>{i + 1}. {r.title}</strong> ({Math.round(r.confidence * 100)}%)<br />
                      <span style={{ color: "#8b93ad", fontSize: 12 }}>What: {r.recommendation}<br />Why: {r.reason}</span>
                    </div>
                  )) : <p style={{ color: "#8b93ad" }}>No recommendations — not enough data. Need ≥7d, reliable ≥30d.</p>}
                </div>
                <p style={{ color: "#8b93ad", fontSize: 10, marginTop: "0.5rem" }}>Transparency: What happened? Why does Rukki think it matters? What evidence? Period: {run.periodDays}d. No auto-actions — decision-support only.</p>
              </>
            );
          })()}
        </div>
      )}
    </main>
  );
}

function CreditControls({
  guild,
  onApply,
}: {
  guild: Metrics["guilds"][number];
  onApply: (guildId: string, name: string, action: "credit" | "debit", amount: string) => Promise<void>;
}) {
  return (
    <>
      <input
        type="number"
        min={1}
        placeholder="qty"
        style={{ width: 60, padding: "0.3rem 0.4rem" }}
        title="How many credits"
      />
      <button
        type="button"
        title={`Add credits to ${guild.name}`}
        style={{ padding: "0.3rem 0.55rem", fontSize: 12, background: "#1f7a3d", borderColor: "#1f7a3d", marginLeft: 4 }}
        onClick={(e) => {
          const wrap = (e.target as HTMLElement).closest("form") as HTMLFormElement;
          const input = wrap.querySelector<HTMLInputElement>("input[type='number']");
          void onApply(guild.guildId, guild.name, "credit", input?.value ?? "");
        }}
      >
        ＋ Add
      </button>
      <button
        type="button"
        title={`Remove credits from ${guild.name}`}
        style={{ padding: "0.3rem 0.55rem", fontSize: 12, background: "#8c2f2f", borderColor: "#8c2f2f", marginLeft: 4 }}
        onClick={(e) => {
          const wrap = (e.target as HTMLElement).closest("form") as HTMLFormElement;
          const input = wrap.querySelector<HTMLInputElement>("input[type='number']");
          void onApply(guild.guildId, guild.name, "debit", input?.value ?? "");
        }}
      >
        − Remove
      </button>
    </>
  );
}
