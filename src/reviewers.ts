import type { PrReviewer } from "./rpc"

/** The pull request fields `parseReviewers` reads, besides `author` and `reviewDecision`. */
export const REVIEWER_FIELDS = `latestOpinionatedReviews(first: 20) {
  nodes {
    author { login avatarUrl(size: 64) url ... on User { name } }
    state
    submittedAt
    onBehalfOf(first: 10) { nodes { name combinedSlug avatarUrl(size: 64) url } }
  }
}
dismissals: timelineItems(itemTypes: [REVIEW_DISMISSED_EVENT], last: 50) {
  nodes {
    ... on ReviewDismissedEvent {
      createdAt
      previousReviewState
      review {
        author { login avatarUrl(size: 64) url ... on User { name } }
        onBehalfOf(first: 10) { nodes { name combinedSlug avatarUrl(size: 64) url } }
      }
    }
  }
}
reviewRequests(first: 20) {
  nodes {
    asCodeOwner
    requestedReviewer {
      ... on User { login name avatarUrl(size: 64) url }
      ... on Team { name combinedSlug avatarUrl(size: 64) url }
    }
  }
}`

type Author = { login: string; avatarUrl?: string; url?: string; name?: string | null } | null
type OwnerTeam = { name?: string | null; combinedSlug?: string; avatarUrl?: string; url?: string } | null
type BehalfOf = { onBehalfOf?: { nodes?: OwnerTeam[] } | null }

const profile = (author: NonNullable<Author>) => ({
  ...(author.name ? { name: author.name } : {}),
  ...(author.avatarUrl ? { avatarUrl: author.avatarUrl } : {}),
  ...(author.url ? { url: author.url } : {}),
})
const ownerTeams = (review: BehalfOf | null | undefined) =>
  (review?.onBehalfOf?.nodes ?? []).flatMap((team) => (team?.name ? [team as NonNullable<OwnerTeam>] : []))
const codeOwnerFor = (review: BehalfOf | null | undefined) => {
  const names = ownerTeams(review).map((team) => team.name!)
  return names.length ? { codeOwnerFor: names } : {}
}

const REVIEWER_ORDER: Record<PrReviewer["state"], number> = { changes: 0, approved: 1, dismissed: 2, pending: 3 }

/**
 * The reviewers of a pull request from the details query's `pullRequest` node: who approved, requested changes or had
 * a review dismissed, who is requested, and which code owner reviews are outstanding. People come before teams.
 */
