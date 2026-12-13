/**
 * The TypeScript type a JSON Schema in the RPC contract describes, for the keywords the contract uses: `type`, `enum`,
 * `items`, `properties`, `required` and `additionalProperties`. An object with neither kind of property schema is a
 * record of unknowns, and anything else is `unknown`.
 */
export type SchemaType<S> = S extends { readonly enum: readonly (infer E)[] }
  ? E
  : S extends { readonly type: "string" }
    ? string
    : S extends { readonly type: "number" | "integer" }
      ? number
      : S extends { readonly type: "boolean" }
        ? boolean
        : S extends { readonly type: "array"; readonly items: infer I }
          ? SchemaType<I>[]
          : S extends { readonly type: "array" }
            ? unknown[]
            : S extends { readonly type: "object"; readonly properties: infer P }
              ? ObjectType<P, S extends { readonly required: readonly (infer R)[] } ? R : never>
              : S extends { readonly type: "object"; readonly additionalProperties: infer A extends object }
                ? Partial<Record<string, SchemaType<A>>>
                : S extends { readonly type: "object" }
                  ? Record<string, unknown>
                  : unknown

type ObjectType<P, Required> = Flatten<
  { -readonly [K in keyof P & Required]: SchemaType<P[K]> } & {
    -readonly [K in Exclude<keyof P, Required>]?: SchemaType<P[K]>
  }
>
type Flatten<T> = { [K in keyof T]: T[K] }
