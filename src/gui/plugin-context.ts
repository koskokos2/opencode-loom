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
