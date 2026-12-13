import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { porterStem } from "../../support/seams"
import { searchTerms } from "../../support/seams"

// The tokenizer OpenCode builds its session index with.
const index = (bodies: string[]) => {
  const db = new Database(":memory:")
  db.run("CREATE VIRTUAL TABLE t USING fts5(body, tokenize='porter unicode61 remove_diacritics 2')")
  for (const body of bodies) db.run("INSERT INTO t(body) VALUES (?)", [body])
  return (expression: string) =>
    db
      .query<{ body: string }, [string]>("SELECT body FROM t WHERE t MATCH ? ORDER BY bm25(t)")
      .all(expression)
      .map((row) => row.body)
}

test("every word is quoted, and the last also matches as a prefix", () => {
  expect(searchTerms("deploy stag")).toEqual(['"deploy"', '("stag" OR "stag"*)'])
  expect(searchTerms("  stag")).toEqual(['("stag" OR "stag"*)'])
})

test("a space or quote after the last word means it's finished", () => {
  expect(searchTerms("deploy staging ")).toEqual(['"deploy"', '"staging"'])
  expect(searchTerms('stag "deploy to"')).toEqual(['"stag"', '"deploy to"'])
  expect(searchTerms("plan b ")).toEqual(['"plan"', '"b"'])
})

test("quoted text is a phrase, and an unclosed quote runs to the end", () => {
  expect(searchTerms('"deploy to" stag')).toEqual(['"deploy to"', '("stag" OR "stag"*)'])
  expect(searchTerms('"to stag')).toEqual(['("to stag" OR "to stag"*)'])
})

test("index syntax is searched as plain text", () => {
  expect(searchTerms("AND NOT foo* (bar")).toEqual(['"AND"', '"NOT"', '"foo*"', '("(bar" OR "(bar"*)'])
  expect(searchTerms('" - "')).toEqual([])
})

test("a one-letter last word waits for the next letter unless it's the whole search", () => {
  expect(searchTerms("deploy s")).toEqual(['"deploy"'])
  expect(searchTerms('"to s')).toEqual(['"to"'])
  expect(searchTerms("s")).toEqual(['"s"'])
})

test("the terms are valid full-text queries joined by AND or OR", () => {
  const search = index(["deploy to staging failed", "staging is down", "use AND or NOT in C++"])
  const terms = searchTerms("deploy stag")
  expect(search(terms.join(" AND "))).toEqual(["deploy to staging failed"])
  expect(search(terms.join(" OR "))).toEqual(["deploy to staging failed", "staging is down"])
  expect(search(searchTerms("AND NOT C++").join(" AND "))).toEqual(["use AND or NOT in C++"])
})

test("an unfinished word finds words whose stem is shorter than what was typed", () => {
  const words = ["configuration", "running", "deployment", "organization", "attention", "happiness"]
  const search = index(words)
  for (const word of words)
    for (let length = 2; length <= word.length; length++)
      expect(search(searchTerms(word.slice(0, length)).join(" AND "))).toContain(word)
})

test("the stemmer matches SQLite's", () => {
  const words = [
    ...["caresses", "ponies", "agreed", "plastered", "motoring", "conflated", "troubled", "sized", "hopping"],
    ...["falling", "filing", "happy", "relational", "conditional", "valenci", "digitizer", "conformabli"],
    ...["radicalli", "differentli", "vileli", "analogousli", "vietnamization", "predication", "operator"],
    ...["feudalism", "decisiveness", "hopefulness", "callousness", "formaliti", "sensitiviti", "sensibiliti"],
    ...["triplicate", "formative", "formalize", "electriciti", "electrical", "hopeful", "goodness", "revival"],
    ...["allowance", "inference", "airliner", "gyroscopic", "adjustable", "defensible", "irritant"],
    ...["replacement", "adjustment", "dependent", "adoption", "homologou", "communism", "activate"],
    ...["angulariti", "homologous", "effective", "bowdlerize", "probate", "rate", "cease", "controll", "roll"],
    ...["deploys", "deploying", "generalization", "seeing", "feed", "is", "a"],
  ]
  const db = new Database(":memory:")
  db.run("CREATE VIRTUAL TABLE t USING fts5(body, tokenize='porter unicode61 remove_diacritics 2')")
  db.run("CREATE VIRTUAL TABLE v USING fts5vocab(t, 'instance')")
  words.forEach((word, i) => db.run("INSERT INTO t(rowid, body) VALUES (?, ?)", [i + 1, word]))
  for (const { doc, term } of db.query<{ doc: number; term: string }, []>("SELECT doc, term FROM v").all())
    expect([words[doc - 1], porterStem(words[doc - 1])]).toEqual([words[doc - 1], term])
})
