import type { ChangesPanelDeps } from "./deps"
import type { pageReads } from "./page-reads"

/** The native host inserts the quote and focuses the unsent draft, or says why it can't. */
export function pageQuote(
  reads: ReturnType<typeof pageReads>,
  show: (toast: { title: string }) => void,
): NonNullable<ChangesPanelDeps["quote"]> {
  return async (quote) => {
    try {
      return (await reads.request("attachQuote", quote)) === true
    } catch {
      show({ title: "Could not attach this change." })
      return false
    }
  }
}
