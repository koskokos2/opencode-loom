import { createSignal, Show } from "solid-js"

const authorHue = (login: string) => {
  let hash = 0
  for (const char of login) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 360
}

const initialsOf = (login: string) =>
  login
    .replace(/\[bot\]$/, "")
    .split(/[-_.\s&/]+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?"

/** The author's GitHub picture, or coloured initials when there is no picture or it fails to load. */
export const Avatar = (props: { login: string; url?: string; large?: boolean }) => {
  const [failedUrl, setFailedUrl] = createSignal<string>()
  return (
    <span
      class="wpr-avatar"
      classList={{ "wpr-avatar-large": props.large }}
      style={{ "--wpr-avatar-hue": authorHue(props.login) }}
      aria-hidden="true"
    >
      <Show when={props.url && props.url !== failedUrl()} fallback={initialsOf(props.login)}>
        <img
          src={props.url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(props.url)}
        />
      </Show>
    </span>
  )
}
