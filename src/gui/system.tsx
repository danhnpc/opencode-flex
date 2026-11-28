import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js"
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

type ProcRow = {
  pid: number
  name: string
  cpuPercent: number
  memoryBytes: number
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

function ram(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} G`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} M`
}

export function SystemView() {
  const ctx = usePlugin<typeof definition>()
  const ipc = ctx.main(SystemIpc)
  const [metrics, setMetrics] = createSignal<Metrics>()
  const [cpuHistory, setCpuHistory] = createSignal<number[]>([])
  const [memoryHistory, setMemoryHistory] = createSignal<number[]>([])
  const [error, setError] = createSignal("")

  // Per-process list is opt-in: collapsed by default, sampled only while open.
  const [procsOpen, setProcsOpen] = createSignal(false)
  const [processes, setProcesses] = createSignal<ProcRow[]>([])
  const [procTotalMemory, setProcTotalMemory] = createSignal(0)
  const [procError, setProcError] = createSignal("")
  const [procSort, setProcSort] = createSignal<"ram" | "cpu">("ram")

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

  let procBusy = false
  let procTimer: ReturnType<typeof setInterval> | undefined

  const refreshProcs = async () => {
    if (procBusy || disposed) return
    procBusy = true
    try {
      const next = await ipc.processes({ signal: ctx.signal })
      if (disposed) return
      setProcesses(next.processes.map((proc) => ({ ...proc })))
      setProcTotalMemory(next.totalMemory)
      setProcError("")
    } catch (cause) {
      if (!disposed && !ctx.signal.aborted) {
        setProcError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      procBusy = false
    }
  }

  const stopProcs = () => {
    if (procTimer) {
      clearInterval(procTimer)
      procTimer = undefined
    }
  }

  const toggleProcs = () => {
    const open = !procsOpen()
    setProcsOpen(open)
    if (open) {
      // First call seeds the CPU-time baseline, the second yields real percents.
      void refreshProcs().then(() => void refreshProcs())
      procTimer = setInterval(() => void refreshProcs(), 2500)
    } else {
      stopProcs()
    }
  }

  const sortedProcs = createMemo(() => {
    const rows = [...processes()]
    return procSort() === "ram"
      ? rows.sort((a, b) => b.memoryBytes - a.memoryBytes)
      : rows.sort((a, b) => b.cpuPercent - a.cpuPercent)
  })

  onMount(() => {
    void refresh()
    const interval = setInterval(() => void refresh(), 1000)
    onCleanup(() => {
      disposed = true
      stopProcs()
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
          <div
            style={{
              display: "flex",
              "flex-direction": "column",
              gap: "8px",
              flex: "1",
              "min-height": "0",
              overflow: "auto",
            }}
          >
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
            <div style={{ ...card, padding: "0" }}>
              <div
                role="button"
                tabIndex={0}
                onClick={toggleProcs}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault()
                    toggleProcs()
                  }
                }}
                style={{
                  display: "flex",
                  "align-items": "baseline",
                  gap: "6px",
                  width: "100%",
                  padding: "10px 12px",
                  "box-sizing": "border-box",
                  border: "none",
                  background: "transparent",
                  color: "inherit",
                  cursor: "pointer",
                  "font-size": "12px",
                }}
              >
                <span style={{ width: "12px" }}>{procsOpen() ? "▾" : "▸"}</span>
                <strong>{ctx.t("system.processes")}</strong>
                <div style={{ flex: "1" }} />
                <Show when={!procsOpen()}>
                  <span style={{ "font-size": "10px", opacity: "0.5" }}>
                    {ctx.t("system.processes.hint")}
                  </span>
                </Show>
                <Show when={procsOpen()}>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      setProcSort(procSort() === "ram" ? "cpu" : "ram")
                    }}
                    style={{
                      padding: "2px 8px",
                      border: "1px solid rgba(127,127,127,.3)",
                      "border-radius": "6px",
                      background: "transparent",
                      color: "inherit",
                      cursor: "pointer",
                      "font-size": "10px",
                    }}
                  >
                    {procSort() === "ram"
                      ? ctx.t("system.processes.sortRam")
                      : ctx.t("system.processes.sortCpu")}
                  </button>
                </Show>
              </div>
              <Show when={procsOpen()}>
                <div style={{ padding: "0 12px 10px" }}>
                  <Show when={procError()}>
                    <div style={{ color: "#f87171", "font-size": "11px", "margin-bottom": "6px" }}>
                      {procError()}
                    </div>
                  </Show>
                  <Show
                    when={sortedProcs().length > 0}
                    fallback={
                      <div style={{ opacity: "0.6", "font-size": "11px", padding: "6px 0" }}>
                        {procError() ? "" : ctx.t("system.processes.loading")}
                      </div>
                    }
                  >
                    <For each={sortedProcs()}>
                      {(proc) => (
                        <div
                          title={`PID ${proc.pid}`}
                          style={{
                            display: "flex",
                            "align-items": "center",
                            gap: "8px",
                            padding: "4px 0",
                            "border-top": "1px solid rgba(127,127,127,.12)",
                            "font-size": "11px",
                          }}
                        >
                          <span
                            style={{
                              flex: "1",
                              "min-width": "0",
                              overflow: "hidden",
                              "text-overflow": "ellipsis",
                              "white-space": "nowrap",
                            }}
                          >
                            {proc.name}
                          </span>
                          <span
                            style={{
                              width: "38px",
                              "text-align": "right",
                              "font-variant-numeric": "tabular-nums",
                              opacity: procSort() === "cpu" ? 1 : 0.65,
                            }}
                          >
                            {proc.cpuPercent}%
                          </span>
                          <span
                            style={{
                              width: "64px",
                              "text-align": "right",
                              "font-variant-numeric": "tabular-nums",
                              opacity: procSort() === "ram" ? 1 : 0.65,
                            }}
                          >
                            {ram(proc.memoryBytes)}
                          </span>
                          <span
                            style={{
                              width: "38px",
                              "text-align": "right",
                              "font-variant-numeric": "tabular-nums",
                              opacity: "0.5",
                              "font-size": "10px",
                            }}
                          >
                            {procTotalMemory()
                              ? `${Math.round((proc.memoryBytes / procTotalMemory()) * 100)}%`
                              : ""}
                          </span>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
              </Show>
            </div>
            <div style={{ padding: "2px", "font-size": "10px", opacity: "0.5" }}>
              {ctx.t("system.updated")} {new Date(current().sampledAt).toLocaleTimeString()}
            </div>
          </div>
        )}
      </Show>
    </div>
  )
}
