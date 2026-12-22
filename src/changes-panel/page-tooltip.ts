// Match Desktop 2.5's tooltip timing in the embedded Chromium viewport.
// Keep one set of listeners across the toolbar and virtual rows.
export function pageTooltip() {
  const tip = document.createElement("div")
  tip.dataset.component = "tooltip-v2"
  tip.setAttribute("role", "tooltip")
  let owner: HTMLElement | undefined
  let timer: number | undefined
  let last = -Infinity
  // A button can disappear or change its text under the pointer, which sends no pointer event.
  const watcher = new MutationObserver(() => {
    if (!owner?.isConnected || !owner.dataset.tip) hide()
    else if (tip.textContent !== owner.dataset.tip) show()
  })
  function hide() {
    window.clearTimeout(timer)
    watcher.disconnect()
    if (tip.isConnected) last = performance.now()
    tip.remove()
    owner = undefined
  }
  function show() {
    if (!owner?.isConnected || !owner.dataset.tip) return hide()
    const box = owner.getBoundingClientRect()
    if (!box.width || !box.height) return hide()
    tip.textContent = owner.dataset.tip
    document.body.append(tip)
    watcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-tip"] })
    const x = box.left + (box.width - tip.offsetWidth) / 2
    const y = box.top - tip.offsetHeight - 4
    tip.style.position = "fixed"
    tip.style.left = `${Math.max(4, Math.min(x, innerWidth - tip.offsetWidth - 4))}px`
    tip.style.top = `${y >= 4 ? y : Math.min(box.bottom + 4, innerHeight - tip.offsetHeight - 4)}px`
  }
  function enter(event: PointerEvent | FocusEvent) {
    const target = event.target
    if (!(target instanceof Element)) return
    const trigger = target.closest<HTMLElement>("[data-tip]")
    if (!trigger || owner === trigger) return
    const keyboard = event.type === "focusin"
    if (keyboard && !target.matches(":focus-visible")) return
    hide()
    owner = trigger
    timer = window.setTimeout(show, keyboard || performance.now() - last < 300 ? 0 : 600)
  }
  function leave(event: PointerEvent | FocusEvent) {
    if (owner && (!(event.relatedTarget instanceof Node) || !owner.contains(event.relatedTarget))) hide()
  }
  const controller = new AbortController()
  const { signal } = controller
  document.addEventListener("pointerover", enter, { signal })
  document.addEventListener("pointerout", leave, { signal })
  document.addEventListener("focusin", enter, { signal })
  document.addEventListener("focusout", leave, { signal })
  document.addEventListener("pointerdown", hide, { signal })
  document.addEventListener("keydown", hide, { signal })
  document.addEventListener("scroll", hide, { capture: true, signal })
  window.addEventListener("resize", hide, { signal })
  window.addEventListener("blur", hide, { signal })
  return {
    hide,
    dispose() {
      hide()
      controller.abort()
    },
  }
}
