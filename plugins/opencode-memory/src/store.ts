/**
 * Local Markdown memory store for the opencode-memory plugin.
 *
 * Deliberately dependency-free (Node stdlib only) so it can be unit-tested
 * with `node --test` and reused by the CLI without loading the plugin SDK.
 *
 * Layout (all plain Markdown files, no database, no model calls):
 *
 *   <root>/global/<YYYY-MM-DD>-<slug>-<hex>.md          global preferences
 *   <root>/projects/<project-slug>/<...>.md             project-scoped memories
 *
 * Each file is Markdown with a small JSON frontmatter block:
 *
 *   ---
 *   {
 *     "title": "Deploys go through GitHub Actions",
 *     "scope": "project",
 *     "created": "2026-11-28T10:00:00.000Z",
 *     "updated": "2026-11-28T10:00:00.000Z",
 *     "project": "D:\\opencode-flex"
 *   }
 *   ---
 *
 *   Body of the memory in Markdown.
 */

import { createHash, randomBytes } from "node:crypto"
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"

export type Scope = "project" | "global"

export const SCOPES: readonly Scope[] = ["project", "global"]

const GLOBAL_DIR = "global"
const PROJECTS_DIR = "projects"

export interface MemoryMeta {
  /** `<scope>/<basename-without-.md>` — stable identifier for read/delete. */
  readonly id: string
  readonly scope: Scope
  readonly title: string
  /** ISO timestamp. */
  readonly created: string
  /** ISO timestamp. */
  readonly updated: string
  /** Canonical project directory, recorded for project-scoped memories. */
  readonly project?: string
}

export interface Memory extends MemoryMeta {
  readonly content: string
}

export interface SaveInput {
  readonly title: string
  readonly content: string
  readonly scope?: Scope
}

/** Default storage root, overridable via the plugin's `directory` option. */
export function defaultRoot(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim()
  if (xdg) return path.join(xdg, "opencode", "memory")
  return path.join(homedir(), ".local", "share", "opencode", "memory")
}

/** Lowercase, filesystem-safe slug: `D:\opencode-flex` -> `d-opencode-flex`. */
export function slugify(input: string, maxLength = 48): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "")
  return slug || "memory"
}

/**
 * Deterministic, collision-resistant directory name for a project
 * (readable prefix + short hash of the canonical path).
 */
export function projectSlug(canonical: string): string {
  const base = slugify(canonical, 40)
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 8)
  return `${base}-${hash}`
}

export function parseId(id: string): { scope: Scope; base: string } {
  const slash = id.indexOf("/")
  if (slash <= 0 || slash === id.length - 1) throw new Error(`invalid memory id: ${id}`)
  const scope = id.slice(0, slash)
  const base = id.slice(slash + 1)
  if (scope !== "project" && scope !== "global") throw new Error(`invalid memory id scope: ${id}`)
  // Reject path separators / traversal — ids are user- and model-supplied.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(base) || base.includes("..")) {
    throw new Error(`invalid memory id: ${id}`)
  }
  return { scope, base }
}

interface Frontmatter {
  title: string
  scope: Scope
  created: string
  updated: string
  project?: string
}

function asIso(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback
}

/** Parse one memory file. Returns undefined for anything malformed. */
export function parseMemory(
  raw: string,
  fallbackTitle: string,
): { frontmatter: Frontmatter; content: string } | undefined {
  const normalized = raw.replace(/\r\n/g, "\n")
  if (!normalized.startsWith("---\n")) return undefined
  const end = normalized.indexOf("\n---\n", 4)
  if (end === -1) return undefined

  let parsed: unknown
  try {
    parsed = JSON.parse(normalized.slice(4, end))
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null) return undefined

  const record = parsed as Record<string, unknown>
  const scope = record.scope === "global" ? "global" : record.scope === "project" ? "project" : undefined
  if (!scope) return undefined

  const created = asIso(record.created, new Date(0).toISOString())
  const frontmatter: Frontmatter = {
    title: typeof record.title === "string" && record.title.trim() ? record.title : fallbackTitle,
    scope,
    created,
    updated: asIso(record.updated, created),
    ...(scope === "project" && typeof record.project === "string" ? { project: record.project } : {}),
  }
  const content = normalized.slice(end + 5).replace(/^\n+/, "").replace(/\n+$/, "")
  return { frontmatter, content }
}

