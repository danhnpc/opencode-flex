/**
 * Package integrity: every export target declared in package.json must exist
 * on disk. Guards against the plugin silently failing to load after a rename
 * (e.g. exports pointing at a file that is not there).
 */
import assert from "assert/strict"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { test } from "node:test"

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

test("package.json exports point at existing files", () => {
  const pkg = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"))
  assert.ok(pkg.exports, "package.json must declare exports")
  for (const [name, target] of Object.entries<string>(pkg.exports)) {
    assert.ok(
      existsSync(path.join(packageDir, target)),
      `export "${name}" points at missing file: ${target}`,
    )
  }
})

test("plugin entry loads and declares a stable id", async () => {
  const pkg = JSON.parse(readFileSync(path.join(packageDir, "package.json"), "utf8"))
  const entry = path.join(packageDir, pkg.exports["."])
  const mod = await import(pathToFileURL(entry).href)
  assert.equal(mod.default.id, "memory")
  assert.equal(typeof mod.default.setup, "function")
})
