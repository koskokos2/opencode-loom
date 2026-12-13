export type SignInState = {
  attemptID: string
  url: string
  deadline: number
  code: boolean
  error?: string
  busy?: boolean
}
export type TeamsState = { status: "loading" | "ok" | "unavailable" } | { status: "error"; message: string }
