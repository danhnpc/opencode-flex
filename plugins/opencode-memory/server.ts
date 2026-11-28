/**
 * opencode-memory — an OpenCode V2 plugin providing explicit, local-Markdown
 * long-term memory (project-scoped + global preferences).
 *
 * Design (MVP):
 * - Memories are saved ONLY when the user explicitly asks to remember/save
 *   something (including natural-language equivalents). Intent is decided by
 *   the model through the `memory_save` tool description — the plugin performs
 *   no keyword matching and never auto-extracts memories from conversation.
 * - Persistence is plain Markdown files on disk; no model call, no database.
 * - Saved memories are injected as a compact index into every agent request
 *   (documented `context` hook), so they are available in future sessions.
 */
import { Plugin } from "@opencode/plugin"
import {
  MemoryStore,
  SCOPES,
  defaultRoot,
  parseId,
  renderIndex,
  renderList,
  type MemoryMeta,
  type Scope,
} from "./src/store.ts"

interface MemoryPluginOptions {
  /** Storage root. Default: `<data>/opencode/memory` (honours XDG_DATA_HOME). */
  directory?: string
  /** Inject the memory index into agent system instructions. Default: true. */
  inject?: boolean
  /** Max entries in the injected index. Default: 50. */
  indexLimit?: number
  /** Scope used by /remember without --global. Default: "project". */
  defaultScope?: Scope
}

const SAVE_ONLY_ON_EXPLICIT_REQUEST =
  "Save a long-term memory for future sessions. Use ONLY when the user explicitly asks you to " +
  "remember, save, store, or note something for later — for example \"remember that…\", " +
  "\"save this preference\", \"keep in mind…\", \"don't forget that…\", \"note this for next time\". " +
  "The plugin never saves anything on its own: do NOT call this proactively and do NOT extract " +
  "memories from ordinary conversation. If the user asks you to remember something but gives no " +
  "content, propose a short title and content first."

function toolError(error: unknown): string {
  return `Error: ${error instanceof Error ? error.message : String(error)}`
}

function titleFrom(meta: MemoryMeta): string {
  return meta.title.length > 80 ? `${meta.title.slice(0, 77)}…` : meta.title
}

