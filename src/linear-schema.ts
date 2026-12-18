import { Schema } from "effect"
import { decode } from "./decode"

// What the Linear sprint reads: OpenCode's replies, the Linear MCP tools' replies and its own stored cache.

export const STORAGE_VERSION = 1

const mutableArray = <S extends Schema.Top>(item: S) => Schema.mutable(Schema.Array(item))
export const TeamRow = Schema.Struct({ id: Schema.String, key: Schema.String, name: Schema.String })
const PrLink = Schema.Struct({ repo: Schema.String, number: Schema.Number, url: Schema.String })
export const StoredCache = Schema.Struct({
  v: Schema.Literal(STORAGE_VERSION),
  owner: Schema.optional(Schema.String),
  session: Schema.optional(Schema.Struct({ id: Schema.String, tools: Schema.String })),
  teams: Schema.optional(
    Schema.Struct({
      at: Schema.Number,
      list: mutableArray(TeamRow),
      viewer: Schema.optional(Schema.Struct({ name: Schema.String, email: Schema.optional(Schema.String) })),
    }),
  ),
  cycles: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        at: Schema.Number,
        cycle: Schema.optional(Schema.Struct({ id: Schema.String, name: Schema.String, endsAt: Schema.Number })),
      }),
    ),
  ),
  links: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        updatedAt: Schema.String,
        at: Schema.Number,
        team: Schema.optional(Schema.String),
        prs: mutableArray(PrLink),
      }),
    ),
  ),
  subteams: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ at: Schema.Number, ids: mutableArray(Schema.String) })),
  ),
  lastResult: Schema.optional(
    Schema.Struct({
      key: Schema.String,
      value: Schema.Struct({
        status: Schema.Literal("ok"),
        cycles: mutableArray(Schema.Struct({ team: Schema.String, name: Schema.String, endsAt: Schema.Number })),
        tickets: mutableArray(
          Schema.Struct({
            id: Schema.String,
            title: Schema.String,
            url: Schema.String,
            status: Schema.String,
            statusType: Schema.String,
            assignee: Schema.optional(Schema.String),
            team: Schema.String,
            prs: mutableArray(PrLink),
          }),
        ),
        at: Schema.Number,
        refreshing: Schema.optional(Schema.Boolean),
        refreshError: Schema.optional(Schema.String),
      }),
    }),
  ),
})

// A host reply carries its value in `data`; a reply without one is read as the value itself.
export const dataOf = (value: unknown): unknown =>
  value && typeof value === "object" && "data" in value ? value.data : value

export const McpServerInfo = Schema.Struct({
  name: Schema.String,
  title: Schema.optional(Schema.String),
  status: Schema.Struct({ status: Schema.String, error: Schema.optional(Schema.String) }),
  integrationID: Schema.optional(Schema.String),
})
export type McpServerInfo = typeof McpServerInfo.Type

export const IntegrationInfo = Schema.Struct({
  methods: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.optional(Schema.String), type: Schema.String }))),
  connections: Schema.optional(Schema.Array(Schema.Unknown)),
})
export const Connection = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("credential"),
    id: Schema.optional(Schema.String),
    label: Schema.String,
    method: Schema.Literals(["key", "oauth", "external"]),
  }),
  Schema.Struct({ type: Schema.Literal("env"), name: Schema.String }),
])
export const Attempt = Schema.Struct({
  attemptID: Schema.String,
  url: Schema.String,
  mode: Schema.Literals(["auto", "code"]),
  paste: Schema.optional(Schema.Boolean),
  time: Schema.Struct({ expires: Schema.Number }),
})
export const AttemptStatus = Schema.Struct({
  status: Schema.Literals(["pending", "complete", "failed", "expired"]),
  message: Schema.optional(Schema.String),
})

// Linear's replies are read item by item, so one that doesn't fit is skipped rather than failing the list.
export const Items = Schema.Array(Schema.Unknown)
export const itemsOf = <T>(schema: Schema.ConstraintDecoder<T>, items: readonly unknown[] | undefined) =>
  (items ?? []).flatMap((item) => decode(schema, item) ?? [])
export const UserReply = Schema.Struct({
  name: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  teams: Schema.optional(Items),
})
export const CycleRow = Schema.Struct({
  id: Schema.String,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  number: Schema.optional(Schema.NullOr(Schema.Number)),
  endsAt: Schema.String,
})
export const IssueRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  status: Schema.String,
  statusType: Schema.String,
  assignee: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
})
export type IssueRow = typeof IssueRow.Type
export const IssuePage = Schema.Struct({
  issues: Schema.optional(Items),
  hasNextPage: Schema.optional(Schema.Boolean),
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
})
export const IssueLinks = Schema.Struct({ attachments: Schema.optional(Items) })
export const Attachment = Schema.Struct({ url: Schema.String })
