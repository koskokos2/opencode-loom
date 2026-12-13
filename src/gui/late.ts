/**
 * Wraps a function that `setup` declares further down, so a factory created before it can take it: the wrapper looks
 * the function up each time it's called, as code written in `setup` itself would.
 */
export function late<F extends (...args: never[]) => unknown>(get: () => F): F {
  const call = (...args: unknown[]): unknown => Reflect.apply(get(), undefined, args)
  return call as unknown as F
}
