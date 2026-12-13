import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { decorateMarkdown } from "../../support/seams"

// Bun runs every test file in one process, so the DOM globals exist only while this file runs. Clicks the plugin
// leaves to the page would make happy-dom follow the link over the network, so navigation and loading are off and any
// request it still tries is answered locally and fails the test.
const requests: string[] = []
beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://localhost/",
    settings: {
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
        disableFallbackToSetURL: true,
      },
      disableJavaScriptFileLoading: true,
      enableCSSFileLoading: false,
      enableImageFileLoading: false,
      enableIframePageLoading: false,
      handleDisabledFileLoadingAsSuccess: true,
      fetch: {
        interceptor: {
          beforeAsyncRequest: async ({ request, window }) => {
            requests.push(request.url)
            return new window.Response("", { status: 503 })
          },
          beforeSyncRequest: ({ request, window }) => {
            requests.push(request.url)
            const headers = new window.Headers()
            return {
              status: 503,
              statusText: "Blocked",
              ok: false,
              url: request.url,
              redirected: false,
              headers,
              body: null,
            }
          },
        },
      },
    },
  }),
)
afterAll(() => GlobalRegistrator.unregister())

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const disposers: (() => void)[] = []
afterEach(async () => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.innerHTML = ""
  await settle()
  expect(requests.splice(0)).toEqual([])
})

async function render(html: string, options: { repo?: string; afterRender?: () => void } = {}) {
  const root = document.createElement("div")
  root.innerHTML = html
  document.body.append(root)
  const opened: string[] = []
  const decorated = decorateMarkdown(root, {
    repo: () => options.repo,
    open: (url) => opened.push(url),
    afterRender: options.afterRender,
  })
  disposers.push(decorated.dispose)
  await settle()
  return { root, opened, ...decorated }
}

const click = (target: Element, button = 0) => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button })
  target.dispatchEvent(event)
  return event
}

describe("decorateMarkdown alerts", () => {
  test("turns a blockquote opening with an alert marker into a titled alert", async () => {
    const { root } = await render("<blockquote><p>[!WARNING]<br>Be careful</p></blockquote>")
    const quote = root.querySelector("blockquote")!
    expect(quote.dataset.alert).toBe("warning")
    const title = quote.firstElementChild!
    expect(title.className).toBe("wpr-alert-title")
    expect(title.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 16 16")
    expect(title.textContent).toBe("Warning")
    expect(quote.querySelector("p:not(.wpr-alert-title)")?.innerHTML).toBe("Be careful")
  })

  test("drops the paragraph that held only the marker", async () => {
    const { root } = await render("<blockquote><p>[!tip]</p><p>Use the cache.</p></blockquote>")
    const quote = root.querySelector("blockquote")!
    expect(quote.dataset.alert).toBe("tip")
    expect([...quote.children].map((child) => child.textContent)).toEqual(["Tip", "Use the cache."])
  })

  test("keeps a marker-only paragraph that holds an image", async () => {
    const { root } = await render('<blockquote><p>[!NOTE]<img src="a.png"></p></blockquote>')
    expect(root.querySelectorAll("blockquote p")).toHaveLength(2)
    expect(root.querySelector("blockquote img")).not.toBeNull()
  })

  test("leaves ordinary quotes alone", async () => {
    const html =
      "<blockquote><p>Just a quote [!NOTE]</p></blockquote>" +
      "<blockquote><ul><li>[!NOTE]</li></ul></blockquote>" +
      "<blockquote><p><em>[!NOTE]</em></p></blockquote>"
    const { root } = await render(html)
    expect(root.innerHTML).toBe(html)
  })
})

describe("decorateMarkdown references", () => {
  test("links issues, mentions and commits in plain text", async () => {
    const { root } = await render("<p>Fixes #12 thanks to @alice in a1b2c3d.</p>", { repo: "acme/web" })
    const links = [...root.querySelectorAll("a")]
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["#12", "https://github.com/acme/web/issues/12"],
      ["@alice", "https://github.com/alice"],
      ["a1b2c3d", "https://github.com/acme/web/commit/a1b2c3d"],
    ])
    expect(links[0].target).toBe("_blank")
    expect(links[0].rel).toBe("noopener noreferrer")
    expect(links[0].hasAttribute("data-gh-ref")).toBe(true)
    expect(root.querySelector("p")?.textContent).toBe("Fixes #12 thanks to @alice in a1b2c3d.")
  })

  test("leaves code, existing links and opted-out text alone", async () => {
    const html =
      '<p><code>#1</code> <a href="https://example.com">#2</a> <span data-no-refs="">#3</span> <kbd>#4</kbd></p>'
    const { root } = await render(html, { repo: "acme/web" })
    expect(root.innerHTML).toBe(html)
  })

  test("links nothing without a repository", async () => {
    const { root } = await render("<p>Fixes #12</p>")
    expect(root.querySelector("a")).toBeNull()
  })

  test("links references in content rendered later", async () => {
    const { root } = await render("<p>first</p>", { repo: "acme/web" })
    const later = document.createElement("p")
    later.textContent = "see #7"
    root.append(later)
    await settle()
    expect(later.querySelector("a")?.getAttribute("href")).toBe("https://github.com/acme/web/issues/7")
  })
})

