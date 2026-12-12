function mountQueueSort(container, options) {
  const icon = (name) =>
    `<svg width="16" height="16" aria-hidden="true"><use href="#i-sort-${name === "Smallest diff" ? "diff" : name.toLowerCase()}"/></svg>`
  container.innerHTML = `<button type="button" aria-haspopup="menu" aria-expanded="false"></button>`
  const trigger = container.firstElementChild
  const menu = document.createElement("div")
  menu.className = "wpr-menu"
  menu.setAttribute("role", "menu")
  menu.setAttribute("aria-label", "Sort by")
  menu.innerHTML = options
    .map(
      (name) =>
        `<button type="button" role="menuitemradio" tabindex="-1" class="wpr-merge-option" value="${name}">${icon(name)}${name}<span class="wts-spacer"></span><span aria-hidden="true">✓</span></button>`,
    )
    .join("")
  const items = Array.from(menu.children)
  function update(value) {
    trigger.value = value
    trigger.title = `Sort by: ${value}`
    trigger.setAttribute("aria-label", trigger.title)
    trigger.innerHTML = icon(value)
    for (const item of items) {
      item.setAttribute("aria-checked", String(item.value === value))
      item.lastElementChild.hidden = item.value !== value
    }
  }
  function toggle(open) {
    trigger.setAttribute("aria-expanded", String(open))
    if (!open) return menu.remove()
    container.append(menu)
    menu.querySelector('[aria-checked="true"]').focus({ preventScroll: true })
  }
  trigger.onclick = () => toggle(!menu.isConnected)
  for (const item of items)
    item.onclick = () => {
      update(item.value)
      trigger.focus()
      toggle(false)
      trigger.dispatchEvent(new Event("change"))
    }
  container.onfocusout = (event) => {
    if (!container.contains(event.relatedTarget)) toggle(false)
  }
  container.onkeydown = (event) => {
    if (menu.isConnected && ["Escape", "Tab"].includes(event.key)) {
      trigger.focus()
      toggle(false)
      if (event.key === "Tab") return
    } else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
      if (!menu.isConnected) toggle(true)
      else
        items[
          (items.indexOf(document.activeElement) + items.length + (event.key === "ArrowDown" ? 1 : -1)) % items.length
        ].focus()
    } else return
    event.stopPropagation()
    event.preventDefault()
  }
  update(options[0])
  return {
    get value() {
      return trigger.value
    },
    set value(value) {
      update(value)
    },
    set onchange(fn) {
      trigger.onchange = fn
    },
  }
}