export default Plugin.define({
  id: "memory",
  async setup(ctx) {
    const options: MemoryPluginOptions = ctx.options ?? {}

    const root =
      typeof options.directory === "string" && options.directory.trim()
        ? options.directory.trim()
        : defaultRoot()
    const canonical = ctx.location?.project?.canonical ?? ctx.location?.directory ?? process.cwd()
    const defaultScope: Scope = options.defaultScope === "global" ? "global" : "project"
    const indexLimit = typeof options.indexLimit === "number" && options.indexLimit > 0 ? options.indexLimit : 50
    const inject = options.inject !== false

    const store = new MemoryStore(root, canonical)

    // --- Tools (model-facing save/list/read/delete) -------------------------
    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "memory",
        description: "Long-term memories the user explicitly asked to save (local Markdown)",
      })

      editor.add({
        name: "save",
        description: SAVE_ONLY_ON_EXPLICIT_REQUEST,
        input: {
          type: "object",
          properties: {
            title: {
              type: "string",
              description: "Short title for the memory (a few words).",
            },
            content: {
              type: "string",
              description: "The memory itself, in Markdown. Keep it self-contained and factual.",
            },
            scope: {
              type: "string",
              enum: ["project", "global"],
              description:
                "\"project\" (default) ties the memory to this project; \"global\" stores a cross-project " +
                "preference. Use \"global\" when the user says things like \"always/in every project\".",
            },
          },
          required: ["title", "content"],
          additionalProperties: false,
        },
        options: { namespace: "memory", codemode: false },
        execute: async (raw) => {
          try {
            const { title, content, scope } = raw as {
              title?: unknown
              content?: unknown
              scope?: unknown
            }
            if (typeof title !== "string" || typeof content !== "string") {
              return { content: "Error: memory_save requires string `title` and `content`." }
            }
            const normalizedScope = scope === undefined ? defaultScope : (scope as Scope)
            if (!SCOPES.includes(normalizedScope)) {
              return { content: `Error: scope must be one of ${SCOPES.join(", ")}.` }
            }
            const meta = await store.save({ title, content, scope: normalizedScope })
            return { content: `Saved memory \`${meta.id}\` — "${titleFrom(meta)}".` }
          } catch (error) {
            return { content: toolError(error) }
          }
        },
      })

      editor.add({
        name: "list",
        description: "List saved long-term memories (IDs, titles, scopes). Use before reading or deleting.",
        input: { type: "object", properties: {}, additionalProperties: false },
        options: { namespace: "memory", codemode: false },
        execute: async () => {
          try {
            const memories = await store.list()
            if (memories.length === 0) return { content: "No saved memories." }
            return { content: renderList(memories) }
          } catch (error) {
            return { content: toolError(error) }
          }
        },
      })

      editor.add({
        name: "read",
        description: "Read one saved memory in full by ID (from memory_list or the injected index).",
        input: {
          type: "object",
          properties: {
            id: { type: "string", description: "Memory ID, e.g. \"project/2026-11-28-deploys-ab12cd34\"." },
          },
          required: ["id"],
          additionalProperties: false,
        },
        options: { namespace: "memory", codemode: false },
        execute: async (raw) => {
          try {
            const { id } = raw as { id?: unknown }
            if (typeof id !== "string") return { content: "Error: memory_read requires a string `id`." }
            const memory = await store.read(id)
            return { content: `# ${memory.title}\n(scope: ${memory.scope}, updated ${memory.updated.slice(0, 10)})\n\n${memory.content}` }
          } catch (error) {
            return { content: toolError(error) }
          }
        },
      })

      editor.add({
        name: "delete",
        description:
          "Delete one saved memory by ID. Confirm with the user before deleting unless they already asked for it.",
        input: {
          type: "object",
          properties: {
            id: { type: "string", description: "Memory ID to delete." },
          },
          required: ["id"],
          additionalProperties: false,
        },
        options: { namespace: "memory", codemode: false },
        execute: async (raw) => {
          try {
            const { id } = raw as { id?: unknown }
            if (typeof id !== "string") return { content: "Error: memory_delete requires a string `id`." }
            parseId(id) // fail fast with a clean message for malformed ids
            await store.remove(id)
            return { content: `Deleted memory \`${id}\`.` }
          } catch (error) {
            return { content: toolError(error) }
          }
        },
      })
    })

    // --- Availability in future sessions -----------------------------------
    // Push a compact index of saved memories into the agent's system
    // instructions on every model request (documented `context` hook).
    if (inject) {
      await ctx.session.hook("context", async (event) => {
        try {
          const memories = await store.list()
          if (memories.length === 0) return
          event.system.push({ type: "text", text: renderIndex(memories, indexLimit) })
        } catch {
          // Never break model requests because of memory storage problems.
        }
      })
    }

    // --- Explicit, model-free commands -------------------------------------
    const say = async (sessionID: string, text: string) => {
      await ctx.session.synthetic({ sessionID, text })
    }

    await ctx.command.transform((editor) => {
      editor.add({
        name: "remember",
        description: "Save a memory right now (no model involved). Usage: /remember [--global] <text>",
        execute: async ({ sessionID, prompt }) => {
          try {
            const raw = (prompt.text ?? "").trim()
            const global = raw.startsWith("--global")
            const text = (global ? raw.replace(/^--global\s*/, "") : raw).trim()
            if (!text) {
              await say(sessionID, "Usage: /remember [--global] <what to remember>")
              return
            }
            const meta = await store.save({ title: text.slice(0, 80), content: text, scope: global ? "global" : defaultScope })
            await say(sessionID, `Memory saved: \`${meta.id}\` — "${titleFrom(meta)}"`)
          } catch (error) {
            await say(sessionID, `Failed to save memory: ${toolError(error)}`)
          }
        },
      })

      editor.add({
        name: "memories",
        description: "List all saved memories",
        execute: async ({ sessionID }) => {
          try {
            const memories = await store.list()
            await say(sessionID, memories.length === 0 ? "No saved memories." : `Saved memories:\n${renderList(memories)}`)
          } catch (error) {
            await say(sessionID, `Failed to list memories: ${toolError(error)}`)
          }
        },
      })

      editor.add({
        name: "forget",
        description: "Delete a saved memory by ID. Usage: /forget <id>",
        execute: async ({ sessionID, prompt }) => {
          try {
            const id = (prompt.text ?? "").trim()
            if (!id) {
              const memories = await store.list()
              await say(
                sessionID,
                memories.length === 0
                  ? "No saved memories to forget."
                  : `Which memory should I forget?\n${renderList(memories)}`,
              )
              return
            }
            parseId(id)
            await store.remove(id)
            await say(sessionID, `Deleted memory: \`${id}\``)
          } catch (error) {
            await say(sessionID, `Failed to delete memory: ${toolError(error)}`)
          }
        },
      })
    })
  },
})
