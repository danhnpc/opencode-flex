import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, test } from "node:test"

import {
  MemoryStore,
  defaultRoot,
  parseId,
  parseMemory,
  projectSlug,
  renderIndex,
  renderList,
  slugify,
} from "../src/store.ts"

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "opencode-memory-test-"))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function store(canonical = "D:\\opencode-flex"): MemoryStore {
  return new MemoryStore(root, canonical)
}

test("save -> list -> read roundtrip", async () => {
  const s = store()
  const meta = await s.save({ title: "Deploys via GitHub Actions", content: "Deploy with `npm run deploy`." })

  assert.match(meta.id, /^project\/\d{4}-\d{2}-\d{2}-deploys-via-github-actions-[0-9a-f]{8}$/)

  const list = await s.list()
  assert.equal(list.length, 1)
  const first = list[0]!
  assert.equal(first.id, meta.id)
  assert.equal(first.scope, "project")
  assert.equal(first.title, "Deploys via GitHub Actions")

  const memory = await s.read(meta.id)
  assert.equal(memory.content, "Deploy with `npm run deploy`.")
  assert.equal(memory.scope, "project")
  assert.equal(memory.project, "D:\\opencode-flex")
})

test("scopes are separated on disk and in ids", async () => {
  const s = store()
  const project = await s.save({ title: "Project fact", content: "p", scope: "project" })
  const global = await s.save({ title: "Global preference", content: "g", scope: "global" })

  assert.ok(project.id.startsWith("project/"))
  assert.ok(global.id.startsWith("global/"))
  assert.equal((await s.list()).length, 2)

  // Files live in separate directories, both plain Markdown.
  const projectPath = path.join(root, "projects", s.slug, `${project.id.slice("project/".length)}.md`)
  const globalFile = path.join(root, "global", `${global.id.slice("global/".length)}.md`)
  assert.ok((await readFile(projectPath, "utf8")).startsWith("---\n{"))
  assert.ok((await readFile(globalFile, "utf8")).startsWith("---\n{"))

  await s.remove(global.id)
  const remaining = await s.list()
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0]!.id, project.id)
})

test("same title twice produces unique ids", async () => {
  const s = store()
  const a = await s.save({ title: "Same title", content: "one" })
  const b = await s.save({ title: "Same title", content: "two" })
  assert.notEqual(a.id, b.id)
  assert.equal((await s.list()).length, 2)
})

test("list is sorted most-recently-updated first", async () => {
  const s = store()
  const first = await s.save({ title: "first", content: "1" })
  const second = await s.save({ title: "second", content: "2" })
  // Backdate the first memory's timestamps so ordering is deterministic.
  const file = path.join(root, "projects", s.slug, `${first.id.slice("project/".length)}.md`)
  const raw = await readFile(file, "utf8")
  await writeFile(file, raw.replaceAll(first.updated, "2020-01-01T00:00:00.000Z"), "utf8")
  const list = await s.list()
  assert.deepEqual(
    list.map((m) => m.id),
    [second.id, first.id],
  )
})

test("read/remove throw clean errors for unknown or malformed ids", async () => {
  const s = store()
  await assert.rejects(s.read("project/does-not-exist"), /memory not found/)
  await assert.rejects(s.remove("project/does-not-exist"), /memory not found/)
  for (const bad of ["", "noversion/abc", "project/", "/abc", "project/a/b", "project/..", "project/.hidden"]) {
    assert.throws(() => parseId(bad), /invalid memory id/, `parseId should reject ${JSON.stringify(bad)}`)
    await assert.rejects(s.read(bad), /invalid memory id/)
  }
})

test("empty content is rejected", async () => {
  const s = store()
  await assert.rejects(s.save({ title: "x", content: "   " }), /empty/)
})

test("malformed memory files are skipped by list", async () => {
  const s = store()
  await s.save({ title: "good", content: "ok" })
  await mkdir(path.join(root, "global"), { recursive: true })
  await writeFile(path.join(root, "global", "broken.md"), "not valid frontmatter", "utf8")
  await writeFile(path.join(root, "global", "bad-json.md"), "---\n{not json\n---\n\nbody\n", "utf8")

  const list = await s.list()
  assert.equal(list.length, 1)
  assert.equal(list[0]!.title, "good")
})

test("slugify and projectSlug", () => {
  assert.equal(slugify("Hello, World! --- foo"), "hello-world-foo")
  assert.equal(slugify("!!!"), "memory")
  assert.equal(slugify("a".repeat(100)), "a".repeat(48))

  const a = projectSlug("D:\\opencode-flex")
  const b = projectSlug("D:\\opencode-flex")
  const c = projectSlug("D:\\other-project")
  assert.equal(a, b, "same canonical path -> same slug")
  assert.notEqual(a, c)
  assert.match(a, /^d-opencode-flex-[0-9a-f]{8}$/)
})

test("parseMemory handles CRLF and strips leading blank lines", () => {
  const parsed = parseMemory(
    "---\r\n{\"title\":\"t\",\"scope\":\"project\",\"created\":\"c\",\"updated\":\"u\"}\r\n---\r\n\r\nbody line\r\n",
    "fallback",
  )
  assert.ok(parsed)
  assert.equal(parsed.content, "body line")
  assert.equal(parsed.frontmatter.scope, "project")
  assert.equal(parseMemory("garbage", "fallback"), undefined)
})

test("defaultRoot honours XDG_DATA_HOME", () => {
  const previous = process.env.XDG_DATA_HOME
  try {
    process.env.XDG_DATA_HOME = "/tmp/custom-data"
    assert.equal(defaultRoot(), path.join("/tmp/custom-data", "opencode", "memory"))
    delete process.env.XDG_DATA_HOME
    assert.ok(defaultRoot().endsWith(path.join(".local", "share", "opencode", "memory")))
  } finally {
    if (previous === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = previous
  }
})

test("renderIndex", () => {
  const base = { scope: "project" as const, created: "2026-11-28T00:00:00.000Z", updated: "2026-11-28T00:00:00.000Z" }
  assert.equal(renderIndex([]), "")

  const many = Array.from({ length: 4 }, (_, i) => ({
    id: `project/2026-11-28-m${i}`,
    title: `memory ${i}`,
    ...base,
  }))
  const text = renderIndex(many, 2)
  assert.ok(text.startsWith("## Saved memories"))
  assert.ok(text.includes("`project/2026-11-28-m0` — memory 0"))
  assert.ok(text.includes("and 2 more"))
  assert.ok(text.includes("memory_read"))
  assert.ok(text.includes("ONLY when the user explicitly asks"))
  assert.ok(renderList(many).includes("project/2026-11-28-m1"))
})
