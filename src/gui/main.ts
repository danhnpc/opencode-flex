import { watch, type FSWatcher } from "node:fs"
import { cpus, freemem, totalmem } from "node:os"
import type { Plugin } from "@opencode/plugin/gui"
import { SessionsIpc, SystemIpc } from "./contract"
import { claudeSource } from "../sources/claude"
import { buildTransfer, type TransferClient } from "../core/transfer"
import {
  agentFor,
  DEFAULT_MODE,
  isMode,
  permissionsFor,
  type FlexMode,
} from "../core/mode"
import type { SessionSummary } from "../core/types"

/**
 * Electron main process: owns the filesystem and the OpenCode client.
 * It never runs an agent, never calls a model, and never reads a transcript
 * until the user clicks Join in the panel.
 */
export const main: Plugin.MainSetup = (ctx) => {
  const sources = [claudeSource]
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

      // Read exactly one transcript. Pure local I/O, zero model tokens.
      const transcript = await source.read(localId)
      const summary = cache.find((s) => s.id === id)

      // Verified against @opencode/client@2.2.5 generated types.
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
