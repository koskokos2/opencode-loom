import { Schema } from "effect"
import { decodeJson } from "../decode"
import type {
  ConversationCursors,
  EarlierThreadComments,
  OlderConversation,
  PrConversationComment,
  ReviewComment,
} from "../rpc/github-types"
import { LOGGED_OUT, run } from "./gh"

const COMMENT_NODE_FIELDS =
  "id author { login __typename avatarUrl(size: 40) } body createdAt lastEditedAt url viewerCanUpdate viewerCanDelete"
const REVIEW_NODE_FIELDS =
  "id author { login __typename avatarUrl(size: 40) } state body submittedAt lastEditedAt url viewerCanUpdate"

// Comments and review summaries, newest 50 of each; `before` pages back to older ones.
export const CONVERSATION_FIELDS = `comments(last: 50) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${COMMENT_NODE_FIELDS} }
      }
      reviews(last: 50) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${REVIEW_NODE_FIELDS} }
      }`

const Actor = Schema.Struct({
  login: Schema.String,
  __typename: Schema.optional(Schema.String),
  avatarUrl: Schema.optional(Schema.String),
})
/** A comment's author; null once their account is deleted. */
export type ActorNode = typeof Actor.Type | null
const pageOf = <S extends Schema.Top>(node: S) =>
  Schema.Struct({
    pageInfo: Schema.optional(
      Schema.Struct({ hasPreviousPage: Schema.Boolean, startCursor: Schema.NullOr(Schema.String) }),
    ),
    nodes: Schema.optional(Schema.Array(node)),
  })
const CommentNode = Schema.Struct({
  id: Schema.String,
  author: Schema.optional(Schema.NullOr(Actor)),
  body: Schema.String,
  createdAt: Schema.String,
  lastEditedAt: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.String,
  viewerCanUpdate: Schema.optional(Schema.Boolean),
  viewerCanDelete: Schema.optional(Schema.Boolean),
})
const ReviewNode = Schema.Struct({
  id: Schema.String,
  author: Schema.optional(Schema.NullOr(Actor)),
  state: Schema.String,
  body: Schema.String,
  submittedAt: Schema.optional(Schema.NullOr(Schema.String)),
  lastEditedAt: Schema.optional(Schema.NullOr(Schema.String)),
  url: Schema.String,
  viewerCanUpdate: Schema.optional(Schema.Boolean),
})
/** The fields CONVERSATION_FIELDS asks for, for the schema of the node it's in. */
export const conversationFields = {
  comments: Schema.optional(pageOf(CommentNode)),
  reviews: Schema.optional(pageOf(ReviewNode)),
}
const Conversation = Schema.Struct(conversationFields)
type Conversation = typeof Conversation.Type

export const parseConversation = (node: Conversation): PrConversationComment[] =>
  [
    ...(node.comments?.nodes ?? [])
      .filter((comment) => comment.body.trim().length > 0)
      .map((comment) => ({
        id: comment.id,
        author: comment.author?.login ?? "ghost",
        ...(comment.author?.avatarUrl ? { avatarUrl: comment.author.avatarUrl } : {}),
        isBot: comment.author?.__typename === "Bot",
        body: comment.body,
        created: Date.parse(comment.createdAt),
        ...(comment.lastEditedAt ? { edited: Date.parse(comment.lastEditedAt) } : {}),
        url: comment.url,
        ...(comment.viewerCanUpdate ? { canEdit: true } : {}),
        ...(comment.viewerCanDelete ? { canDelete: true } : {}),
      })),
    ...(node.reviews?.nodes ?? [])
      .filter(
        (review): review is typeof review & { submittedAt: string } =>
          review.state !== "PENDING" && !!review.submittedAt && review.body.trim().length > 0,
      )
      .map((review) => ({
        id: review.id,
        author: review.author?.login ?? "ghost",
        ...(review.author?.avatarUrl ? { avatarUrl: review.author.avatarUrl } : {}),
        isBot: review.author?.__typename === "Bot",
        ...(REVIEW_ROLE[review.state] ? { role: REVIEW_ROLE[review.state] } : {}),
        body: review.body,
        created: Date.parse(review.submittedAt),
        ...(review.lastEditedAt ? { edited: Date.parse(review.lastEditedAt) } : {}),
        url: review.url,
        ...(review.viewerCanUpdate ? { canEdit: true } : {}),
      })),
  ].sort((a, b) => a.created - b.created)