export class MemoryStore {
  readonly root: string
  readonly canonical: string

  constructor(root: string, projectCanonical: string) {
    this.root = root
    this.canonical = projectCanonical
  }

  get slug(): string {
    return projectSlug(this.canonical)
  }

  dirFor(scope: Scope): string {
    return scope === "global"
      ? path.join(this.root, GLOBAL_DIR)
      : path.join(this.root, PROJECTS_DIR, this.slug)
  }

  async save(input: SaveInput): Promise<MemoryMeta> {
    const scope = input.scope ?? "project"
    if (scope !== "project" && scope !== "global") throw new Error(`invalid scope: ${String(scope)}`)
    const content = (input.content ?? "").trim()
    if (!content) throw new Error("cannot save an empty memory: provide content")
    const title = (input.title ?? "").trim() || (content.split("\n")[0] ?? "").slice(0, 80).trim()

    const now = new Date().toISOString()
    const frontmatter: Frontmatter = {
      title,
      scope,
      created: now,
      updated: now,
      ...(scope === "project" ? { project: this.canonical } : {}),
    }

    const filename = `${now.slice(0, 10)}-${slugify(title)}-${randomBytes(4).toString("hex")}.md`
    const body = `---\n${JSON.stringify(frontmatter, null, 2)}\n---\n\n${content}\n`

    const dir = this.dirFor(scope)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, filename), body, "utf8")

    return { id: `${scope}/${filename.slice(0, -3)}`, ...frontmatter }
  }

  /** All memories across both scopes, most recently updated first. */
  async list(): Promise<MemoryMeta[]> {
    const out: MemoryMeta[] = []
    for (const scope of SCOPES) {
      const dir = this.dirFor(scope)
      const names = await readdir(dir).catch(() => [] as string[])
      for (const name of names) {
        if (!name.endsWith(".md")) continue
        const raw = await readFile(path.join(dir, name), "utf8").catch(() => undefined)
        if (raw === undefined) continue
        const parsed = parseMemory(raw, name.slice(0, -3))
        if (!parsed) continue
        out.push({ id: `${scope}/${name.slice(0, -3)}`, ...parsed.frontmatter })
      }
    }
    out.sort((a, b) => b.updated.localeCompare(a.updated) || a.title.localeCompare(b.title))
    return out
  }

  async read(id: string): Promise<Memory> {
    const { scope, base } = parseId(id)
    const file = path.join(this.dirFor(scope), `${base}.md`)
    const raw = await readFile(file, "utf8").catch(() => {
      throw new Error(`memory not found: ${id}`)
    })
    const parsed = parseMemory(raw, base)
    if (!parsed) throw new Error(`memory file is corrupted: ${id}`)
    return { id, ...parsed.frontmatter, content: parsed.content }
  }

  async remove(id: string): Promise<void> {
    const { scope, base } = parseId(id)
    const file = path.join(this.dirFor(scope), `${base}.md`)
    await rm(file).catch(() => {
      throw new Error(`memory not found: ${id}`)
    })
  }
}

/**
 * Compact, model-facing index of saved memories (injected into the agent's
 * system instructions so memories are available in future sessions).
 */
export function renderIndex(memories: readonly MemoryMeta[], limit = 50): string {
  if (memories.length === 0) return ""
  const shown = memories.slice(0, limit)
  const lines = shown.map((m) => `- \`${m.id}\` — ${m.title} (updated ${m.updated.slice(0, 10)})`)
  const remaining = memories.length - shown.length
  return [
    "## Saved memories",
    "",
    "Facts the user explicitly asked you to remember in earlier sessions (most recent first):",
    ...lines,
    ...(remaining > 0 ? [`- …and ${remaining} more (use memory_list to see all of them)`] : []),
    "",
    "Use memory_read with an ID to see the full text of a memory.",
    "Save new memories with memory_save ONLY when the user explicitly asks you to remember, save, or note something for the future — never proactively.",
  ].join("\n")
}

/** Plain-text listing for humans (CLI / commands). */
export function renderList(memories: readonly MemoryMeta[]): string {
  if (memories.length === 0) return "No saved memories."
  return memories.map((m) => `${m.id}  ${m.title}  (updated ${m.updated.slice(0, 10)})`).join("\n")
}
