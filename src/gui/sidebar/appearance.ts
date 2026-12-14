import { createEffect } from "solid-js"
import { setFolderFontSize, setMarqueeEnabled } from "../scrolling-text"
import type { GuiStores } from "../plugin-context"

export function applyAppearance(stores: GuiStores) {
  createEffect(() => setMarqueeEnabled(stores.marquee.value.enabled))
  createEffect(() => {
    const px = stores.folderSize.value.px
    setFolderFontSize(px)
    const style = document.documentElement.style
    style.setProperty("--wts-folder-size", `${px}px`)
    style.setProperty("--wts-folder-tracking", px > 13 ? `${(-0.005 * (px - 13)).toFixed(3)}em` : "0")
    style.setProperty("--wts-folder-icon-top", `${Math.max(0.5, (px * 1.25 - 14) / 2).toFixed(1)}px`)
    style.setProperty("--wts-folder-line-height", `${Math.max(16, Math.round(px * 1.25))}px`)
  })
}