describe("decorateMarkdown times", () => {
  test("words a time relative to now and keeps the original text as its title", async () => {
    const at = new Date(Date.now() - 3 * 3_600_000).toISOString()
    const { root } = await render(`<p><time datetime="${at}">Dec 11</time></p>`)
    const time = root.querySelector("time")!
    expect(time.textContent).toBe("3 hours ago")
    expect(time.title).toBe("Dec 11")
  })

  test("titles an empty time with its date and skips invalid dates", async () => {
    const at = new Date(Date.now() + 2 * 86_400_000 + 60_000).toISOString()
    const { root } = await render(`<time datetime="${at}"></time><time datetime="soon">later</time>`)
    const [valid, invalid] = root.querySelectorAll("time")
    expect(valid.textContent).toBe("in 2 days")
    expect(valid.title).toBe(new Date(Date.parse(at)).toLocaleString())
    expect(invalid.textContent).toBe("later")
    expect(invalid.title).toBe("")
  })

  test("tick redraws the times", async () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString()
    const { root, tick } = await render(`<time datetime="${at}">then</time>`)
    const time = root.querySelector("time")!
    time.textContent = "stale"
    tick()
    expect(time.textContent).toBe("5 minutes ago")
  })
})

describe("decorateMarkdown passes", () => {
  test("runs afterRender after each pass and stops after dispose", async () => {
    let passes = 0
    const { root, dispose } = await render("<p>one</p>", { afterRender: () => passes++ })
    expect(passes).toBe(1)
    root.append(document.createElement("p"))
    await settle()
    expect(passes).toBe(2)
    dispose()
    root.append(document.createElement("p"))
    await settle()
    expect(passes).toBe(2)
  })
})

describe("decorateMarkdown clicks", () => {
  test("a click on a linked reference opens it instead of navigating", async () => {
    const { root, opened } = await render("<p>see #3</p>", { repo: "acme/web" })
    const event = click(root.querySelector("a")!)
    expect(event.defaultPrevented).toBe(true)
    expect(opened).toEqual(["https://github.com/acme/web/issues/3"])
  })

  test("a click on a linked image follows the link", async () => {
    const { root, opened } = await render('<a href="https://ci.example.com/run/1"><img src="badge.svg"></a>')
    click(root.querySelector("img")!)
    expect(opened).toEqual(["https://ci.example.com/run/1"])
  })

  test("other clicks are left to the page", async () => {
    const html =
      '<a href="https://example.com/plain">plain</a><a href="mailto:a@example.com"><img src="m.png"></a><img src="lone.png">'
    const { root, opened } = await render(html, { repo: "acme/web" })
    expect(click(root.querySelector("a")!).defaultPrevented).toBe(false)
    click(root.querySelectorAll("img")[0])
    click(root.querySelectorAll("img")[1])
    expect(opened).toEqual([])
  })

  test("only the main button follows a link", async () => {
    const { root, opened } = await render("<p>see #3</p>", { repo: "acme/web" })
    click(root.querySelector("a")!, 1)
    expect(opened).toEqual([])
  })

  test("Enter or Space on a linked image follows the link", async () => {
    const { root, opened } = await render('<a href="https://ci.example.com/run/2"><img src="b.svg"></a><p>#4</p>', {
      repo: "acme/web",
    })
    const press = (target: Element, key: string) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
    press(root.querySelector("img")!, "Enter")
    press(root.querySelector("img")!, " ")
    press(root.querySelector("img")!, "Escape")
    press(root.querySelector("p a")!, "Enter")
    expect(opened).toEqual(["https://ci.example.com/run/2", "https://ci.example.com/run/2"])
  })
})
