# opencode-memory

An [OpenCode](https://opencode.ai) V2 plugin that gives the assistant **explicit long-term memory** as **local Markdown files** — organized per project plus a global scope for cross-project preferences.

- **Explicit only.** Memories are saved when you ask the assistant to remember/save/note something (including natural-language phrasings like "keep in mind…", "don't forget that…"). The plugin never auto-extracts memories from ordinary conversation.
- **Local Markdown.** Every memory is a plain `.md` file with a small JSON frontmatter block. No database, no network, no model call for persistence.
- **Available in future sessions.** A compact index of saved memories is injected into the agent's instructions so later sessions know what exists.
- **Managed in place.** Tools (`memory_save`, `memory_list`, `memory_read`, `memory_delete`) and model-free commands (`/remember`, `/memories`, `/forget`) cover the whole lifecycle.

This is a standalone plugin package — independent of the `flex-session-bridge` plugin that lives at the repository root.

## Install

### Option A — local directory (recommended while the plugin lives in this repo)

Add the directory to `plugins` in your OpenCode config. Global (`~/.config/opencode/opencode.jsonc`) makes it available in every project:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["D:/opencode-flex/plugins/opencode-memory"]
}
```

Project-local (create `opencode.jsonc` in the project root):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./plugins/opencode-memory"]
}
```

If you place the plugin in a location where `@opencode/plugin` is not resolvable through parent `node_modules` folders, run `npm install` once inside `plugins/opencode-memory/`.

### Option B — publish / install as a package

Run `npm publish` from this folder, then reference it by name:

```jsonc
{ "plugins": ["opencode-memory"] }
```

The running background service picks up the plugin on its next start (`opencode service restart`) or when a fresh server spawns; a long-running service may not hot-swap a newly added plugin entry.

## Use

With the model (natural language):

- "Remember that deploys go through `deploy.ps1`." → the assistant calls `memory_save`.
- "Remember in every project that I prefer concise answers." → saved with scope `global`.
- "What do you remember about deploys?" → `memory_read` / `memory_list`.
- "Forget the deploy memory." → `memory_delete` (confirms first).

Without the model (deterministic commands):

- `/remember [--global] <text>` — save a memory immediately.
- `/memories` — list everything with IDs.
- `/forget <id>` — delete by ID.

Without OpenCode (verification/scripting):

```sh
node src/cli.ts paths
node src/cli.ts save "Title" "content" [--global] [--root <dir>] [--project <dir>]
node src/cli.ts list
node src/cli.ts read <id>
node src/cli.ts delete <id>
```

## Storage

Default root: `<data>/opencode/memory` (honours `XDG_DATA_HOME`; on Windows typically `~/.local/share/opencode/memory`). Override with the `directory` option.

```
<root>/global/<YYYY-MM-DD>-<title-slug>-<hex>.md     cross-project preferences
<root>/projects/<project-slug>/<...>.md              project-scoped memories
```

Each file:

```markdown
---
{
  "title": "Deploy process",
  "scope": "project",
  "created": "2026-11-27T18:44:42.569Z",
  "updated": "2026-11-27T18:44:42.569Z",
  "project": "C:\\path\\to\\project"
}
---

Deploys go through the `deploy.ps1` script.
```

Memories are identified as `<scope>/<filename-without-.md>`, e.g. `project/2026-11-27-deploy-process-facf62d3`. Use that **whole scoped id**, including the `project/` or `global/` prefix, for `/forget <id>`, `read` and `delete`.

### Caveats

- **Project identity depends on the exact path text.** `projectSlug` hashes the
  canonical directory, so `D:\a\b` and `D:/a/b` land in **different** buckets.
  The app always passes the same canonical form, so this only bites the CLI:
  pass `--project` exactly as the app stores it (on Windows, backslashes) or
  `list` reports `No saved memories` while the files are still there. Check with
  `node src/cli.ts paths`.
- Verified against OpenCode 2.4.3: 20/20 unit tests, plus `/remember`,
  `/memories` and `/forget` run end-to-end through `POST /api/session/<id>/command`
  on the desktop's own server.

## Configuration

Pass options via the object form:

```jsonc
{
  "plugins": [
    {
      "package": "D:/opencode-flex/plugins/opencode-memory",
      "options": {
        "directory": "D:/my-memories", // storage root (optional)
        "inject": true,               // inject memory index into agent context (default true)
        "indexLimit": 50,             // max entries in the injected index (default 50)
        "defaultScope": "project"     // scope used by /remember without --global (default "project")
      }
    }
  ]
}
```

## How it works

- **Server part** (`server.ts`, entry `.`) runs in the OpenCode server and registers:
  - tools under the `memory` namespace: `save`, `list`, `read`, `delete` (`ctx.tool.transform`);
  - a `context` session hook that pushes a compact memory index into the agent's system instructions (`ctx.session.hook("context", …)`);
  - the `/remember`, `/memories`, `/forget` commands (`ctx.command.transform`).
- **Store** (`src/store.ts`) is dependency-free Node stdlib: frontmatter parsing, slugification, atomic-enough single-file writes, path-traversal-safe ID handling.

## Tests and verification

```sh
# from the repository root (or anywhere with node on PATH)
node node_modules/typescript/bin/tsc -p plugins/opencode-memory/tsconfig.json   # typecheck
node --test plugins/opencode-memory/test/store.test.ts `
          plugins/opencode-memory/test/plugin.test.ts `
          plugins/opencode-memory/test/load.test.ts                             # 20 tests
```

- `store.test.ts` — roundtrips, scopes, sorting, malformed-file tolerance, slug/ID validation, `XDG_DATA_HOME` handling, index rendering.
- `plugin.test.ts` — mocked plugin context: registration of 4 tools + 3 commands + context hook, `inject: false` behavior, tool/command execution against a temp store.
- `load.test.ts` — package integrity: every `exports` target exists, entry module loads with `id: "memory"`.

End-to-end smoke test (isolated server, verified during development):

```sh
$env:XDG_CONFIG_HOME = "<tmp>\config"; $env:XDG_DATA_HOME = "<tmp>\data"
# config: { "plugins": ["D:/opencode-flex/plugins/opencode-memory"] }
opencode --standalone --print-logs run "Remember that deploys go through deploy.ps1."
# -> "loading plugin id=D:/opencode-flex/plugins/opencode-memory" in the log
# -> memory file created under <tmp>\data\opencode\memory\projects\<slug>\
# a second `run` recalls it via the injected index and memory_read
```

## Limitations (MVP)

- **Intent detection is model-driven, not automatic.** Saving happens when the model decides to call `memory_save` based on your request and the tool description. The plugin deliberately performs **no keyword matching or conversation scanning** — a rule-based intent detector would mis-save on broad matches. If a model ignores an explicit request to remember something, use `/remember`, which always works and never involves a model.
- **Recall is index-based.** Future sessions see titles + IDs, not full contents; the model reads details on demand with `memory_read`. Very large memory counts are capped in the injected index (`indexLimit`).
- **No deduplication or editing.** Saving the same fact twice creates two files; delete one manually or via `memory_delete`.
- **No cross-device sync.** Memories live on one machine in one data root.
- **Deletion is permanent.** Files are removed directly; there is no trash or version history.