export function parseReviewers(pr: Record<string, any>): PrReviewer[] {
  const prAuthor: string = pr.author?.login ?? "ghost"
  const reviewerMap = new Map<string, PrReviewer>()
  const opinionated = (pr.latestOpinionatedReviews?.nodes ?? []) as ({
    author: Author
    state: string
    submittedAt?: string | null
  } & BehalfOf)[]
  const opinionatedLogins = new Set(opinionated.map((review) => review.author?.login))
  const approvedTeams = new Set(
    opinionated.flatMap((review) => (review.state === "APPROVED" ? ownerTeams(review).map((team) => team.name) : [])),
  )
  const dismissedTeams = new Map<string, NonNullable<OwnerTeam>>()
  // A dismissed review drops out of latestOpinionatedReviews, so a dismissal only fills in reviewers missing from it.
  for (const event of (pr.dismissals?.nodes ?? []) as {
    createdAt?: string
    previousReviewState?: string
    review?: ({ author: Author } & BehalfOf) | null
  }[]) {
    const author = event.review?.author
    if (!author?.login || author.login === prAuthor || opinionatedLogins.has(author.login)) continue
    if (event.previousReviewState === "APPROVED") {
      for (const team of ownerTeams(event.review)) dismissedTeams.set(team.name!, team)
    }
    const previous =
      event.previousReviewState === "APPROVED"
        ? "approved"
        : event.previousReviewState === "CHANGES_REQUESTED"
          ? "changes"
          : undefined
    reviewerMap.set(author.login, {
      login: author.login,
      state: "dismissed",
      ...profile(author),
      ...codeOwnerFor(event.review),
      dismissed: {
        ...(event.createdAt ? { at: Date.parse(event.createdAt) } : {}),
        ...(previous ? { previous } : {}),
      },
    })
  }
  for (const review of opinionated) {
    const author = review.author
    if (!author?.login || author.login === prAuthor) continue
    const state =
      review.state === "APPROVED" ? "approved" : review.state === "CHANGES_REQUESTED" ? "changes" : undefined
    if (!state) continue
    reviewerMap.set(author.login, {
      login: author.login,
      state,
      ...profile(author),
      ...codeOwnerFor(review),
      ...(review.submittedAt ? { at: Date.parse(review.submittedAt) } : {}),
    })
  }
  for (const request of (pr.reviewRequests?.nodes ?? []) as {
    asCodeOwner?: boolean
    requestedReviewer: {
      login?: string
      name?: string | null
      combinedSlug?: string
      avatarUrl?: string
      url?: string
    } | null
  }[]) {
    const reviewer = request.requestedReviewer
    const team = !reviewer?.login && !!reviewer?.combinedSlug
    // A team is listed by its display name; its org/slug goes in the hover card.
    const login = reviewer?.login ?? reviewer?.name ?? undefined
    if (!reviewer || !login || login === prAuthor) continue
    const previous = reviewerMap.get(login)
    reviewerMap.set(login, {
      login,
      state: "pending",
      ...(previous?.dismissed ? { dismissed: previous.dismissed } : {}),
      ...(previous?.codeOwnerFor ? { codeOwnerFor: previous.codeOwnerFor } : {}),
      // Owners on one CODEOWNERS line share it, so GitHub keeps the other owners' requests open after one approves.
      // Once the PR is approved no code owner review is outstanding, and those requests are ordinary ones.
      ...(request.asCodeOwner && pr.reviewDecision !== "APPROVED" ? { codeOwner: true } : {}),
      ...(team ? { team: true, slug: reviewer.combinedSlug } : reviewer.name ? { name: reviewer.name } : {}),
      ...(reviewer.avatarUrl ? { avatarUrl: reviewer.avatarUrl } : {}),
      ...(reviewer.url ? { url: reviewer.url } : {}),
    })
  }
  // GitHub fulfils a team's code owner request when a member approves for it and doesn't restore it when that
  // approval is dismissed, so the team comes back here while the review decision still wants approval.
  if (pr.reviewDecision === "REVIEW_REQUIRED" || pr.reviewDecision === "CHANGES_REQUESTED") {
    for (const [teamName, team] of dismissedTeams) {
      if (approvedTeams.has(teamName) || reviewerMap.has(teamName)) continue
      reviewerMap.set(teamName, {
        login: teamName,
        state: "pending",
        team: true,
        codeOwner: true,
        codeOwnerDismissed: true,
        ...(team.combinedSlug ? { slug: team.combinedSlug } : {}),
        ...(team.avatarUrl ? { avatarUrl: team.avatarUrl } : {}),
        ...(team.url ? { url: team.url } : {}),
      })
    }
  }
  return [...reviewerMap.values()].sort(
    (a, b) =>
      Number(!!a.team) - Number(!!b.team) ||
      REVIEWER_ORDER[a.state] - REVIEWER_ORDER[b.state] ||
      a.login.localeCompare(b.login),
  )
}

/**
 * The mark in front of a reviewer in the list. A re-requested reviewer keeps the dismissed mark until they review
 * again, unless the request is a code owner's, whose lock matters more.
 */
export function reviewerMark(reviewer: PrReviewer): PrReviewer["state"] | "code-owner" {
  if (reviewer.codeOwner && reviewer.state === "pending") return "code-owner"
  return reviewer.dismissed ? "dismissed" : reviewer.state
}
