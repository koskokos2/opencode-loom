import type { Persisted } from "@opencode/plugin/gui"

// The host turns a global store's `value` undefined once the plugin is disposed, while panels it renders can still
// re-run one last time; each handle here keeps answering with its last loaded value instead.
export function heldStores<S extends Record<string, Persisted<object, object>>>(stores: S): S {
  const held = Object.entries(stores).map(([name, handle]) => {
    let last = handle.value
    const wrapped: Persisted<object, object> = {
      get value() {
        const current = handle.value
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- the host clears it once the plugin is disposed
        if (current !== undefined) last = current
        return last
      },
      ready: () => handle.ready(),
      update: (mutate) => handle.update(mutate),
      set: (next) => handle.set(next),
    }
    return [name, wrapped] as const
  })
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one held handle per store in `stores`, under the same names
  return Object.fromEntries(held) as S
}
