import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { usePlugin, type Plugin } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { SessionsIpc } from "./contract"
import { DEFAULT_MODE } from "../core/mode"
import type { SessionSummary } from "../core/types"

const shell: Record<string, string> = {
  display: "flex",
  "flex-direction": "column",
  height: "100%",
  "min-height": "0",
  "font-size": "12px",
  "box-sizing": "border-box",
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function when(ms: number): string {
  try {
    return new Date(ms).toLocaleString()
  } catch {
    return ""
  }
}

export function SessionsView() {
  const ctx = usePlugin<typeof definition>()
  const ipc = ctx.main(SessionsIpc)

  const [items, setItems] = createSignal<SessionSummary[]>([])
  const [query, setQuery] = createSignal("")
  const [sourceFilter, setSourceFilter] = createSignal<"all" | "claude" | "opencode">("all")
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal("")
  const [joining, setJoining] = createSignal<string | null>(null)

  const refresh = async () => {
    setLoading(true)
    try {
      // Effect Schema.Array decodes to a readonly array; Solid wants a mutable one.
      setItems([...(await ipc.list({ signal: ctx.signal }))])
      setError("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }

  onMount(() => void refresh())
  onCleanup(ipc.on("changed", () => void refresh()))

  // Subagent rows hang under their parent instead of flooding the list.
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({})

  const toggle = (id: string) =>
    setExpanded((current) => ({ ...current, [id]: !current[id] }))

  const matches = (session: SessionSummary, q: string) =>
    !q ||
    `${session.title} ${session.directory} ${session.project} ${session.source}`
      .toLowerCase()
      .includes(q)

  const groups = createMemo(() => {
    const q = query().trim().toLowerCase()
    const filtered =
      sourceFilter() === "all"
        ? items()
        : items().filter((item) => item.source === sourceFilter())
    const all = [...filtered]
    const childrenByParent = new Map<string, SessionSummary[]>()
    for (const item of all) {
      if (item.kind !== "subagent" || !item.parentSessionId) continue
      const parentId = `${item.source}:${item.parentSessionId}`
      const bucket = childrenByParent.get(parentId) ?? []
      bucket.push(item)
      childrenByParent.set(parentId, bucket)
    }

    const mains = all
      .filter((item) => item.kind === "main")
      .map((main) => {
        const kids = (childrenByParent.get(main.id) ?? []).sort(
          (a, b) => b.updatedAt - a.updatedAt,
        )
        return { main, kids }
      })
      .filter(({ main, kids }) => matches(main, q) || kids.some((kid) => matches(kid, q)))
      .sort((a, b) => b.main.updatedAt - a.main.updatedAt)

    // A search that matches only children still reveals them: force-open.
    return mains
      .map(({ main, kids }) => {
        const shown = q ? kids.filter((kid) => matches(kid, q)) : kids
        const forced = q ? !matches(main, q) && shown.length > 0 : false
        return { main, kids: shown, open: forced || !!expanded()[main.id] }
      })
      .slice(0, 300)
  })

  const join = async (session: SessionSummary) => {
    if (joining()) return
    setJoining(session.id)
    setError("")
    try {
      const current = ctx.sessions.current()
      const mode = current
        ? (ctx.stores.modes.value.byId[current.id] ?? DEFAULT_MODE)
        : DEFAULT_MODE
      const id = await ipc.join(
        { id: session.id, mode },
        { signal: ctx.signal },
      )
      // The freshly opened session starts in the same mode as this one.
      ctx.stores.modes.set({
        byId: { ...ctx.stores.modes.value.byId, [id]: mode },
      })
      // The desktop app's own server is "sidecar".
      ctx.tabs.open({ server: "sidecar", id }, { focus: true })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setJoining(null)
    }
  }

  return (
    <div style={shell}>
      <div style={{ display: "flex", gap: "6px", padding: "8px" }}>
        <input
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          placeholder={ctx.t("search.placeholder")}
          style={{
            flex: "1",
            "min-width": "0",
            padding: "6px 8px",
            "font-size": "12px",
            border: "1px solid rgba(127,127,127,.35)",
            "border-radius": "6px",
            background: "transparent",
            color: "inherit",
          }}
        />
        <button
          onClick={() => void refresh()}
          style={{
            padding: "6px 10px",
            "font-size": "12px",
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

      <div style={{ display: "flex", gap: "4px", padding: "0 8px 8px" }}>
        <For each={["all", "claude", "opencode"] as const}>
          {(value) => (
            <button
              type="button"
              onClick={() => setSourceFilter(value)}
              style={{
                padding: "3px 9px",
                "font-size": "11px",
                border:
                  sourceFilter() === value
                    ? "1px solid rgba(127,127,127,.6)"
                    : "1px solid rgba(127,127,127,.25)",
                "border-radius": "999px",
                background:
                  sourceFilter() === value ? "rgba(127,127,127,.18)" : "transparent",
                color: "inherit",
                cursor: "pointer",
                opacity: sourceFilter() === value ? "1" : "0.7",
              }}
            >
              {value === "all"
                ? ctx.t("filter.all")
                : value === "claude"
                  ? ctx.t("source.claude")
                  : ctx.t("source.opencode")}
            </button>
          )}
        </For>
      </div>

      <Show when={error()}>
        <div style={{ padding: "4px 10px", color: "#f87171", "word-break": "break-word" }}>
          {error()}
        </div>
      </Show>
      <Show when={loading()}>
        <div style={{ padding: "4px 10px", opacity: "0.6" }}>{ctx.t("loading")}</div>
      </Show>
      <div style={{ padding: "2px 10px 6px", opacity: "0.55", "font-size": "11px" }}>
        {items().length} {ctx.t("count.label")}
      </div>

      <div style={{ flex: "1", "min-height": "0", overflow: "auto" }}>
        <Show when={!loading() && groups().length === 0}>
          <div style={{ padding: "10px", opacity: "0.6" }}>{ctx.t("empty")}</div>
        </Show>
        <For each={groups()}>
          {({ main, kids, open }) => (
            <div>
              <div style={{ display: "flex", "align-items": "stretch" }}>
                <Show when={kids.length > 0}>
                  <button
                    type="button"
                    onClick={() => toggle(main.id)}
                    title={`${kids.length} ${ctx.t("subagents.label")}`}
                    style={{
                      width: "34px",
                      border: "none",
                      "border-bottom": "1px solid rgba(127,127,127,.15)",
                      background: "transparent",
                      color: "inherit",
                      cursor: "pointer",
                      "font-size": "10px",
                      opacity: "0.7",
                    }}
                  >
                    {open ? "▾" : "▸"}
                    <div>{kids.length}</div>
                  </button>
                </Show>
                <button
                  type="button"
                  disabled={joining() !== null}
                  onClick={() => void join(main)}
                  title={`${main.directory}\n${main.path}`}
                  style={{
                    display: "block",
                    flex: "1",
                    "min-width": "0",
                    "text-align": "left",
                    padding: "8px 10px",
                    "box-sizing": "border-box",
                    border: "none",
                    "border-bottom": "1px solid rgba(127,127,127,.15)",
                    background: "transparent",
                    color: "inherit",
                    cursor: joining() ? "progress" : "pointer",
                    opacity: joining() && joining() !== main.id ? "0.45" : "1",
                  }}
                >
                  <div style={{ "font-weight": "600", "word-break": "break-word" }}>
                    {main.title}
                  </div>
                  <div
                    style={{
                      "font-size": "11px",
                      opacity: "0.65",
                      "white-space": "nowrap",
                      overflow: "hidden",
                      "text-overflow": "ellipsis",
                      "margin-top": "2px",
                    }}
                  >
                    {main.directory}
                  </div>
                  <div style={{ "font-size": "10px", opacity: "0.5", "margin-top": "3px" }}>
                    {when(main.updatedAt)} · {main.source} · {main.status}
                    <Show when={main.size > 0}> · {size(main.size)}</Show>
                    {joining() === main.id ? ` · ${ctx.t("joining")}` : ""}
                  </div>
                </button>
              </div>

              <Show when={open}>
                <For each={kids}>
                  {(kid) => (
                    <button
                      type="button"
                      disabled={joining() !== null}
                      onClick={() => void join(kid)}
                      title={`${kid.directory}\n${kid.path}`}
                      style={{
                        display: "block",
                        width: "100%",
                        "text-align": "left",
                        padding: "6px 10px 6px 44px",
                        "box-sizing": "border-box",
                        border: "none",
                        "border-bottom": "1px solid rgba(127,127,127,.08)",
                        background: "rgba(127,127,127,.04)",
                        color: "inherit",
                        cursor: joining() ? "progress" : "pointer",
                        opacity: joining() && joining() !== kid.id ? "0.45" : "0.9",
                      }}
                    >
                      <div style={{ "font-size": "11px", "word-break": "break-word" }}>
                        ⤷ {kid.title}
                      </div>
                      <div style={{ "font-size": "10px", opacity: "0.5", "margin-top": "2px" }}>
                        {when(kid.updatedAt)}
                        <Show when={kid.size > 0}> · {size(kid.size)}</Show>
                        {joining() === kid.id ? ` · ${ctx.t("joining")}` : ""}
                      </div>
                    </button>
                  )}
                </For>
              </Show>
            </div>
          )}
        </For>
      </div>

      <div
        style={{
          padding: "8px 10px",
          "font-size": "10px",
          "line-height": "1.4",
          opacity: "0.55",
          "border-top": "1px solid rgba(127,127,127,.15)",
        }}
      >
        {ctx.t("hint")}
      </div>
    </div>
  )
}
