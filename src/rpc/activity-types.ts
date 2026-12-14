import { Schema } from "effect"

export const Activity = Schema.Struct({
  directory: Schema.String,
  action: Schema.String,
  at: Schema.Number,
  duration: Schema.Number,
  ok: Schema.Boolean,
  before: Schema.String,
  after: Schema.String,
  from: Schema.String,
  to: Schema.String,
  backup: Schema.optional(Schema.String),
  restored: Schema.optional(Schema.String),
  destination: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
})
export type ActivityEntry = typeof Activity.Type
