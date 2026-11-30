import { watch, type FSWatcher } from "node:fs"
import { cpus, freemem, totalmem } from "node:os"
import { execFile } from "node:child_process"
import type { Plugin } from "@opencode/plugin/gui"
import { SessionsIpc, SystemIpc } from "./contract"
import { claudeSource } from "../sources/claude"
import { createOpenCodeSource, type OpenCodeClient } from "../sources/opencode"
import { buildTransfer, type TransferClient } from "../core/transfer"
import {
  agentFor,
  DEFAULT_MODE,
  isMode,
  permissionsFor,
  type FlexMode,
} from "../core/mode"
import type { SessionSummary } from "../core/types"

type ProcRow = { pid: number; name: string; cpuPercent: number; memoryBytes: number }

/** Per-process sampling is a child-process spawn, so it runs on demand (panel
 * expanded) with a short cache instead of on the 1-second metrics tick. */
const PROCESS_INTERVAL_MS = 2000
const PROCESS_LIMIT = 25
let previousProcs = new Map<number, { cpu: number; wall: number }>()
let processCache: { at: number; rows: ProcRow[] } = { at: 0, rows: [] }
let processPending: Promise<ProcRow[]> | null = null

function sampleProcesses(): Promise<ProcRow[]> {
  const now = Date.now()
  if (processCache.rows.length && now - processCache.at < PROCESS_INTERVAL_MS) {
    return Promise.resolve(processCache.rows)
  }
  if (processPending) return processPending
  processPending = collectProcesses(now).finally(() => {
    processPending = null
  })
  return processPending
}

function collectProcesses(now: number): Promise<ProcRow[]> {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      const script =
        "Get-Process | Where-Object WorkingSet64 -gt 0 | Sort-Object WorkingSet64 -Descending | " +
        "Select-Object -First 25 Name,Id,WorkingSet64,CPU | ConvertTo-Json -Compress"
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 },
        (error, stdout) =>
          resolve(
            error || !stdout.trim() ? processCache.rows : parsePowerShell(stdout, now),
          ),
      )
      return
    }
    execFile(
      "ps",
      ["-axo", "pid=,comm=,rss=,pcpu="],
      { timeout: 5000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) =>
        resolve(error || !stdout ? processCache.rows : parsePs(stdout)),
    )
  })
}

/** Get-Process reports total processor seconds; the percent needs a delta
 * against the previous sample, so the first pass shows 0% until it has one. */
function parsePowerShell(stdout: string, now: number): ProcRow[] {
  let data: unknown
  try {
    data = JSON.parse(stdout)
  } catch {
    return processCache.rows
  }
  const list = Array.isArray(data) ? data : [data]
  const previous = previousProcs
  const next = new Map<number, { cpu: number; wall: number }>()
  const rows: ProcRow[] = []
  for (const entry of list) {
    const item = entry as {
      Name?: string
      Id?: number
      WorkingSet64?: number
      CPU?: number
    }
    const pid = Number(item.Id ?? 0)
    if (!pid) continue
    const cpuSeconds = Number(item.CPU ?? 0)
    const last = previous.get(pid)
    let cpuPercent = 0
    if (last) {
      const elapsed = (now - last.wall) / 1000
      const delta = cpuSeconds - last.cpu
      if (elapsed > 0) cpuPercent = Math.round((delta / elapsed) * 100)
    }
    next.set(pid, { cpu: cpuSeconds, wall: now })
    rows.push({
      pid,
      name: String(item.Name ?? "?"),
      cpuPercent: Math.max(0, cpuPercent),
      memoryBytes: Number(item.WorkingSet64 ?? 0),
    })
  }
  previousProcs = next
  processCache = { at: now, rows }
  return rows
}

function parsePs(stdout: string): ProcRow[] {
  const rows: ProcRow[] = []
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(.+?)\s+(\d+)\s+([\d.]+)$/)
    if (!match) continue
    rows.push({
      pid: Number(match[1]),
      name: (match[2] ?? "?").split("/").pop() ?? match[2] ?? "?",
      memoryBytes: Number(match[3] ?? 0) * 1024,
      cpuPercent: Math.round(Number(match[4] ?? 0)),
    })
  }
  rows.sort((a, b) => b.memoryBytes - a.memoryBytes)
  processCache = { at: Date.now(), rows: rows.slice(0, PROCESS_LIMIT) }
  return processCache.rows
}

/**
 * Electron main process: owns the filesystem and the OpenCode client.
 * It never runs an agent, never calls a model, and never reads a transcript
 * until the user clicks Join in the panel.
 */
