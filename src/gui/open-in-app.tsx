import { createMemo, createSignal } from "solid-js"
import { type OpenApp, openAppsFor } from "./open-apps"
import type { GuiContext, GuiStores } from "./plugin-context"

export type OpenInAppDeps = {
  ctx: GuiContext
  stores: GuiStores
}

export function createOpenInApp(deps: OpenInAppDeps) {
  const { ctx, stores } = deps

  const desktopApps = ctx.desktop ? openAppsFor(ctx.desktop.os) : []
  const [installedApps, setInstalledApps] = createSignal<Set<string>>()
  if (ctx.desktop) {
    const desktop = ctx.desktop
    void Promise.all(
      desktopApps.map(async (app) =>
        app.reveal || !app.openWith
          ? app.id
          : (await desktop.installed(app.openWith).catch(() => false))
            ? app.id
            : undefined,
      ),
    ).then((ids) => setInstalledApps(new Set(ids.filter((id): id is string => !!id))))
  }
  const availableOpenApps = createMemo(() => {
    const installed = installedApps()
    const selected = stores.openIn.value.app
    if (!installed) return desktopApps
    return desktopApps.filter((app) => installed.has(app.id) || app.id === selected)
  })
  const automaticOpenApp = createMemo(() => {
    const installed = installedApps()
    const id = installed?.has("cursor") ? "cursor" : installed?.has("vscode") ? "vscode" : undefined
    return desktopApps.find((app) => app.id === id)
  })
  const selectedOpenApp = () => {
    const selected = stores.openIn.value.app
    return selected === "auto" ? automaticOpenApp() : desktopApps.find((app) => app.id === selected)
  }
  const openInApp = async (path: string, app: OpenApp) => {
    const desktop = ctx.desktop
    if (!desktop) return
    try {
      if (app.reveal) {
        const ok = await desktop.reveal(path)
        if (!ok) ctx.toast.show({ variant: "error", title: ctx.t("openIn.failed", { app: app.label }) })
      } else {
        await desktop.launch(path, app.openWith)
      }
    } catch (cause) {
      ctx.toast.show({
        variant: "error",
        title: ctx.t("openIn.failed", { app: app.label }),
        description: cause instanceof Error ? cause.message : undefined,
      })
    }
  }
  // With a file, editors open it and the file manager selects it; terminals offer nothing, since launching a file
  // with a terminal app runs it.
  const openInAction = (directory: string, file?: string) => {
    const app = selectedOpenApp()
    if (!app || !ctx.desktop || (file && app.terminal)) return undefined
    const path = file ? `${directory.replace(/[\\/]+$/, "")}/${file}` : directory
    return {
      label: ctx.t("openIn.menu", { app: app.label }),
      icon: app.reveal ? ("folder" as const) : app.terminal ? ("terminal" as const) : ctx.icons.openIn,
      run: () => void openInApp(path, app),
    }
  }
  return { automaticOpenApp, availableOpenApps, desktopApps, installedApps, openInAction, openInApp, selectedOpenApp }
}
