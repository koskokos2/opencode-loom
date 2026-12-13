import { outstandingOwners, type CodeOwnersError } from "./codeowners"
import type { PrReviewer } from "./rpc/github-types"

/** The pull request fields `parseReviewers` reads, besides `author`, `isDraft` and `reviewDecision`. */
export const REVIEWER_FIELDS = `latestOpinionatedReviews(first: 20) {
  nodes {
    author { login avatarUrl(size: 64) url ... on User { name } }
    state
    submittedAt
    authorCanPushToRepository
    onBehalfOf(first: 10) { nodes { name combinedSlug avatarUrl(size: 64) url } }
  }
}
latestReviews(first: 30) {
  nodes {
    author { login __typename avatarUrl(size: 64) url ... on User { name } }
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

/**
 * What the base branch says about code owners: its CODEOWNERS file (null when it has none GitHub can use) and every
 * file the PR changes, which together say who owns what; whether code owner review is required (undefined when that
 * can't be read); and the owners GitHub reports as unknown in CODEOWNERS.
 */
export type CodeOwnersInput = {
  text: string | null
  files: readonly string[]
  required?: boolean
  errors?: readonly CodeOwnersError[]
}

type Author = { login: string; __typename?: string; avatarUrl?: string; url?: string; name?: string | null } | null
type OwnerTeam = { name?: string | null; combinedSlug?: string; avatarUrl?: string; url?: string } | null
type BehalfOf = { onBehalfOf?: { nodes?: OwnerTeam[] } | null }
type Team = NonNullable<OwnerTeam> & { name: string }

const profile = (author: NonNullable<Author>) => ({
  ...(author.name ? { name: author.name } : {}),
  ...(author.avatarUrl ? { avatarUrl: author.avatarUrl } : {}),
  ...(author.url ? { url: author.url } : {}),
})
const ownerTeams = (review: BehalfOf | null | undefined) =>
  (review?.onBehalfOf?.nodes ?? []).flatMap((team) => (team?.name ? [team as Team] : []))
const codeOwnerFor = (review: BehalfOf | null | undefined) => {
  const names = ownerTeams(review).map((team) => team.name)
  return names.length ? { codeOwnerFor: names } : {}
}
const time = (value: string | null | undefined) => (value ? { at: Date.parse(value) } : {})

const REVIEWER_ORDER: Record<PrReviewer["state"], number> = {
  changes: 0,
  approved: 1,
  commented: 2,
  dismissed: 3,
  pending: 4,
}

/**
 * The reviewers of a pull request from the details query's `pullRequest` node: who approved, requested changes,
 * commented or had a review dismissed, who is requested, and which code owner reviews are outstanding. With
 * `codeOwners`, outstanding code owners come from matching CODEOWNERS against the changed files; without it, from what
 * GitHub's review requests and dismissals say. People come before teams.
 */
export function parseReviewers(pr: Record<string, any>, codeOwners?: CodeOwnersInput | null): PrReviewer[] {
  const prAuthor: string = pr.author?.login ?? "ghost"
  // Code owner locks only matter while the PR needs review and the branch may require a code owner's approval.
  const needsReview =
    (pr.reviewDecision === "REVIEW_REQUIRED" || pr.reviewDecision === "CHANGES_REQUESTED") &&
    codeOwners?.required !== false
  const reviewerMap = new Map<string, PrReviewer>()
  // Teams by display name, and display names by org/slug, from every team the data mentions.
  const teams = new Map<string, Team>()
  const teamNames = new Map<string, string>()
  const noteTeam = (team: Team) => {
    if (!teams.has(team.name)) teams.set(team.name, team)
    if (team.combinedSlug) teamNames.set(team.combinedSlug.toLowerCase(), team.name)
  }

  const opinionated = (pr.latestOpinionatedReviews?.nodes ?? []) as ({
    author: Author
    state: string
    submittedAt?: string | null
    authorCanPushToRepository?: boolean
  } & BehalfOf)[]
  // GitHub only counts reviews from people who can push to the repository.
  const counts = (review: { authorCanPushToRepository?: boolean }) => review.authorCanPushToRepository !== false
  const opinionatedLogins = new Set(opinionated.map((review) => review.author?.login))
  const approvedLogins = new Set<string>()
  const approvedTeams = new Set<string>()
  const approvedSlugs = new Set<string>()
  // A change request blocks the merge through its author, so the teams it counted for aren't listed on their own.
  const changesTeams = new Set<string>()
  for (const review of opinionated) {
    for (const team of ownerTeams(review)) {
      noteTeam(team)
      if (!counts(review)) continue
      if (review.state === "APPROVED") {
        approvedTeams.add(team.name)
        if (team.combinedSlug) approvedSlugs.add(team.combinedSlug.toLowerCase())
      }
      if (review.state === "CHANGES_REQUESTED") changesTeams.add(team.name)
    }
    if (review.state === "APPROVED" && review.author?.login && counts(review))
      approvedLogins.add(review.author.login.toLowerCase())
  }

  const dismissedTeams = new Set<string>()
  // A dismissed review drops out of latestOpinionatedReviews, so a dismissal only fills in reviewers missing from it.
  for (const event of (pr.dismissals?.nodes ?? []) as {
    createdAt?: string
    previousReviewState?: string
    review?: ({ author: Author } & BehalfOf) | null
  }[]) {
    const author = event.review?.author
    if (!author?.login || author.login === prAuthor || opinionatedLogins.has(author.login)) continue
    if (event.previousReviewState === "APPROVED") {
      for (const team of ownerTeams(event.review)) {
        noteTeam(team)
        dismissedTeams.add(team.name)
      }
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
      dismissed: { ...(event.createdAt ? { at: Date.parse(event.createdAt) } : {}), ...(previous ? { previous } : {}) },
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
      ...time(review.submittedAt),
      ...(counts(review) ? {} : { uncounted: true }),
    })
  }

  // A comment-only review closes the requests of the teams it counted for without satisfying them. Bots comment on
  // most PRs, so only people are listed. latestReviews leaves out reviewers who are requested again.
  const commentedTeams = new Map<string, string>()
  for (const review of (pr.latestReviews?.nodes ?? []) as ({
    author: Author
    state: string
    submittedAt?: string | null
  } & BehalfOf)[]) {
    const author = review.author
    if (review.state !== "COMMENTED" || !author?.login || author.login === prAuthor) continue
    if (author.__typename && author.__typename !== "User") continue
    for (const team of ownerTeams(review)) {
      noteTeam(team)
      if (!commentedTeams.has(team.name)) commentedTeams.set(team.name, author.login)
    }
    if (reviewerMap.has(author.login)) continue
    reviewerMap.set(author.login, {
      login: author.login,
      state: "commented",
      ...profile(author),
      ...codeOwnerFor(review),
      ...time(review.submittedAt),
    })
  }

  const requestedAsCodeOwner = new Set<string>()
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
    if (team) noteTeam(reviewer as Team)
    if (request.asCodeOwner) requestedAsCodeOwner.add(login)
    const previous = reviewerMap.get(login)
    // Asking for a review again doesn't undo an approval or change request: it still counts until they review again.
    if (previous?.state === "approved" || previous?.state === "changes") {
      reviewerMap.set(login, { ...previous, rerequested: true })
      continue
    }
    reviewerMap.set(login, {
      login,
      state: "pending",
      ...(previous?.dismissed ? { dismissed: previous.dismissed } : {}),
      ...(previous?.codeOwnerFor ? { codeOwnerFor: previous.codeOwnerFor } : {}),
      ...(team ? { team: true, slug: reviewer.combinedSlug } : reviewer.name ? { name: reviewer.name } : {}),
      ...(reviewer.avatarUrl ? { avatarUrl: reviewer.avatarUrl } : {}),
      ...(reviewer.url ? { url: reviewer.url } : {}),
    })
  }

  const reasonFor = (teamName: string | undefined): PrReviewer["codeOwnerReason"] => {
    const commenter = teamName && commentedTeams.get(teamName)
    if (commenter) return { kind: "commented", by: commenter }
    if (teamName && dismissedTeams.has(teamName)) return { kind: "dismissed" }
    return { kind: pr.isDraft ? "draft" : "needed" }
  }
  const addTeam = (teamName: string, slug: string | undefined, extra: Partial<PrReviewer>) => {
    const known = teams.get(teamName)
    const fullSlug = slug ?? known?.combinedSlug
    const [org, teamSlug] = fullSlug?.split("/") ?? []
    reviewerMap.set(teamName, {
      login: teamName,
      state: "pending",
      team: true,
      codeOwner: true,
      ...(fullSlug ? { slug: fullSlug } : {}),
      ...(known?.avatarUrl ? { avatarUrl: known.avatarUrl } : {}),
      ...(known?.url
        ? { url: known.url }
        : org && teamSlug
          ? { url: `https://github.com/orgs/${org}/teams/${teamSlug}` }
          : {}),
      ...extra,
    })
  }

  const outstanding =
    needsReview && typeof codeOwners?.text === "string"
      ? outstandingOwners(
          codeOwners.text,
          codeOwners.files,
          { logins: approvedLogins, teams: approvedSlugs },
          codeOwners.errors,
        )
      : undefined
  if (outstanding) {
    // Matching CODEOWNERS says exactly which owners could still satisfy a line, whether or not GitHub requests them.
    const byLogin = new Map<string, PrReviewer>()
    for (const reviewer of reviewerMap.values()) byLogin.set(reviewer.login.toLowerCase(), reviewer)
    for (const { owner, files } of outstanding.values()) {
      if (owner.kind === "team") {
        const teamName = teamNames.get(owner.slug) ?? owner.slug.split("/").at(1) ?? owner.slug
        if (changesTeams.has(teamName)) continue
        const listed = reviewerMap.get(teamName)
        if (listed) reviewerMap.set(teamName, { ...listed, codeOwner: true, ownedFiles: files.length })
        else addTeam(teamName, owner.slug, { codeOwnerReason: reasonFor(teamName), ownedFiles: files.length })
      } else if (owner.kind === "user" && owner.login !== prAuthor.toLowerCase()) {
        const listed = byLogin.get(owner.login)
        if (listed?.state === "changes") continue
        if (listed) reviewerMap.set(listed.login, { ...listed, codeOwner: true, ownedFiles: files.length })
        else
          reviewerMap.set(owner.name, {
            login: owner.name,
            state: "pending",
            codeOwner: true,
            codeOwnerReason: reasonFor(undefined),
            ownedFiles: files.length,
            url: `https://github.com/${owner.name}`,
          })
      }
    }
  } else if (needsReview) {
    // Without CODEOWNERS, trust GitHub's code owner requests, and bring back a team whose code owner approval was
    // dismissed: GitHub doesn't request it again. A team whose request a comment closed may have been added by hand,
    // so it isn't brought back.
    for (const login of requestedAsCodeOwner) {
      const reviewer = reviewerMap.get(login)
      if (reviewer?.state === "pending") reviewerMap.set(login, { ...reviewer, codeOwner: true })
    }
    for (const teamName of dismissedTeams) {
      if (approvedTeams.has(teamName) || reviewerMap.has(teamName)) continue
      addTeam(teamName, undefined, { codeOwnerReason: { kind: "dismissed" } })
    }
  }

  return sortReviewers([...reviewerMap.values()])
}

