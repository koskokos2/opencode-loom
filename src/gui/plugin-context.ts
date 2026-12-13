import type { RpcClient } from "@opencode/client"
import type { Plugin, SetupContext } from "@opencode/plugin/gui"
import type { Loom } from "../rpc"
import type { pluginIcons } from "./icons"
import type { pluginStores } from "./stores"

/** What the GUI plugin's `setup` receives, typed with the plugin's own stores and icons. */
export type GuiContext = SetupContext<Plugin.Declarations<typeof pluginStores, typeof pluginIcons>>
export type GuiStores = GuiContext["stores"]
export type LoomClient = RpcClient<typeof Loom>

export const SERVER = "sidecar"

// Startup retries while the plugin's server part may still be loading: 1s, 2s, 4s, then every 8s.
export const retryDelay = (attempt: number) => Math.min(1_000 * 2 ** attempt, 8_000)
