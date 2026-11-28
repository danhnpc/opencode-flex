import { onCleanup } from "solid-js"
import {
  Command,
  ComposerPill,
  MenuItem,
  Panel,
  Style,
  TitlebarItem,
  createKeyed,
  type Command as CommandType,
  type ComposerPillRow,
  type ComposerPillView,
  type PanelTab,
  type Plugin,
} from "@opencode/plugin/gui"
import { SessionsView } from "./view"
import { UsageView } from "./usage"
import { SystemView } from "./system"
import type { definition } from "./definition"
import {
  agentFor,
  DEFAULT_MODE,
  MODES,
  modeFromSession,
  permissionsFor,
  type FlexMode,
} from "../core/mode"

const TAB = "sessions"
const USAGE_TAB = "usage"
const SYSTEM_TAB = "system"

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const key = () => `${ctx.id}:${TAB}`
  const usageKey = () => `${ctx.id}:${USAGE_TAB}`
  const systemKey = () => `${ctx.id}:${SYSTEM_TAB}`

  const iconFor = (mode: FlexMode) =>
    mode === "plan"
      ? "checklist"
      : mode === "manual"
        ? "edit"
        : "chevron-double-right"

  /** Sessions we never touched keep OpenCode's native allow-all behaviour,
   * which is exactly what the "auto" label means. */
  const modeOf = (sessionID: string): FlexMode =>
    ctx.stores.modes.value.byId[sessionID] ?? DEFAULT_MODE

  const applyMode = (sessionID: string, mode: FlexMode) => {
    const client = ctx.client
    void Promise.all([
      client.session.switchAgent({ sessionID, agent: agentFor(mode) }),
      client.session.update({
        sessionID,
        permissions: permissionsFor(mode),
      }),
    ]).catch(() => ctx.toast.show({ title: ctx.t("mode.error") }))
  }

  const setMode = (sessionID: string, mode: FlexMode) => {
    ctx.stores.modes.set({
      byId: { ...ctx.stores.modes.value.byId, [sessionID]: mode },
    })
    applyMode(sessionID, mode)
  }

  const tab: PanelTab = {
    id: TAB,
    get title() {
      return ctx.t("panel.title")
    },
    // Always in the side strip, first, and never closed or dragged.
    pinned: true,
    closable: false,
    fallback: true,
  }

  ctx.add(Panel, {
    id: TAB,
    region: "side",
    list: () => [tab],
    render: () => <SessionsView />,
  })

  ctx.add(Panel, {
    id: USAGE_TAB,
    region: "side",
    list: (): PanelTab[] => [
      {
        id: USAGE_TAB,
        get title() {
          return ctx.t("usage.title")
        },
        closable: "hover",
      },
    ],
    render: () => <UsageView />,
  })

  ctx.add(Panel, {
    id: SYSTEM_TAB,
    region: "side",
    list: (): PanelTab[] => [
      {
        id: SYSTEM_TAB,
        get title() {
          return ctx.t("system.title")
        },
        closable: "hover",
      },
    ],
    render: () => <SystemView />,
  })

  ctx.add(
    Command,
    (): CommandType => ({
      id: "open",
      title: ctx.t("command.open"),
      group: ctx.t("command.group"),
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(key(), session, { tab: "select" })
      },
    }),
  )

  ctx.add(MenuItem, (): MenuItem => ({
    menu: "session.panel",
    id: "open",
    title: ctx.t("panel.title"),
    order: 60,
    run: () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(key(), session, { tab: "select" })
    },
  }))

  ctx.add(
    Command,
    (): CommandType => ({
      id: "open-system",
      title: ctx.t("command.system"),
      group: ctx.t("command.group"),
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(systemKey(), session, { tab: "select" })
      },
    }),
  )

  ctx.add(MenuItem, (): MenuItem => ({
    menu: "session.panel",
    id: "system",
    title: ctx.t("system.title"),
    icon: "monitor",
    order: 62,
    run: () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(systemKey(), session, { tab: "select" })
    },
  }))

  ctx.add(
    Command,
    (): CommandType => ({
      id: "open-usage",
      title: ctx.t("command.usage"),
      group: ctx.t("command.group"),
      run: () => {
        const session = ctx.sessions.current()
        if (session) ctx.layout.open(usageKey(), session, { tab: "select" })
      },
    }),
  )

  ctx.add(MenuItem, (): MenuItem => ({
    menu: "session.panel",
    id: "usage",
    title: ctx.t("usage.title"),
    icon: "window-analytics",
    order: 61,
    run: () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(usageKey(), session, { tab: "select" })
    },
  }))

  ctx.add(TitlebarItem, (): TitlebarItem => ({
    id: "open",
    label: ctx.t("panel.title"),
    run: () => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(key(), session, { tab: "select" })
    },
  }))

  /** The store is only a cache of what we asked for. When a session arrives
   * with an agent or permission set we did not choose (restored after a
   * restart, changed elsewhere, created by another tool), follow the real
   * state so the pill never claims a mode the session is not in. */
  const reconcile = async (sessionID: string) => {
    try {
      const info = await ctx.client.session.get({ sessionID })
      const actual = modeFromSession(
        (info as { agent?: string }).agent,
        (info as { permissions?: unknown }).permissions,
      )
      if (ctx.stores.modes.value.byId[sessionID] !== actual) {
        ctx.stores.modes.set({
          byId: { ...ctx.stores.modes.value.byId, [sessionID]: actual },
        })
      }
    } catch {
      // A session that vanished mid-route keeps its stored label.
    }
  }

  // "Tu mo": whenever a session is routed, make sure our pinned tab is selected.
  createKeyed(
    () => ctx.sessions.current()?.id,
    (sessionID) => {
      const session = ctx.sessions.current()
      if (session) ctx.layout.open(key(), session, { tab: "select" })
      if (sessionID) void reconcile(sessionID)
    },
  )

  // The mode pill above the composer, mirroring Claude Code's mode switcher.
  ctx.add(ComposerPill, {
    id: "mode",
    order: 10,
    show: (input): ComposerPillView => {
      const sessionID = input.session.id
      const current = modeOf(sessionID)
      return {
        // The host owns the capsule, so the dropdown caret comes from the text:
        // it makes the pill read as a picker, like the model and effort controls.
        label: `${ctx.t(`mode.${current}.label`)} ▾`,
        icon: iconFor(current),
        title: ctx.t("mode.title"),
        rows: MODES.map(
          (mode): ComposerPillRow => ({
            id: mode,
            label: ctx.t(`mode.${mode}.label`),
            detail: ctx.t(`mode.${mode}.detail`),
            icon: iconFor(mode),
            run: () => setMode(sessionID, mode),
          }),
        ),
      }
    },
  })

  // The official ComposerPill registry renders its pills in the row ABOVE the
  // composer. The mode belongs next to the model / effort pickers, which live
  // inside `form[data-component="composer"] [data-slot="composer-controls"]`.
  // Move the plugin pill strip into that toolbar. This uses the app's own
  // data-slot (verified on 2.2.5) and degrades gracefully: if a future release
  // changes the selector, the pill simply stays in its original row.
  ctx.add(
    Style,
    `
[data-component="session-plugin-pills"][data-flex-relocated="true"] {
  order: 1;
  gap: 6px;
  margin-inline: 4px 2px;
}
/* The host paints this capsule as a raised box. Inside the composer's control
   row it should read like the app's own ghost pickers: 28px tall, no fill, no
   shadow, tighter padding. The capsule element is the one carrying
   data-slot="session-plugin-pill" (and data-component-pill="true"). */
[data-component="session-plugin-pills"][data-flex-relocated="true"] [data-slot="session-plugin-pill"] {
  height: 28px;
  padding-inline: 8px;
  gap: 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  font-weight: 440;
  outline: none;
}
/* Keep a hint of fill while its menu is open, so the pill stays discoverable. */
[data-component="session-plugin-pills"][data-flex-relocated="true"] [data-slot="session-plugin-pill"][data-expanded="true"] {
  background: rgba(127, 127, 127, 0.14);
}
/* The host re-draws its raised box on hover, with a more specific selector
   than the static rule above. Match that chain, then take the edge away, so
   only the host's own hover fill stays — which is what the ghost pickers do. */
[data-component="session-plugin-pills"][data-flex-relocated="true"]
  [data-slot="session-plugin-pill"]:hover:not(:active):not([data-expanded="true"]),
[data-component="session-plugin-pills"][data-flex-relocated="true"]
  [data-slot="session-plugin-pill"]:active,
[data-component="session-plugin-pills"][data-flex-relocated="true"]
  [data-slot="session-plugin-pill"]:focus-visible {
  border: none;
  border-color: transparent;
  box-shadow: none;
  outline: none;
}
`.trim(),
  )

  const relocate = () => {
    if (typeof document === "undefined") return
    const pills = document.querySelector<HTMLElement>(
      '[data-component="session-plugin-pills"]',
    )
    const controls = document.querySelector<HTMLElement>(
      'form[data-component="composer"] [data-slot="composer-controls"] > div',
    )
    if (!pills || !controls || pills.parentElement === controls) return
    pills.dataset.flexRelocated = "true"
    controls.appendChild(pills)
  }

  let queued = false
  const observer = new MutationObserver(() => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      relocate()
    })
  })
  const watch = () => {
    relocate()
    const root =
      document.querySelector('[data-component="session-composer-dock"]') ??
      document.body
    observer.observe(root, { childList: true, subtree: true })
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", watch, { once: true })
  } else {
    queueMicrotask(watch)
  }
  onCleanup(() => observer.disconnect())

  // Shift+Tab cycles plan -> manual -> auto, like Claude Code.
  ctx.add(
    Command,
    (): CommandType => ({
      id: "cycle-mode",
      title: ctx.t("mode.cycle"),
      group: ctx.t("command.group"),
      bind: "shift+tab",
      editable: true,
      run: () => {
        const session = ctx.sessions.current()
        if (!session || session.pending) return
        const current = modeOf(session.id)
        const next = MODES[(MODES.indexOf(current) + 1) % MODES.length]
        setMode(session.id, next)
      },
    }),
  )
}