/** People before teams, then by state, then by name. */
export const sortReviewers = (reviewers: PrReviewer[]) =>
  reviewers.sort(
    (a, b) =>
      Number(!!a.team) - Number(!!b.team) ||
      REVIEWER_ORDER[a.state] - REVIEWER_ORDER[b.state] ||
      a.login.localeCompare(b.login),
  )

/** A team listed by its slug because GitHub's PR data didn't name it, such as a code owner team it never requested. */
export const namedBySlug = (reviewer: PrReviewer): reviewer is PrReviewer & { slug: string } =>
  !!reviewer.team && !!reviewer.slug && reviewer.login === reviewer.slug.split("/")[1]

/** Teams listed by slug get their display name from `names`, keyed by org/slug; the list is sorted again. */
export const renameTeams = (reviewers: PrReviewer[], names: ReadonlyMap<string, string>) =>
  sortReviewers(
    reviewers.map((reviewer) => {
      const name = namedBySlug(reviewer) ? names.get(reviewer.slug) : undefined
      return name === undefined ? reviewer : { ...reviewer, login: name }
    }),
  )

/** A line of text on a reviewer's hover card, as a translation key with its values. */
export type CardLine = { key: string; vars?: Record<string, string | number>; count?: number; at?: number }

/** The status line of a reviewer's hover card. A dismissed review gets its own line instead. */
export function reviewerStatus(reviewer: PrReviewer): CardLine {
  if (reviewer.codeOwner && reviewer.state === "pending") {
    const reason = reviewer.codeOwnerReason
    if (reason?.kind === "commented") return { key: "pr.reviewer.codeOwnerCommented", vars: { login: reason.by } }
    if (reason?.kind === "dismissed") return { key: "pr.reviewer.codeOwnerAgain" }
    if (reason?.kind === "draft") return { key: "pr.reviewer.codeOwnerDraft" }
    if (reason?.kind === "needed") return { key: "pr.reviewer.codeOwnerNeeded" }
    return { key: reviewer.team ? "pr.reviewer.teamCodeOwner" : "pr.reviewer.codeOwner" }
  }
  if (reviewer.team && reviewer.state === "pending") return { key: "pr.reviewer.teamPending" }
  return { key: `pr.reviewer.${reviewer.state}`, ...(reviewer.at ? { at: reviewer.at } : {}) }
}

