// File snapshots cover the same excerpt across commits, so a review fix can update the branch diff as well as its own commit.
const reviewFixtures = {
  refunds: {
    number: 481,
    repo: "acme/checkout-api",
    url: "https://github.com/acme/checkout-api/pull/481",
    description:
      "Let a merchant refund part of a charge. The route creates the refund and applies the daily cap. The review asks whose cap that should be.",
    title: "feat(refunds): support partial refunds",
    branch: "feat/partial-refunds",
    base: "main",
    author: "author",
    viewer: "author",
    mergeState: "BLOCKED",
    review: "Changes requested",
    reviewers: [
      { login: "maintainer", mark: "✓", codeOwnerFor: ["Payments"] },
      { login: "reviewer", mark: "×" },
    ],
    commits: [
      {
        key: "route",
        sha: "84d0b11",
        title: "Accept partial refunds",
        files: [
          {
            key: "api",
            path: "src/refunds/api.ts",
            start: 16,
            before: ['router.post("/refunds", async (req) => {', "  return refundInFull(req.body)", "})"],
            after: [
              'router.post("/refunds", async (req) => {',
              "  const refund = await createRefund(req.body)",
              "  return json(refund, 201)",
              "})",
            ],
          },
        ],
      },
      {
        key: "limits",
        sha: "a1c9e2f",
        title: "Introduce a daily refund cap",
        files: [
          {
            key: "cap",
            path: "src/refunds/limits.ts",
            start: 41,
            before: [],
            after: ["export function refundLimit(merchant: Merchant) {", "  return DEFAULT_CAP", "}"],
          },
          {
            key: "test",
            path: "src/refunds/limits.test.ts",
            start: 87,
            before: [],
            after: [
              'test("resets the cap at midnight", () => {',
              "  const now = Date.now()",
              "  expect(capAt(now)).toBe(DEFAULT_CAP)",
              "})",
            ],
          },
        ],
      },
    ],
    threads: [
      {
        id: 1,
        file: "cap",
        line: 42,
        comments: [
          {
            who: "reviewer",
            body: "Should this read the merchant’s negotiated cap before falling back to DEFAULT_CAP?",
          },
        ],
        assessment:
          "Yes. Every merchant currently gets DEFAULT_CAP, including those with their own limit. Use the merchant setting with the existing value as a fallback.",
        fix: {
          old: "  return DEFAULT_CAP",
          next: "  return merchant.refundCap ?? DEFAULT_CAP",
          subject: "Read the merchant refund cap",
        },
      },
      {
        id: 2,
        file: "api",
        line: 17,
        outdated: true,
        comments: [
          {
            who: "maintainer",
            body: "A retried POST shouldn’t create a second refund. Where does the idempotency key go?",
          },
          { who: "author", body: "The helper exists. The route still needs to call it." },
        ],
        assessment:
          "This handler calls createRefund on every retry. The existing createOnce helper accepts the request key and returns the first refund.",
        fix: {
          old: "  const refund = await createRefund(req.body)",
          next: "  const refund = await createOnce(requireKey(req), req.body)",
          subject: "Use the request key for refund retries",
        },
      },
      {
        id: 3,
        file: "test",
        line: 88,
        comments: [
          {
            who: "test-bot",
            bot: true,
            body: "This test reads the wall clock. Freeze time so a run just before midnight behaves like the next run.",
          },
        ],
        assessment: "The test depends on the time of day. A fixed timestamp makes the boundary case repeatable.",
        fix: {
          old: "  const now = Date.now()",
          next: '  const now = Date.parse("2026-01-01T00:00:00Z")',
          subject: "Pin the refund test to midnight",
        },
      },
    ],
    update: { thread: 1, who: "reviewer", body: "The smaller merchant limit is the case I’d test here." },
    conversation: [
      {
        who: "coverage-bot",
        bot: true,
        read: true,
        age: "1h",
        body: "Coverage 91.4% (+0.6%). All changed lines covered.",
        nextBody: "⚠ Line coverage passes, but no test exercises a merchant with a custom cap.",
      },
      {
        who: "maintainer",
        role: "Approved",
        body: "The route looks good. One question on the cap in limits.ts.",
        thread: 1,
      },
    ],
    checks: [
      { name: "typecheck / tsc", passed: true, duration: "14s" },
      { name: "unit-tests / refunds", passed: true, duration: "38s" },
      { name: "build / bundle", passed: true, duration: "19s" },
    ],
  },
  ready: {
    number: 482,
    repo: "acme/checkout-api",
    url: "https://github.com/acme/checkout-api/pull/482",
    title: "Preserve the refund receipt ID",
    description: "Return the original receipt ID on a retried refund so the caller can reconcile both responses.",
    author: "author",
    viewer: "author",
    branch: "fix/receipt-id",
    base: "main",
    mergeState: "CLEAN",
    review: "Approved",
    reviewers: [{ login: "maintainer", mark: "✓" }],
    commits: [
      {
        key: "receipt",
        sha: "65c93fa",
        title: "Return the stored receipt ID",
        files: [
          {
            key: "receipt",
            path: "src/refunds/receipt.ts",
            start: 12,
            before: ["  return request.id"],
            after: ["  return receipt.id"],
          },
        ],
      },
    ],
    threads: [
      {
        id: 1,
        file: "receipt",
        line: 12,
        done: true,
        comments: [
          { who: "maintainer", body: "Does a retry return the original receipt ID?" },
          { who: "author", body: "Yes. Both responses now use the stored receipt." },
        ],
      },
    ],
    conversation: [{ who: "maintainer", role: "Approved", read: true, body: "Checked the retry path. Ready to ship." }],
    checks: [
      { name: "unit-tests / refunds", passed: true, duration: "32s" },
      { name: "build / bundle", passed: true, duration: "18s" },
    ],
  },
  draft: {
    number: 479,
    repo: "acme/checkout-api",
    url: "https://github.com/acme/checkout-api/pull/479",
    title: "fix(fx): round sub-cent deltas half-even",
    description: "Use half-even rounding for currency conversions. The regression test covers a tie at half a cent.",
    author: "author",
    viewer: "author",
    branch: "fix/fx-rounding",
    base: "main",
    draft: true,
    mergeState: "BLOCKED",
    review: "",
    reviewers: [],
    commits: [
      {
        key: "round",
        sha: "ece2631",
        title: "Round ties to the even cent",
        files: [
          {
            key: "round",
            path: "src/fx/round.ts",
            start: 8,
            before: ["  return Math.round(cents)"],
            after: ["  return roundHalfEven(cents)"],
          },
        ],
      },
    ],
    threads: [],
    conversation: [],
    checks: [{ name: "unit-tests / fx", passed: true, duration: "11s" }],
  },
  flags: {
    number: 1131,
    repo: "acme/web-app",
    url: "https://github.com/acme/web-app/pull/1131",
    description:
      "Cache flag lookups for 30 seconds. Fresh hits avoid a call to the flag service; expired entries should reload. The second commit covers a fresh hit.",
    title: "Cache feature flags",
    branch: "feat/flag-cache",
    base: "main",
    author: "contributor",
    viewer: "you",
    review: "Review required",
    reviewers: [
      { login: "you", mark: "pending", codeOwner: true },
      { login: "maintainer", mark: "✓", codeOwnerFor: ["Platform"], rerequested: true },
    ],
    commits: [
      {
        key: "cache",
        sha: "a87c110",
        title: "Cache flag reads",
        files: [
          {
            key: "cache",
            path: "src/flags/cache.ts",
            start: 16,
            before: ["function readFlag(key) {", "  return loadFlag(key)", "}"],
            after: [
              "function readFlag(key) {",
              "  const hit = cache.get(key)",
              "  if (hit) return hit.value",
              "  return loadFlag(key)",
              "}",
            ],
          },
        ],
      },
      {
        key: "test",
        sha: "f45b901",
        title: "Cover a cache hit",
        files: [
          {
            key: "test",
            path: "src/flags/cache.test.ts",
            start: 23,
            before: [],
            after: ['test("serves a fresh hit", () => {', "  expect(readFlag(key)).toBe(true)", "})"],
          },
        ],
      },
    ],
    threads: [
      {
        id: 1,
        file: "cache",
        line: 18,
        comments: [{ who: "reviewer", body: "What if the cached flag has expired?" }],
        assessment: "This returns the cached value without checking its expiry. An expired hit can beat a fresh read.",
        fix: {
          old: "  if (hit) return hit.value",
          next: "  if (hit && hit.expiresAt > Date.now()) return hit.value",
          subject: "Ignore expired flag entries",
        },
      },
    ],
    update: { thread: 1, who: "reviewer", body: "The expiry test reproduces it: expected false, received true." },
    older: [{ who: "reviewer", age: "1d", body: "What happens when a cached flag expires between requests?" }],
    conversation: [
      {
        who: "preview-bot",
        bot: true,
        read: true,
        age: "1h",
        body: "Preview is deploying.",
        nextBody: "Preview is ready for the latest commit.",
      },
      {
        who: "contributor",
        body: "The cache-hit test is in the second commit.",
        assessment:
          "Cover a cache hit exercises a fresh entry. It doesn’t cover an expired flag; the failing CI job does.",
      },
    ],
    checks: [
      { name: "tests / flag expiry", passed: false, duration: "8s" },
      { name: "typecheck / tsc", passed: true, duration: "12s" },
      { name: "build / bundle", passed: true, duration: "19s" },
    ],
  },
}

