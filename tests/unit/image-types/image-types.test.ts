import { describe, expect, test } from "bun:test"
import { imageMime, isRasterImagePath, isSvgPath } from "../../support/seams"

describe("image types", () => {
  test("knows the MIME type of image extensions, ignoring case", () => {
    expect(imageMime("assets/logo.PNG")).toBe("image/png")
    expect(imageMime("photo.jpeg")).toBe("image/jpeg")
    expect(imageMime("favicon.ico")).toBe("image/x-icon")
    expect(imageMime("icons/check.svg")).toBe("image/svg+xml")
  })

  test("has no MIME type for other files, extensionless names and dotfiles", () => {
    expect(imageMime("src/app.ts")).toBeUndefined()
    expect(imageMime("png")).toBeUndefined()
    expect(imageMime(".png")).toBeUndefined()
    expect(imageMime("images.d/readme")).toBeUndefined()
  })

  test("treats SVG apart from raster images", () => {
    expect(isSvgPath("a/b.SVG")).toBe(true)
    expect(isRasterImagePath("a/b.svg")).toBe(false)
    expect(isRasterImagePath("a/b.webp")).toBe(true)
    expect(isRasterImagePath("a/b.txt")).toBe(false)
  })
})