/**
 * Lines under the status: a new request while their review still counts, a code owner review still needed from
 * someone whose status line doesn't say so, and how many changed files an outstanding owner owns.
 */
export function reviewerNotes(reviewer: PrReviewer): CardLine[] {
  return [
    ...(reviewer.uncounted
      ? [{ key: reviewer.state === "changes" ? "pr.reviewer.uncountedChanges" : "pr.reviewer.uncountedApproval" }]
      : []),
    ...(reviewer.rerequested ? [{ key: "pr.reviewer.rerequested" }] : []),
    ...(reviewer.codeOwner && (reviewer.state === "commented" || reviewer.state === "dismissed")
      ? [{ key: "pr.reviewer.codeOwnerNeeded" }]
      : []),
    ...(reviewer.ownedFiles ? [{ key: "pr.reviewer.ownedFiles", count: reviewer.ownedFiles }] : []),
  ]
}

/**
 * The mark in front of a reviewer in the list. An outstanding code owner review shows a lock unless their own review
 * still approves or blocks; a re-requested reviewer otherwise keeps the dismissed mark until they review again.
 */
export function reviewerMark(reviewer: PrReviewer): PrReviewer["state"] | "code-owner" {
  if (reviewer.codeOwner && reviewer.state !== "approved" && reviewer.state !== "changes") return "code-owner"
  return reviewer.state === "pending" && reviewer.dismissed ? "dismissed" : reviewer.state
}
