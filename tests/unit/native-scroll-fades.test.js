import { expect, test } from "bun:test"
import { edges } from "../../gui/scroll-fades"

test("a fitting list clears both edges even with a stale scroll position", () => {
  expect(edges(80, 0, 2)).toBe(0)
  expect(edges(0, 2, 2)).toBe(0)
  expect(edges(NaN, 100, 2)).toBe(0)
  expect(edges(40, Infinity, 2)).toBe(0)
})

test("vertical fades tolerate two points of rounding and hide the reached edge during overscroll", () => {
  expect(edges(-12, 100, 2)).toBe(2)
  expect(edges(2, 100, 2)).toBe(2)
  expect(edges(2.5, 100, 2)).toBe(3)
  expect(edges(97.5, 100, 2)).toBe(3)
  expect(edges(98, 100, 2)).toBe(1)
  expect(edges(115, 100, 2)).toBe(1)
})

test("project and icon strips reveal each fade after one point", () => {
  expect(edges(1, 50, 1)).toBe(2)
  expect(edges(1.5, 50, 1)).toBe(3)
  expect(edges(49, 50, 1)).toBe(1)
})