/** Where older comments and reviews start, for whichever of the two has more; undefined when nothing is older. */
export const conversationCursors = (node: Conversation): ConversationCursors | undefined => {
  const comments = node.comments?.pageInfo?.hasPreviousPage
    ? (node.comments.pageInfo.startCursor ?? undefined)
    : undefined
  const reviews = node.reviews?.pageInfo?.hasPreviousPage ? (node.reviews.pageInfo.startCursor ?? undefined) : undefined
  return comments || reviews ? { ...(comments ? { comments } : {}), ...(reviews ? { reviews } : {}) } : undefined
}

const OLDER_PAGES = 5
const OlderConversationResult = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        repository: Schema.optional(
          Schema.NullOr(Schema.Struct({ pullRequest: Schema.optional(Schema.NullOr(Conversation)) })),
        ),
      }),
    ),
  ),
})

const OLDER_CONVERSATION_QUERY = `query($owner: String!, $name: String!, $number: Int!, $comments: String, $reviews: String, $withComments: Boolean!, $withReviews: Boolean!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(last: 50, before: $comments) @include(if: $withComments) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${COMMENT_NODE_FIELDS} }
      }
      reviews(last: 50, before: $reviews) @include(if: $withReviews) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${REVIEW_NODE_FIELDS} }
      }
    }
  }
}`

