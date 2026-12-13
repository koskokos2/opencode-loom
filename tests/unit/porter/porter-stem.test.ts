import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { readFileSync } from "node:fs"
import { porterStem } from "../../support/seams"

/** The stems SQLite's FTS5 `porter` tokenizer stores for `words`, in order. */
function sqliteStems(words: readonly string[]) {
  const db = new Database(":memory:")
  db.run("CREATE VIRTUAL TABLE t USING fts5(body, tokenize='porter ascii')")
  db.run("CREATE VIRTUAL TABLE v USING fts5vocab(t, 'instance')")
  const insert = db.prepare("INSERT INTO t(rowid, body) VALUES (?, ?)")
  words.forEach((word, i) => insert.run(i + 1, word))
  const stems: string[] = []
  for (const { doc, term } of db.query<{ doc: number; term: string }, []>("SELECT doc, term FROM v").all())
    stems[doc - 1] = term
  db.close()
  return stems
}

const expectSqliteStems = (words: readonly string[]) => {
  const expected = sqliteStems(words)
  expect(words.map((word) => [word, porterStem(word)])).toEqual(words.map((word, i) => [word, expected[i]]))
}

describe("porterStem", () => {
  test("leaves tokens shorter than three or longer than 64 characters alone", () => {
    expect(porterStem("is")).toBe("is")
    expect(porterStem("running".padEnd(65, "s"))).toBe("running".padEnd(65, "s"))
    expect(porterStem("runs")).toBe("run")
  })

  test("agrees with SQLite on plural, past-tense and -y endings", () => {
    expectSqliteStems([
      ...["sses", "ties", "cats", "caress", "bus", "gas", "abyss", "ies", "dies", "lies"],
      ...["agreed", "feed", "bleed", "speed", "succeed", "proceeded", "exceeding"],
      ...["hopped", "fizzed", "filled", "tanned", "failing", "filing", "hoping", "sing", "bed", "red"],
      ...["happy", "sky", "say", "toy", "enjoy", "dry", "cry", "fly", "yes", "yay"],
    ])
  })

  test("agrees with SQLite on derivational suffixes at the length limits", () => {
    expectSqliteStems([
      ...["ration", "national", "rational", "tension", "nation", "station", "position"],
      ...["controlling", "rolling", "well", "fall", "tell", "spell", "install", "recall"],
      ...["rate", "cease", "create", "remove", "olive", "dive", "nice"],
      "abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzabcdefghijkl",
    ])
  })

  test("agrees with SQLite on every word of the project's documentation", () => {
    const text = readFileSync(new URL("../../../README.md", import.meta.url), "utf8").toLowerCase()
    const words = [...new Set(text.match(/[a-z]{3,64}/g) ?? [])]
    expect(words.length).toBeGreaterThan(200)
    expectSqliteStems(words)
  })
})