export const main: Plugin.MainSetup = (ctx) => {
  // OpenCode's own sessions come from the app client, not from disk.
  const openCodeSource = createOpenCodeSource(() =>
    ctx.client ? (ctx.client as unknown as OpenCodeClient) : undefined,
  )
  const sources = [claudeSource, openCodeSource]
  const systemProvider = ctx.provide(SystemIpc, {
    read: async () => {
      const current = cpuSnapshot()
      const cpuCores = current.map((cpu, index) => {
        const previous = previousCpu[index]
        const elapsed = cpu.total - (previous?.total ?? cpu.total)
        const idle = cpu.idle - (previous?.idle ?? cpu.idle)
        return elapsed > 0
          ? Math.round(Math.max(0, Math.min(100, (1 - idle / elapsed) * 100)))
          : 0
      })
      previousCpu = current
      const totalMemory = totalmem()

      return {
        cpuPercent: cpuCores.length
          ? Math.round(cpuCores.reduce((sum, value) => sum + value, 0) / cpuCores.length)
          : 0,
        cpuCores,
        usedMemory: totalMemory - freemem(),
        totalMemory,
        sampledAt: Date.now(),
      }
    },
    processes: async () => ({
      processes: await sampleProcesses(),
      totalMemory: totalmem(),
      sampledAt: Date.now(),
    }),
  })
  let cache: SessionSummary[] = []
  let dirty = true
  let debounce: ReturnType<typeof setTimeout> | undefined
  let fsWatcher: FSWatcher | undefined

  function cpuSnapshot() {
    return cpus().map((cpu) => {
      const total = Object.values(cpu.times).reduce((sum, time) => sum + time, 0)
      return { total, idle: cpu.times.idle }
    })
  }

  let previousCpu = cpuSnapshot()

  const provider = ctx.provide(SessionsIpc, {
    list: async () => {
      if (!dirty && cache.length) return cache
      const lists = await Promise.all(
        sources.map((source) =>
          source.list().catch(() => [] as SessionSummary[]),
        ),
      )
      cache = lists.flat().sort((a, b) => b.updatedAt - a.updatedAt)
      dirty = false
      return cache
    },

    join: async (input: { id: string; mode: string }) => {
      const id = input.id
      const mode: FlexMode = isMode(input.mode) ? input.mode : DEFAULT_MODE
      const separator = id.indexOf(":")
      const sourceId = separator === -1 ? sources[0].id : id.slice(0, separator)
      const localId = separator === -1 ? id : id.slice(separator + 1)
      const source = sources.find((s) => s.id === sourceId) ?? sources[0]

    // OpenCode sessions are already OpenCode sessions: focus them, never import.
    if (source.id === "opencode") return localId

      // Read exactly one transcript. Pure local I/O, zero model tokens.
      const transcript = await source.read(localId)
      const summary = cache.find((s) => s.id === id)

      // Verified against @opencode/client@2.4.3 generated types.
      const client = ctx.client
      const payload = await buildTransfer(
        client as unknown as TransferClient,
        transcript,
        {
          title: summary?.title ?? transcript.sessionId,
          source: source.id,
          agent: agentFor(mode),
        },
      )

      const target = `ses_flex_${transcript.sessionId
        .replace(/[^a-zA-Z0-9]/g, "")
        .slice(0, 40)}`
      payload.info.id = target

      // Idempotent: re-joining opens the session that was already imported
      // instead of creating a duplicate (the import endpoint returns 409).
      let exists = false
      try {
        await client.session.get({ sessionID: target })
        exists = true
      } catch {
        exists = false
      }
      if (!exists) {
        type ImportInput = Parameters<
          typeof client.experimental.session.import
        >[0]
        await client.experimental.session.import(
          payload as unknown as ImportInput,
        )
      }

      // Join lands in the mode currently shown by the composer pill.
      // Re-joining with a different mode updates this same session.
      await client.session.switchAgent({
        sessionID: target,
        agent: agentFor(mode),
      })
      await client.session.update({
        sessionID: target,
        permissions: permissionsFor(mode),
      })
      return target
    },
  })

  // Optional live refresh. Watching may fail on some filesystems; the panel's
  // Refresh button and the Ipc "changed" event still work without it.
  try {
    fsWatcher = watch(claudeSource.home(), { recursive: true }, () => {
      dirty = true
      if (debounce) clearTimeout(debounce)
      debounce = setTimeout(() => provider.emit("changed", true), 700)
    })
    // An async watch error must never take down the Electron main process.
    fsWatcher.on("error", () => {
      fsWatcher = undefined
    })
  } catch {
    fsWatcher = undefined
  }

  ctx.onCleanup(() => {
    if (debounce) clearTimeout(debounce)
    fsWatcher?.close()
    provider.dispose()
    systemProvider.dispose()
  })
}
