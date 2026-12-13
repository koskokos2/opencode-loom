import { Option, Schema } from "effect"

/** `value` decoded with `schema`, keeping only the fields it names; undefined when it doesn't match. */
export const decode = <T>(schema: Schema.ConstraintDecoder<T>, value: unknown): T | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(schema)(value))

/** `text` parsed as JSON and decoded with `schema`; undefined when it isn't JSON or doesn't match. */
export const decodeJson = <T>(schema: Schema.ConstraintDecoder<T>, text: string): T | undefined => {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  return decode(schema, value)
}