function demoPrFromLink(query) {
  const match = /^(?:https?:\/\/)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(query.trim())
  if (!match) return
  const url = `https://github.com/${match[1].toLowerCase()}/pull/${match[2]}`
  return Object.values(reviewFixtures).find((pr) => pr.url === url)
}

function reviewFiles(commits, key = "all") {
  const files = new Map()
  for (const commit of commits) {
    if (key !== "all" && commit.key !== key) continue
    for (const file of commit.files) {
      const previous = files.get(file.key)
      files.set(file.key, { ...file, before: previous?.before ?? file.before })
    }
  }
  return Array.from(files.values(), (file) => {
    const { before, after, start } = file
    let prefix = 0,
      suffix = 0
    while (prefix < before.length && before[prefix] === after[prefix]) prefix++
    while (prefix + suffix < Math.min(before.length, after.length) && before.at(-1 - suffix) === after.at(-1 - suffix))
      suffix++
    const rows = (lines, kind, at) => lines.map((text, i) => ({ text, kind, n: start + at + i }))
    const removed = before.slice(prefix, before.length - suffix)
    const added = after.slice(prefix, after.length - suffix)
    return {
      ...file,
      add: added.length,
      del: removed.length,
      lines: [
        ...rows(before.slice(0, prefix), "ctx", 0),
        ...rows(removed, "del", prefix),
        ...rows(added, "add", prefix),
        ...rows(after.slice(after.length - suffix), "ctx", after.length - suffix),
      ],
    }
  })
}
