/**
 * Small dependency-free CLI over the memory store, for manual verification
 * without a running OpenCode:
 *
 *   node src/cli.ts paths
 *   node src/cli.ts list
 *   node src/cli.ts save "Title" The content to remember [--global]
 *   node src/cli.ts read <id>
 *   node src/cli.ts delete <id>
 *
 * Common flags: --root <dir> (storage root), --project <dir> (project identity).
 */

import { MemoryStore, defaultRoot, projectSlug, renderList } from "./store.ts"

interface Args {
  positional: string[]
  root?: string
  project?: string
  global?: boolean
}

function parseArgs(argv: string[]): Args {
  const args: Args = { positional: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg === "--root") args.root = argv[++i] ?? ""
    else if (arg === "--project") args.project = argv[++i] ?? ""
    else if (arg === "--global") args.global = true
    else args.positional.push(arg)
  }
  return args
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2)
  const args = parseArgs(rest)
  const root = args.root ?? defaultRoot()
  const canonical = args.project ?? process.cwd()
  const store = new MemoryStore(root, canonical)

  switch (command) {
    case "paths": {
      console.log(`storage root:   ${root}`)
      console.log(`project dir:    ${store.dirFor("project")}  (slug ${projectSlug(canonical)})`)
      console.log(`global dir:     ${store.dirFor("global")}`)
      return
    }
    case "list": {
      console.log(renderList(await store.list()))
      return
    }
    case "save": {
      const [title, ...contentParts] = args.positional
      if (!title) throw new Error("usage: save <title> [content...] [--global]")
      const content = contentParts.join(" ").trim() || title
      const meta = await store.save({ title, content, scope: args.global ? "global" : "project" })
      console.log(`saved ${meta.id}`)
      return
    }
    case "read": {
      const id = args.positional[0]
      if (!id) throw new Error("usage: read <id>")
      const memory = await store.read(id)
      console.log(`# ${memory.title}\n(scope: ${memory.scope}, updated: ${memory.updated})\n\n${memory.content}`)
      return
    }
    case "delete": {
      const id = args.positional[0]
      if (!id) throw new Error("usage: delete <id>")
      await store.remove(id)
      console.log(`deleted ${id}`)
      return
    }
    default:
      throw new Error(`unknown command: ${String(command)}\nusage: cli.ts list|save|read|delete|paths [--root <dir>] [--project <dir>] [--global]`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
