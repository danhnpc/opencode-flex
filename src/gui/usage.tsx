import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type {
  SessionStatsInfo,
  SessionStatsModelUsage,
  TokenUsageInfo,
} from "@opencode/client"
import type { definition } from "./definition"

const shell: Record<string, string> = {
  display: "flex",
  "flex-direction": "column",
  height: "100%",
  "min-height": "0",
  "font-size": "12px",
  "box-sizing": "border-box",
}

type Range = "today" | "7d" | "30d"

const RANGES: { id: Range; days: number }[] = [
  { id: "today", days: 0 },
  { id: "7d", days: 6 },
  { id: "30d", days: 29 },
]

function dayStart(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
}

function fmtUSD(n: number): string {
  if (!Number.isFinite(n)) return "—"
  if (n === 0) return "$0.00"
  if (n >= 100) return "$" + n.toFixed(0)
  if (n >= 1) return "$" + n.toFixed(2)
  if (n >= 0.01) return "$" + n.toFixed(4)
  return "$" + n.toExponential(2)
}

function fmtTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1e6) return (n / 1e3).toFixed(n < 10e3 ? 1 : 0) + "k"
  if (n < 1e9) return (n / 1e6).toFixed(n < 10e6 ? 1 : 0) + "M"
  return (n / 1e9).toFixed(2) + "B"
}

function fmtCount(n: number): string {
  return n.toLocaleString()
}

function mainTokens(t: TokenUsageInfo): number {
  return t.input + t.output + t.reasoning
}

const muted: Record<string, string> = {
  opacity: "0.55",
  "font-size": "10px",
}