/** The next older page of a pull request's comments and review summaries, before the given cursors. */
export async function olderConversation(
  repo: string,
  number: number,
  cursors: ConversationCursors,
): Promise<OlderConversation> {
  const [owner, name] = repo.split("/")
  if (!owner || !name || !Number.isInteger(number) || (!cursors.comments && !cursors.reviews))
    return { status: "error", message: "Invalid request" }
  const conversation: PrConversationComment[] = []
  let next: ConversationCursors | undefined = cursors
  // A page can hold only reviews without text (line comments live in threads), which show nothing; keep paging
  // until something shows or nothing older is left, within a few requests.
  for (let page = 0; next && conversation.length === 0 && page < OLDER_PAGES; page++) {
    const output = await run("gh", [
      "api",
      "graphql",
      "-f",
      `query=${OLDER_CONVERSATION_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
      "-F",
      `withComments=${!!next.comments}`,
      "-F",
      `withReviews=${!!next.reviews}`,
      ...(next.comments ? ["-f", `comments=${next.comments}`] : []),
      ...(next.reviews ? ["-f", `reviews=${next.reviews}`] : []),
    ])
    if (output.code === "ENOENT") return { status: "missing" }
    if (output.code !== 0) {
      const message = `${output.stderr}\n${output.stdout}`.trim()
      return { status: LOGGED_OUT.test(message) ? "logged-out" : "error", message }
    }
    const parsed = decodeJson(OlderConversationResult, output.stdout)
    if (!parsed) return { status: "error", message: "Unexpected response from GitHub CLI" }
    const pr = parsed.data?.repository?.pullRequest
    if (!pr) return { status: "error", message: "Pull request not found" }
    conversation.push(...parseConversation(pr))
    next = conversationCursors(pr)
  }
  return {
    status: "ok",
    conversation: conversation.sort((a, b) => a.created - b.created),
    ...(next ? { more: next } : {}),
  }
}

const THREAD_COMMENT_FIELDS = `id
              databaseId
              author { login __typename avatarUrl(size: 40) ... on User { databaseId } }
              body
              diffHunk
              createdAt
              url
              viewerCanUpdate
              viewerCanDelete
              state`
// A review thread's first comment, which holds the code it's on, and its latest 50. Anything between waits for
// earlierThreadComments, so the last word is always known however long the thread grows.
export const THREAD_LATEST = 50
export const THREAD_COMMENTS = `head: comments(first: 1) { nodes { ${THREAD_COMMENT_FIELDS} } }
          comments(last: ${THREAD_LATEST}) { totalCount pageInfo { startCursor } nodes { ${THREAD_COMMENT_FIELDS} } }`

export const ThreadCommentNode = Schema.Struct({
  id: Schema.String,
  databaseId: Schema.Number,
  author: Schema.optional(
    Schema.NullOr(Schema.Struct({ ...Actor.fields, databaseId: Schema.optional(Schema.Number) })),
  ),
  body: Schema.String,
  diffHunk: Schema.optional(Schema.String),
  createdAt: Schema.String,
  url: Schema.String,
  viewerCanUpdate: Schema.optional(Schema.Boolean),
  viewerCanDelete: Schema.optional(Schema.Boolean),
  state: Schema.optional(Schema.String),
})
export type ThreadCommentNode = typeof ThreadCommentNode.Type
const EarlierThreadResult = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        node: Schema.optional(Schema.NullOr(Schema.Struct({ comments: Schema.optional(pageOf(ThreadCommentNode)) }))),
      }),
    ),
  ),
})

export const toReviewComment = (comment: ThreadCommentNode): ReviewComment => ({
  id: comment.id,
  author: comment.author?.login ?? "ghost",
  ...(comment.author?.databaseId ? { authorId: comment.author.databaseId } : {}),
  ...(comment.author?.avatarUrl ? { avatarUrl: comment.author.avatarUrl } : {}),
  isBot: comment.author?.__typename === "Bot",
  body: comment.body,
  created: Date.parse(comment.createdAt),
  url: comment.url,
  ...(comment.viewerCanUpdate ? { canEdit: true } : {}),
  ...(comment.viewerCanDelete ? { canDelete: true } : {}),
  ...(comment.state === "PENDING" ? { pending: true } : {}),
})

const EARLIER_THREAD_QUERY = `query($id: ID!, $before: String!) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      comments(last: ${THREAD_LATEST}, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { ${THREAD_COMMENT_FIELDS} }
      }
    }
  }
}`

/**
 * The page of a review thread's comments before `cursor`, oldest first, leaving out the thread's first comment, which
 * the thread always shows. `cursor` is absent once the page reaches it.
 */
export async function earlierThreadComments(threadId: string, cursor: string): Promise<EarlierThreadComments> {
  const output = await run("gh", [
    "api",
    "graphql",
    "-f",
    `query=${EARLIER_THREAD_QUERY}`,
    "-f",
    `id=${threadId}`,
    "-f",
    `before=${cursor}`,
  ])
  if (output.code === "ENOENT") return { status: "missing", comments: [] }
  if (output.code !== 0) {
    const message = `${output.stderr}\n${output.stdout}`.trim()
    return { status: LOGGED_OUT.test(message) ? "logged-out" : "error", message, comments: [] }
  }
  const parsed = decodeJson(EarlierThreadResult, output.stdout)
  if (!parsed) return { status: "error", message: "Unexpected response from GitHub CLI", comments: [] }
  const page = parsed.data?.node?.comments
  if (!page?.nodes) return { status: "error", message: "Review thread not found", comments: [] }
  const before = page.pageInfo?.hasPreviousPage ? page.pageInfo.startCursor : undefined
  return {
    status: "ok",
    comments: (before ? page.nodes : page.nodes.slice(1)).map(toReviewComment),
    ...(before ? { cursor: before } : {}),
  }
}

const REVIEW_ROLE: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  COMMENTED: "Reviewed",
}
