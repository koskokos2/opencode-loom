// Desktop caps both one message and a drain of messages from the page at
// 1 MiB. Keep one fragment in flight per direction. Leave room for ACKs,
// the JSON envelope and backslashes added by the host's own serialization.
const fragmentLimit = 192 * 1024
// One image comparison: two sides of up to 8 MB each, in base64.
const messageLimit = 24 * 1024 * 1024
// The page loads at most two comparisons and three diffs at once, so their replies always fit.
const queueLimit = 64 * 1024 * 1024
const queueCount = 32
const maxParts = Math.ceil(messageLimit / (fragmentLimit - 1))

type Frame = {
  v: 1
  scope: number
  seq: number
  part: number
} & ({ kind: "ack" } | { kind: "part"; last: boolean; text: string })

type Hooks = {
  post: (frame: Frame) => boolean
  receive: (body: unknown) => void
  fail: (message: string) => void
  delay: (ms: number, fn: () => void) => () => void
}

function frame(value: unknown): value is Frame {
  if (!value || typeof value !== "object") return false
  const f = value as Partial<Frame>
  return (
    f.v === 1 &&
    Number.isSafeInteger(f.scope) &&
    typeof f.seq === "number" &&
    Number.isSafeInteger(f.seq) &&
    f.seq > 0 &&
    typeof f.part === "number" &&
    Number.isInteger(f.part) &&
    f.part >= 0 &&
    f.part < maxParts &&
    (f.kind === "ack" ||
      (f.kind === "part" &&
        typeof f.last === "boolean" &&
        typeof f.text === "string" &&
        f.text.length > 0 &&
        f.text.length <= fragmentLimit))
  )
}

// A scope lives for exactly one binding of the renderer to a session and
// tab. Rebinding discards both queues, including pending acknowledgements.
export function createChannel(scope: number, hooks: Hooks) {
  const queue: string[] = []
  let queued = 0
  let seq = 1
  let part = 0
  let offset = 0
  let end = 0
  let attempts = 0
  let incoming = 1
  let length = 0
  const chunks: string[] = []
  let stopped = false
  let cancel: (() => void) | undefined
  let abandon: (() => void) | undefined

  function close() {
    stopped = true
    cancel?.()
    abandon?.()
    queue.length = chunks.length = 0
  }
  function fail(message: string) {
    if (stopped) return
    close()
    hooks.fail(message)
  }
  function post(packet: Frame) {
    try {
      if (hooks.post(packet)) return true
    } catch {
      // Desktop may have closed the embed between enqueue and dispatch.
    }
    fail("Changes could not reach the renderer.")
    return false
  }
  function dispatch() {
    if (stopped || !queue.length) return
    if (++attempts > 3) return fail("Changes stopped responding.")
    const value = queue[0]
    // JSON.stringify already escaped control characters and unpaired
    // surrogates. A remaining UTF-16 unit needs at most three UTF-8 bytes
    // (four per code point on hosts with scalar strings).
    end = Math.min(offset + fragmentLimit, value.length)
    const tail = value.charCodeAt(end - 1)
    if (tail >= 0xd800 && tail <= 0xdbff && end < value.length) end--
    cancel = hooks.delay(2500, dispatch)
    post({ v: 1, kind: "part", scope, seq, part, last: end === value.length, text: value.slice(offset, end) })
  }
  function send(body: unknown) {
    if (stopped || queue.length >= queueCount) return false
    let value: string
    try {
      value = JSON.stringify(body)
    } catch {
      return false
    }
    if (!value || value.length > messageLimit || queued + value.length > queueLimit) return false
    queued += value.length
    queue.push(value)
    if (queue.length === 1) dispatch()
    return !stopped
  }
  function receive(packet: unknown) {
    if (stopped || !frame(packet) || packet.scope !== scope) return
    if (packet.kind === "ack") {
      if (!queue.length || packet.seq !== seq || packet.part !== part) return
      cancel?.()
      attempts = 0
      if (end === queue[0].length) {
        queued -= queue[0].length
        queue.shift()
        offset = part = 0
        seq++
      } else {
        offset = end
        part++
      }
      dispatch()
      return
    }
    if (packet.seq > incoming || (packet.seq === incoming && packet.part > chunks.length)) return
    const ack: Frame = { v: 1, kind: "ack", scope, seq: packet.seq, part: packet.part }
    if (packet.seq < incoming || packet.part < chunks.length) {
      // Only repeat the receipt. Replaying the body could repeat an action.
      post(ack)
      return
    }
    length += packet.text.length
    if (length > messageLimit) return fail("Changes received an oversized response.")
    chunks.push(packet.text)
    abandon?.()
    if (!packet.last) {
      abandon = hooks.delay(10000, () => fail("Changes received an incomplete response."))
      post(ack)
      return
    }
    let body: unknown
    try {
      body = JSON.parse(chunks.join(""))
    } catch {
      return fail("Changes received an invalid response.")
    }
    chunks.length = length = 0
    incoming++
    if (post(ack)) hooks.receive(body)
  }
  return { send, receive, close }
}
