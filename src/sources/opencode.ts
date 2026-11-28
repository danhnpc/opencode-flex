import type { SessionSummary, SourceAdapter, Transcript, TranscriptTurn } from "../core/types"

/**
 * OpenCode's own sessions, read through the desktop app's client instead of the
 * filesystem. These sessions already live in OpenCode, so "Join" only focuses
 * them (see gui/main.ts) and nothing is imported.
 *
 * The client shape is intentionally described locally: the plugin must keep
 * loading even if the generated types move between releases.
 */
interface OpenCodeSessionRow {
  id: string
  parentID?: string
  projectID?: string
  title?: string
  time?: { created?: number; updated?: number; archived?: number; busy?: number }
  location?: { directory?: string; subpath?: string; project?: string }
  cost?: number
}

interface OpenCodeSessionsPage {
  data?: OpenCodeSessionRow[]
}

interface OpenCodeMessagesPage {
  data?: Array<{
    role?: string
    time?: { created?: number }
    content?: unknown
  }>
}

export interface OpenCodeClient {
  session: {
    list: (input?: unknown) => Promise<OpenCodeSessionsPage | OpenCodeSessionRow[]>
  }
  message: {
    list: (input: unknown) => Promise<OpenCodeMessagesPage | unknown[]>
  }
}

const LIST_LIMIT = 200

function page<T>(value: T[] | { data?: T[] }): T[] {
  return Array.isArray(value) ? value : (value.data ?? [])
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== "object") continue
    const b = block as Record<string, unknown>
    if (typeof b.text === "string") parts.push(b.text)
    else if (b.type === "tool" || b.type === "tool-call") {
      parts.push(`[tool] ${JSON.stringify(b).slice(0, 800)}`)
    }
  }
  return parts.join("\n").trim()
}

export function createOpenCodeSource(
  getClient: () => OpenCodeClient | undefined,
): SourceAdapter {
  return {
    id: "opencode",

    // No filesystem home: the app process owns these sessions.
    home: () => "",

    async list(): Promise<SessionSummary[]> {
      const client = getClient()
      if (!client) return []
      let rows: OpenCodeSessionRow[]
      try {
        rows = page(await client.session.list({ limit: LIST_LIMIT, order: "desc" }))
      } catch {
        return []
      }

      return rows
        .filter((row) => !!row.id)
        .map<SessionSummary>((row) => {
          const directory = row.location?.directory ?? row.location?.project ?? ""
          const created = row.time?.created ?? 0
          const updated = row.time?.updated ?? created
          const archived = !!row.time?.archived
          return {
            id: `opencode:${row.id}`,
            source: "opencode",
            // Child OpenCode sessions keep their parent link so the panel can
            // group them exactly like Claude subagents.
            kind: row.parentID ? "subagent" : "main",
            ...(row.parentID ? { parentSessionId: row.parentID } : {}),
            title: (row.title || row.id.slice(0, 12)).replace(/\s+/g, " ").slice(0, 140),
            directory,
            project: row.location?.project ?? directory,
            createdAt: created,
            updatedAt: updated,
            status: archived ? "archived" : row.time?.busy ? "busy" : "idle",
            size: 0,
            path: `opencode session ${row.id}`,
          }
        })
        .sort((a, b) => b.updatedAt - a.updatedAt)
    },

    /** Only used if something asks for a real transcript; Join never does. */
    async read(localId: string): Promise<Transcript> {
      const client = getClient()
      if (!client) throw new Error("OpenCode client is not available")
      const raw = await client.message.list({ sessionID: localId })
      const items = page(raw as never) as OpenCodeMessagesPage["data"]
      const turns: TranscriptTurn[] = []
      for (const item of items ?? []) {
        const text = textOf(item.content)
        if (!text) continue
        turns.push({
          role: item.role === "assistant" ? "assistant" : "user",
          text: text.slice(0, 20_000),
          timestamp: item.time?.created ?? Date.now(),
        })
      }
      return {
        sessionId: localId,
        source: "opencode",
        directory: "",
        createdAt: turns[0]?.timestamp ?? Date.now(),
        updatedAt: turns.at(-1)?.timestamp ?? Date.now(),
        turns,
      }
    },
  }
}
