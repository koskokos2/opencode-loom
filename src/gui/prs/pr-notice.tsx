import { Show } from "solid-js"
import type { PullRequests } from "../../rpc/github-types"

/** What is missing from lists that did load, such as repositories GitHub wouldn't show. */
export const prNotice = (prs: PullRequests | undefined) => (prs?.status === "ok" ? prs.notice : undefined)

export const PrNotice = (props: { text: string | undefined }) => (
  <Show when={props.text}>
    <p class="wpr-review-note" role="status" style={{ padding: "4px 10px 6px" }}>
      {props.text}
    </p>
  </Show>
)
