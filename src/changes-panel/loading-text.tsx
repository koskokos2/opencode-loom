/** The spinner and message in every part of the panel that's still loading. */
export const LoadingText = (props: { text: string }) => (
  <span class="wcp-loading">
    <span class="wts-spinner" aria-hidden="true" />
    {props.text}
  </span>
)