export function UsageView() {
  const ctx = usePlugin<typeof definition>()
  const client = ctx.client

  const [range, setRange] = createSignal<Range>("today")
  const [stats, setStats] = createSignal<SessionStatsInfo | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal("")

  const timezone = () => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
    } catch {
      return "UTC"
    }
  }

  const refresh = async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true)
    try {
      const now = new Date()
      const cfg = RANGES.find((r) => r.id === range()) ?? RANGES[0]
      const from = dayStart(now) - cfg.days * 86400000
      const data = await client.experimental.session.stats(
        { from, to: now.getTime(), timezone: timezone() },
        { signal: ctx.signal },
      )
      setStats(data)
      setError("")
    } catch (cause) {
      if (ctx.signal.aborted) return
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (!opts?.silent) setLoading(false)
    }
  }

  let debounce: ReturnType<typeof setTimeout> | undefined
  const scheduleRefresh = () => {
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = undefined
      void refresh({ silent: true })
    }, 1200)
  }

  onMount(() => {
    void refresh()

    const ac = new AbortController()
    const stop = () => ac.abort()
    ctx.signal.addEventListener("abort", stop, { once: true })

    // Live refresh: OpenCode emits a usage event when a step records tokens.
    void (async () => {
      while (!ac.signal.aborted) {
        try {
          const stream = client.event.subscribe({
            types: ["session.step.ended", "session.usage.updated"],
            signal: ac.signal,
          })
          for await (const _ of stream) scheduleRefresh()
          return
        } catch {
          await new Promise((r) => setTimeout(r, 5000))
        }
      }
    })()

    const interval = setInterval(() => void refresh({ silent: true }), 15000)

    onCleanup(() => {
      ac.abort()
      ctx.signal.removeEventListener("abort", stop)
      clearInterval(interval)
      if (debounce) clearTimeout(debounce)
    })
  })

  const models = createMemo(() => {
    const m = stats()?.models ?? []
    return [...m].sort((a, b) => b.cost - a.cost)
  })

  const activity = createMemo(() => {
    const a = stats()?.activity ?? []
    return [...a].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0))
  })

  const maxSteps = createMemo(() =>
    Math.max(1, ...activity().map((d) => d.steps)),
  )

  const cardStyle: Record<string, string> = {
    flex: "1",
    "min-width": "0",
    padding: "8px 10px",
    border: "1px solid rgba(127,127,127,.2)",
    "border-radius": "8px",
    "box-sizing": "border-box",
  }

  const pill = (active: boolean): Record<string, string> => ({
    padding: "4px 10px",
    "font-size": "11px",
    border: "1px solid rgba(127,127,127,.35)",
    "border-radius": "999px",
    background: active ? "rgba(127,127,127,.25)" : "transparent",
    color: "inherit",
    cursor: "pointer",
    "font-weight": active ? "600" : "400",
  })

  return (
    <div style={shell}>
      <div style={{ display: "flex", gap: "6px", padding: "8px", "align-items": "center" }}>
        <For each={RANGES}>
          {(r) => (
            <button onClick={() => setRange(r.id)} style={pill(range() === r.id)}>
              {ctx.t(`usage.${r.id}`)}
            </button>
          )}
        </For>
        <div style={{ flex: "1" }} />
        <button
          onClick={() => void refresh()}
          style={{
            padding: "4px 10px",
            "font-size": "11px",
            border: "1px solid rgba(127,127,127,.35)",
            "border-radius": "6px",
            background: "transparent",
            color: "inherit",
            cursor: "pointer",
          }}
        >
          {ctx.t("refresh")}
        </button>
      </div>

      <Show when={error()}>
        <div style={{ padding: "4px 10px", color: "#f87171", "word-break": "break-word" }}>
          {error()}
        </div>
      </Show>

      <Show when={loading() && !stats()}>
        <div style={{ padding: "4px 10px", opacity: "0.6" }}>{ctx.t("usage.loading")}</div>
      </Show>

      <div style={{ flex: "1", "min-height": "0", overflow: "auto", padding: "0 8px 8px" }}>
        <Show
          when={stats()}
          fallback={
            <div style={{ padding: "10px", opacity: "0.6" }}>{ctx.t("usage.empty")}</div>
          }
        >
          {(s) => {
            const t = s().tokens
            const cache = t.cache
            const total = mainTokens(t)
            const empty =
              s().cost === 0 && total === 0 && models().length === 0

            return (
              <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
                  <div style={cardStyle}>
                    <div style={muted}>{ctx.t("usage.cost")}</div>
                    <div style={{ "font-size": "18px", "font-weight": "700", "margin-top": "2px" }}>
                      {fmtUSD(s().cost)}
                    </div>
                  </div>
                  <div style={cardStyle}>
                    <div style={muted}>{ctx.t("usage.tokens")}</div>
                    <div style={{ "font-size": "18px", "font-weight": "700", "margin-top": "2px" }}>
                      {fmtTokens(total)}
                    </div>
                    <div style={muted}>
                      {ctx.t("usage.in")} {fmtTokens(t.input)} · {ctx.t("usage.out")}{" "}
                      {fmtTokens(t.output)}
                      {t.reasoning > 0 ? ` · ${ctx.t("usage.reasoning")} ${fmtTokens(t.reasoning)}` : ""}
                    </div>
                  </div>
                  <div style={cardStyle}>
                    <div style={muted}>{ctx.t("usage.cache")}</div>
                    <div style={{ "font-size": "14px", "font-weight": "600", "margin-top": "2px" }}>
                      {fmtTokens(cache.read + cache.write)}
                    </div>
                    <div style={muted}>
                      {ctx.t("usage.cacheRead")} {fmtTokens(cache.read)} ·{" "}
                      {ctx.t("usage.cacheWrite")} {fmtTokens(cache.write)}
                    </div>
                  </div>
                  <div style={cardStyle}>
                    <div style={muted}>{ctx.t("usage.activity")}</div>
                    <div style={{ "font-size": "14px", "font-weight": "600", "margin-top": "2px" }}>
                      {fmtCount(s().activeDays)} {ctx.t("usage.activeDays")}
                      {s().streak > 1 ? ` · ${fmtCount(s().streak)} ${ctx.t("usage.streak")}` : ""}
                    </div>
                    <div style={muted}>
                      {fmtCount(s().prompts)} {ctx.t("usage.prompts")} ·{" "}
                      {fmtCount(s().steps)} {ctx.t("usage.steps")}
                    </div>
                  </div>
                </div>

                <Show when={activity().length > 0}>
                  <div style={{ padding: "2px 2px 0" }}>
                    <div style={muted}>{ctx.t("usage.chart")}</div>
                    <div
                      style={{
                        display: "flex",
                        gap: "2px",
                        "align-items": "flex-end",
                        height: "64px",
                        "margin-top": "4px",
                      }}
                    >
                      <For each={activity()}>
                        {(d) => (
                          <div
                            title={`${d.date} · ${fmtCount(d.steps)} ${ctx.t("usage.steps")}`}
                            style={{
                              flex: "1",
                              "min-width": "0",
                              height: `${Math.max(4, (d.steps / maxSteps()) * 100)}%`,
                              "border-radius": "2px 2px 0 0",
                              background:
                                d.steps === 0 ? "rgba(127,127,127,.2)" : "rgba(99,102,241,.6)",
                            }}
                          />
                        )}
                      </For>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        gap: "2px",
                        "font-size": "9px",
                        opacity: "0.5",
                        "margin-top": "2px",
                      }}
                    >
                      <For each={activity()}>
                        {(d) => (
                          <div
                            style={{
                              flex: "1",
                              "min-width": "0",
                              overflow: "hidden",
                              "text-overflow": "clip",
                            }}
                          >
                            {activity().length <= 14 ||
                            activity().indexOf(d) % 5 === 0
                              ? d.date.slice(5)
                              : ""}
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>

                <div>
                  <div
                    style={{
                      ...muted,
                      padding: "4px 2px 2px",
                      "text-transform": "uppercase",
                      "letter-spacing": "0.04em",
                    }}
                  >
                    {ctx.t("usage.models")}
                  </div>
                  <Show when={models().length > 0} fallback={<div style={muted}>{ctx.t("usage.models.empty")}</div>}>
                    <div style={{ display: "flex", "flex-direction": "column" }}>
                      <For each={models()}>
                        {(m: SessionStatsModelUsage) => (
                          <div
                            style={{
                              display: "flex",
                              "align-items": "center",
                              gap: "8px",
                              padding: "7px 2px",
                              "border-bottom": "1px solid rgba(127,127,127,.12)",
                            }}
                          >
                            <div style={{ flex: "1", "min-width": "0" }}>
                              <div style={{ "font-weight": "600", "word-break": "break-word" }}>
                                {m.model.id}
                              </div>
                              <div style={muted}>{m.model.providerID}</div>
                            </div>
                            <div style={{ "text-align": "right", "flex-shrink": "0" }}>
                              <div style={{ "font-weight": "600" }}>{fmtUSD(m.cost)}</div>
                              <div style={muted}>{fmtTokens(mainTokens(m.tokens))} tok</div>
                            </div>
                            <div style={{ "text-align": "right", "flex-shrink": "0", width: "64px" }}>
                              <div style={{ "font-weight": "600" }}>{fmtCount(m.steps)}</div>
                              <div style={muted}>{ctx.t("usage.steps")}</div>
                            </div>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>

                <Show when={empty}>
                  <div style={{ padding: "10px", opacity: "0.6" }}>{ctx.t("usage.empty")}</div>
                </Show>
              </div>
            )
          }}
        </Show>
      </div>
    </div>
  )
}
