// Maps keep insertion order, so the first key is the least recently used one when reads and writes re-insert theirs.

export const dropOldest = (map: Map<unknown, unknown>) => {
  const oldest = map.keys().next()
  if (!oldest.done) map.delete(oldest.value)
}

export const putLru = <V>(map: Map<string, V>, key: string, value: V, max: number) => {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) dropOldest(map)
}

export const getLru = <V>(map: Map<string, V>, key: string): V | undefined => {
  const value = map.get(key)
  if (value === undefined) return undefined
  map.delete(key)
  map.set(key, value)
  return value
}
