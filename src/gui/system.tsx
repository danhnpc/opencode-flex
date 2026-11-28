import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import type { definition } from "./definition"
import { SystemIpc } from "./contract"

type Metrics = {
  cpuPercent: number
  cpuCores: number[]
  usedMemory: number
  totalMemory: number
  sampledAt: number
}

const shell: Record<string, string> = {
  display: "flex",
  "flex-direction": "column",
  height: "100%",
  "min-height": "0",
  padding: "10px",
  "box-sizing": "border-box",
  "font-size": "12px",
}

const card: Record<string, string> = {
  padding: "12px",
  border: "1px solid rgba(127,127,127,.2)",
  "border-radius": "10px",
  "box-sizing": "border-box",
}

function percent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

function gib(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

export function SystemView() {
  const ctx = usePlugin<typeof definition>()
  const ipc = ctx.main(SystemIpc)
  const [metrics, setMetrics] = createSignal<Metrics>()
  const [cpuHistory, setCpuHistory] = createSignal<number[]>([])
  const [memoryHistory, setMemoryHistory] = createSignal<number[]>([])
  const [error, setError] = createSignal("")

  let disposed = false
  let reading = false

  const refresh = async () => {
    if (reading || disposed) return
    reading = true
    try {
      const next = await ipc.read({ signal: ctx.signal })
      if (disposed) return
      setMetrics({ ...next, cpuCores: [...next.cpuCores] })
      setCpuHistory((history) => [...history.slice(-29), next.cpuPercent])
      setMemoryHistory((history) => [
        ...history.slice(-29),
        percent((next.usedMemory / next.totalMemory) * 100),
      ])
      setError("")
    } catch (cause) {
      if (!disposed && !ctx.signal.aborted) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      reading = false
    }
  }

  onMount(() => {
    void refresh()
    const interval = setInterval(() => void refresh(), 1000)
    onCleanup(() => {
      disposed = true
      clearInterval(interval)
    })
  })

  const metricCard = (
    title: string,
    value: () => number,
    detail: () => string,
    history: () => number[],
    color: string,
  ) => (
    <div style={card}>
      <div style={{ display: "flex", "align-items": "baseline", gap: "6px" }}>
        <div style={{ flex: "1", opacity: "0.65" }}>{title}</div>
        <strong style={{ "font-size": "21px", "font-variant-numeric": "tabular-nums" }}>
          {Math.round(value())}%
        </strong>
      </div>
      <div
        style={{
          height: "6px",
          overflow: "hidden",
          "border-radius": "999px",
          background: "rgba(127,127,127,.16)",
          "margin-top": "9px",
        }}
      >
        <div
          style={{
            width: `${percent(value())}%`,
            height: "100%",
            transition: "width .35s ease",
            "border-radius": "inherit",
            background: color,
          }}
        />
      </div>
      <div style={{ "font-size": "10px", opacity: "0.55", "margin-top": "7px" }}>
        {detail()}
      </div>
      <div
        aria-label={`${title} history`}
        style={{
          display: "flex",
          "align-items": "flex-end",
          gap: "2px",
          height: "26px",
          "margin-top": "10px",
        }}
      >
        <For each={history()}>
          {(sample) => (
            <div
              style={{
                flex: "1",
                "min-width": "2px",
                height: `${Math.max(5, (sample / 100) * 100)}%`,
                "border-radius": "2px 2px 0 0",
                background: color,
                opacity: "0.65",
              }}
            />
          )}
        </For>
      </div>
    </div>
  )

  return (
    <div style={shell}>
      <div style={{ display: "flex", "align-items": "center", padding: "2px 2px 10px" }}>
        <strong style={{ "font-size": "13px" }}>{ctx.t("system.title")}</strong>
        <div style={{ flex: "1" }} />
        <button
          type="button"
          onClick={() => void refresh()}
          style={{
            padding: "4px 9px",
            border: "1px solid rgba(127,127,127,.3)",
            "border-radius": "6px",
            background: "transparent",
            color: "inherit",
            cursor: "pointer",
            "font-size": "11px",
          }}
        >
          {ctx.t("refresh")}
        </button>
      </div>

      <Show when={error()}>
        <div style={{ ...card, color: "#f87171", "margin-bottom": "8px" }}>{error()}</div>
      </Show>

      <Show when={metrics()} fallback={<div style={{ opacity: "0.6", padding: "8px 2px" }}>{ctx.t("system.loading")}</div>}>
        {(current) => (
          <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
            {metricCard(
              ctx.t("system.cpu"),
              () => current().cpuPercent,
              () => ctx.t("system.cpu.detail"),
              cpuHistory,
              "#60a5fa",
            )}
            <div style={{ ...card, padding: "10px 12px" }}>
              <div style={{ display: "flex", "align-items": "baseline", gap: "5px", "margin-bottom": "8px" }}>
                <strong>{current().cpuCores.length}</strong>
                <span style={{ opacity: "0.65" }}>{ctx.t("system.logicalProcessors")}</span>
              </div>
              <div
                style={{
                  display: "grid",
                  "grid-template-columns": "repeat(2, minmax(0, 1fr))",
                  gap: "6px",
                  "max-height": "190px",
                  overflow: "auto",
                  "padding-right": "2px",
                }}
              >
                <For each={current().cpuCores}>
                  {(load, index) => (
                    <div
                      style={{
                        display: "flex",
                        "align-items": "center",
                        gap: "6px",
                        padding: "5px 6px",
                        border: "1px solid rgba(127,127,127,.14)",
                        "border-radius": "6px",
                        "font-size": "10px",
                      }}
                    >
                      <span style={{ opacity: "0.6", "white-space": "nowrap" }}>
                        {ctx.t("system.core")} {index() + 1}
                      </span>
                      <div
                        style={{
                          flex: "1",
                          height: "4px",
                          overflow: "hidden",
                          "border-radius": "999px",
                          background: "rgba(127,127,127,.16)",
                        }}
                      >
                        <div
                          style={{
                            width: `${percent(load)}%`,
                            height: "100%",
                            background: "#60a5fa",
                          }}
                        />
                      </div>
                      <strong style={{ "font-variant-numeric": "tabular-nums", width: "27px", "text-align": "right" }}>
                        {Math.round(load)}%
                      </strong>
                    </div>
                  )}
                </For>
              </div>
            </div>
            {metricCard(
              ctx.t("system.memory"),
              () => (current().usedMemory / current().totalMemory) * 100,
              () => `${gib(current().usedMemory)} ${ctx.t("system.of")} ${gib(current().totalMemory)}`,
              memoryHistory,
              "#a78bfa",
            )}
            <div style={{ padding: "2px", "font-size": "10px", opacity: "0.5" }}>
              {ctx.t("system.updated")} {new Date(current().sampledAt).toLocaleTimeString()}
            </div>
          </div>
        )}
      </Show>
    </div>
  )
}
