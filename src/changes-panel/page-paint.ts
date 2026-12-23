const SETTLE_MS = 500

/** Runs once what's in the page has reached the screen. A hidden page may get no frames, so it doesn't rely on them. */
export function painted(done: () => void) {
  let waiting = true
  const finish = () => {
    if (!waiting) return
    waiting = false
    window.clearTimeout(timer)
    done()
  }
  const timer = window.setTimeout(finish, 100)
  requestAnimationFrame(() => requestAnimationFrame(finish))
}

// Files further down keep their placeholder until they're scrolled to.
const loading = () =>
  Array.from(document.querySelectorAll(".wcp-loading, .wcp-placeholder")).some((el) => {
    const { top, bottom } = el.getBoundingClientRect()
    return bottom > 0 && top < window.innerHeight
  })

/** Runs once the view on screen has loaded, or after a moment if it's still reading. */
export function settled(done: () => void) {
  const until = performance.now() + SETTLE_MS
  const look = () => {
    if (performance.now() < until && loading()) return void window.setTimeout(look, 16)
    painted(done)
  }
  look()
}
