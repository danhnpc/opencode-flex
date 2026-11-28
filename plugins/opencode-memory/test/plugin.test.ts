/**
 * Registration-level tests for the plugin's server part (`server.ts`).
 * The plugin context is mocked; tool/command executors run against a real
 * MemoryStore pointed at a temp directory via the `directory` option.
 */
import assert from "assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, test } from "node:test"

import plugin from "../server.ts"

type AnyRecord = Record<string, any>

let root: string

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "opencode-memory-plugin-"))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function harness(options: AnyRecord = {}) {
  const tools: AnyRecord[] = []
  const namespaces: AnyRecord[] = []
  const commands: AnyRecord[] = []
  const sessionHooks: string[] = []
  const synthetic: { sessionID: string; text: string }[] = []

  const ctx: AnyRecord = {
    options,
    location: {
      directory: "D:\\proj",
      project: { id: "p1", directory: "D:\\proj", canonical: "D:\\proj" },
    },
    tool: {
      transform: async (callback: (editor: AnyRecord) => void) =>
        callback({
          namespace: (namespace: AnyRecord) => namespaces.push(namespace),
          add: (tool: AnyRecord) => tools.push(tool),
        }),
    },
    command: {
      transform: async (callback: (editor: AnyRecord) => void) =>
        callback({ add: (command: AnyRecord) => commands.push(command) }),
    },
    session: {
      hook: async (name: string) => {
        sessionHooks.push(name)
      },
      synthetic: async (input: { sessionID: string; text: string }) => {
        synthetic.push(input)
      },
    },
  }
  return { ctx, tools, namespaces, commands, sessionHooks, synthetic }
}

test("setup registers memory tools, commands and the context hook", async () => {
  const h = harness({ directory: root })
  assert.equal(plugin.id, "memory")
  await plugin.setup(h.ctx as unknown as Parameters<typeof plugin.setup>[0])

  assert.deepEqual(h.sessionHooks, ["context"])
  assert.deepEqual(h.namespaces.map((n) => n.name), ["memory"])
  assert.deepEqual(
    h.tools.map((t) => t.name).sort(),
    ["delete", "list", "read", "save"],
  )
  assert.deepEqual(
    h.commands.map((c) => c.name).sort(),
    ["forget", "memories", "remember"],
  )

  for (const tool of h.tools) {
    assert.equal(tool.options.namespace, "memory")
    assert.equal(typeof tool.execute, "function")
  }
  // Explicit-save-only policy is encoded in the tool description itself.
  assert.match(h.tools.find((t: AnyRecord) => t.name === "save")!.description, /ONLY when the user explicitly asks/)
  assert.match(h.tools.find((t: AnyRecord) => t.name === "save")!.description, /never saves anything on its own/i)
})

test("inject: false skips the context hook", async () => {
  const h = harness({ directory: root, inject: false })
  await plugin.setup(h.ctx as unknown as Parameters<typeof plugin.setup>[0])
  assert.deepEqual(h.sessionHooks, [])
})

test("memory_save tool persists to the store and reports the id", async () => {
  const h = harness({ directory: root })
  await plugin.setup(h.ctx as unknown as Parameters<typeof plugin.setup>[0])
  const save = h.tools.find((t: AnyRecord) => t.name === "save")!

  const result = await save.execute({ title: "Uses pnpm", content: "This repo uses pnpm." }, {} as AnyRecord)
  assert.match(result.content, /Saved memory `project\//)
  assert.match(result.content, /Uses pnpm/)
})

test("memory_save rejects missing input without throwing", async () => {
  const h = harness({ directory: root })
  await plugin.setup(h.ctx as unknown as Parameters<typeof plugin.setup>[0])
  const save = h.tools.find((t: AnyRecord) => t.name === "save")!

  const result = await save.execute({}, {} as AnyRecord)
  assert.match(result.content, /^Error:/)
})

test("memory_read / memory_delete roundtrip through the tools", async () => {
  const h = harness({ directory: root })
  await plugin.setup(h.ctx as unknown as Parameters<typeof plugin.setup>[0])
  const save = h.tools.find((t: AnyRecord) => t.name === "save")!
  const list = h.tools.find((t: AnyRecord) => t.name === "list")!
  const read = h.tools.find((t: AnyRecord) => t.name === "read")!
  const del = h.tools.find((t: AnyRecord) => t.name === "delete")!

  await save.execute({ title: "temp", content: "temporary", scope: "global" }, {} as AnyRecord)
  const listed = await list.execute({}, {} as AnyRecord)
  const id = /global\/\S+/.exec(listed.content)![0]

  const readBack = await read.execute({ id }, {} as AnyRecord)
  assert.match(readBack.content, /temporary/)

  const removed = await del.execute({ id }, {} as AnyRecord)
  assert.match(removed.content, /Deleted memory/)
  const after = await list.execute({}, {} as AnyRecord)
  assert.equal(after.content, "No saved memories.")

  const missing = await del.execute({ id }, {} as AnyRecord)
  assert.match(missing.content, /^Error: memory not found/)
})

test("/remember command saves directly and confirms via synthetic message", async () => {
  const h = harness({ directory: root })
  await plugin.setup(h.ctx as unknown as Parameters<typeof plugin.setup>[0])
  const remember = h.commands.find((c: AnyRecord) => c.name === "remember")!

  await remember.execute({ sessionID: "ses_test", prompt: { text: "Always lint before commit" }, delivery: "steer" })
  assert.equal(h.synthetic.length, 1)
  assert.match(h.synthetic[0]!.text, /Memory saved: `project\//)
  assert.match(h.synthetic[0]!.text, /Always lint before commit/)

  await remember.execute({ sessionID: "ses_test", prompt: { text: "--global Prefer dark mode" }, delivery: "steer" })
  assert.match(h.synthetic[1]!.text, /`global\//)

  await remember.execute({ sessionID: "ses_test", prompt: { text: "" }, delivery: "steer" })
  assert.match(h.synthetic[2]!.text, /Usage:/)
})

test("/memories and /forget commands work without a model", async () => {
  const h = harness({ directory: root })
  await plugin.setup(h.ctx as unknown as Parameters<typeof plugin.setup>[0])
  const remember = h.commands.find((c: AnyRecord) => c.name === "remember")!
  const memories = h.commands.find((c: AnyRecord) => c.name === "memories")!
  const forget = h.commands.find((c: AnyRecord) => c.name === "forget")!

  await memories.execute({ sessionID: "ses_test", prompt: { text: "" }, delivery: "steer" })
  assert.match(h.synthetic[0]!.text, /No saved memories\./)

  await remember.execute({ sessionID: "ses_test", prompt: { text: "temp fact" }, delivery: "steer" })
  await memories.execute({ sessionID: "ses_test", prompt: { text: "" }, delivery: "steer" })
  assert.match(h.synthetic[1]!.text, /temp fact/)

  await forget.execute({ sessionID: "ses_test", prompt: { text: "" }, delivery: "steer" })
  assert.match(h.synthetic[3]!.text, /Which memory should I forget\?/)

  const id = /project\/[^\s`]+/.exec(h.synthetic[1]!.text)![0]
  await forget.execute({ sessionID: "ses_test", prompt: { text: id }, delivery: "steer" })
  assert.match(h.synthetic[4]!.text, /Deleted memory:/)
})
