/** A thrown value as text for people: an error's message, also from plain error objects such as RPC failures. */
export const errorText = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string")
    return error.message
  return String(error)
}
