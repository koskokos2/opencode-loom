const DAY = /^## (\d{4}-\d{2}-\d{2})\s*$/m

export const latestChangelogDate = (markdown: string) => markdown.match(DAY)?.[1]

export const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  })

// Drops the page title the dialog already shows and spells out day headings. <kbd> becomes inline code because
// the host's Markdown renderer isn't guaranteed to pass raw HTML through.
export const changelogForDialog = (markdown: string) =>
  markdown
    .replace(/^# .*\n+/, "")
    .replace(new RegExp(DAY.source, "gm"), (_, iso: string) => `## ${longDate(iso)}`)
    .replace(/<kbd>(.*?)<\/kbd>/g, "`$1`")
