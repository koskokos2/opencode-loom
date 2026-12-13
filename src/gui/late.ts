/**
 * Wraps a function that `setup` declares further down, so a factory created before it can take it: the wrapper looks
 * the function up each time it's called, as code written in `setup` itself would.
 */
export function late<F extends (...args: never[]) => unknown>(get: () => F): F {
  const call = (...args: unknown[]): unknown => Reflect.apply(get(), undefined, args)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- `call` passes its arguments and result straight through to the function `get` returns
  return call as unknown as F
}
