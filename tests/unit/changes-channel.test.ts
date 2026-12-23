import { expect, test } from "bun:test"
import { createChannel } from "../../src/changes-panel/channel"

type Packet = Parameters<Parameters<typeof createChannel>[1]["post"]>[0]

function peer(scope = 1) {
  const timers = new Set<() => void>()
  const messages: unknown[] = []
  const errors: string[] = []
  const packets: Packet[] = []
  const channel = createChannel(scope, {
    post(packet) {
      packets.push(packet)
      return true
    },
    receive(body) {
      messages.push(body)
    },
    fail(message) {
      errors.push(message)
    },
    delay(_ms, fn) {
      timers.add(fn)
      return () => timers.delete(fn)
    },
  })
  function expire() {
    for (const fn of [...timers]) {
      timers.delete(fn)
      fn()
    }
  }
  return { ...channel, expire, timers, packets, messages, errors }
}

test("a large Unicode diff round-trips in order, with one fragment outstanding and each packet below Desktop's cap", () => {
  const a = peer()
  const b = peer()
  const body = {
    files: Array.from({ length: 9 }, (_, i) => ({ path: `${i}-<notes>.ts`, patch: '中文🌲\n\t"\\'.repeat(45000) })),
  }
  expect(Buffer.byteLength(JSON.stringify(body))).toBeGreaterThan(4 * 1024 * 1024)
  expect(a.send(body)).toBe(true)
  expect(a.send("next")).toBe(true)
  while (a.packets.length) {
    expect(a.packets.length).toBe(1)
    const packet = a.packets.shift()!
    expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThan(1024 * 1024)
    if (packet.kind === "part") expect(packet.text).not.toMatch(/[\ud800-\udbff]$/)
    b.receive(JSON.parse(JSON.stringify(packet)))
    a.receive(b.packets.shift())
  }
  expect(b.messages).toEqual([body, "next"])
  expect(a.timers.size + b.timers.size).toBe(0)
})

test("two image comparisons at the size limit cross together, with a cap on what waits", () => {
  const a = peer()
  const b = peer()
  const side = "a".repeat(Math.ceil((8 * 1024 * 1024) / 3) * 4)
  const images = [1, 2].map((id) => ({ id, value: { old: { data: side }, new: { data: side } } }))
  for (const image of images) expect(a.send(image)).toBe(true)
  expect(a.send(images[0])).toBe(false)
  while (a.packets.length) {
    b.receive(a.packets.shift())
    a.receive(b.packets.shift())
  }
  expect(b.messages.map((message) => (message as { id: number }).id)).toEqual([1, 2])
  expect((b.messages[1] as (typeof images)[0]).value.new.data).toHaveLength(side.length)
  expect(a.errors.concat(b.errors)).toEqual([])
  expect(a.send(images[0])).toBe(true)
  a.close()
})

test("dropped data, repeated receipts and a lost final receipt never repeat delivery", () => {
  const a = peer()
  const b = peer()
  const body = "a".repeat(240000)
  a.send(body)
  const dropped = a.packets.shift()
  a.expire()
  b.receive(a.packets.shift())
  b.receive(dropped)
  a.receive(b.packets.shift())
  a.receive(b.packets.shift())
  expect(a.packets).toHaveLength(1)
  b.receive(a.packets.shift())
  b.packets.shift()
  a.expire()
  b.receive(a.packets.shift())
  a.receive(b.packets.shift())
  expect(b.messages).toEqual([body])
  expect(a.timers.size + b.timers.size).toBe(0)
})

test("stale scopes, malformed and out-of-order traffic cannot complete an action", () => {
  const old = peer()
  const current = peer(2)
  old.send({ action: "refresh" })
  const [packet] = old.packets
  for (const item of [
    null,
    {},
    packet,
    { ...packet, scope: 2, v: 0 },
    { ...packet, scope: 2, seq: 2 },
    { ...packet, scope: 2, part: 1 },
    { ...packet, scope: 2, text: 4 },
  ])
    current.receive(item)
  expect(current.packets).toHaveLength(0)
  current.receive({ ...packet, scope: 2, text: "{" })
  expect(current.errors).toHaveLength(1)
  current.receive({ ...packet, scope: 2 })
  expect(current.messages).toHaveLength(0)
  old.close()
  old.expire()
  expect(old.packets).toHaveLength(1)
})

test("partial messages expire, full queues reject work, and a missing peer has a bounded retry budget", () => {
  const a = peer()
  const b = peer()
  expect(a.send("a".repeat(24 * 1024 * 1024))).toBe(false)
  expect(a.send("a".repeat(200000))).toBe(true)
  for (let i = 0; i < 31; i++) expect(a.send(i)).toBe(true)
  expect(a.send(32)).toBe(false)
  b.receive(a.packets[0])
  b.expire()
  expect(b.messages).toEqual([])
  expect(b.errors).toHaveLength(1)
  for (let i = 0; i < 10; i++) a.expire()
  expect(a.errors).toHaveLength(1)
  expect(a.packets).toHaveLength(3)
  expect(a.send("after close")).toBe(false)
})
