// The Porter stemmer as SQLite's FTS5 `porter` tokenizer implements it (ext/fts5/fts5_tokenize.c), so a search can
// tell which stems the index holds for a word. It only stems lowercase ASCII tokens of 3 to 64 characters.

type Rule = readonly [suffix: string, condition: (stem: string) => boolean, output: string]

const isVowel = (c: string, yIsVowel: boolean) => "aeiou".includes(c) || (yIsVowel && c === "y")

// Index just past the first vowel-then-consonant run, or 0 without one.
const gobble = (stem: string, previousConsonant: boolean) => {
  let consonant = previousConsonant
  let i = 0
  for (; i < stem.length; i++) if (!(consonant = !isVowel(stem[i], consonant))) break
  for (i++; i < stem.length; i++) if ((consonant = !isVowel(stem[i], consonant))) return i + 1
  return 0
}
const mGt0 = (stem: string) => gobble(stem, false) > 0
const mGt1 = (stem: string) => {
  const n = gobble(stem, false)
  return n > 0 && gobble(stem.slice(n), true) > 0
}
const mEq1 = (stem: string) => {
  const n = gobble(stem, false)
  return n > 0 && gobble(stem.slice(n), true) === 0
}
// Ends consonant-vowel-consonant, the last not w, x or y.
const oStar = (stem: string) => {
  if ("wxy".includes(stem.at(-1) ?? "")) return false
  let mask = 0
  let consonant = false
  for (const c of stem) {
    consonant = !isVowel(c, consonant)
    mask = ((mask << 1) + (consonant ? 1 : 0)) & 7
  }
  return mask === 5
}
const hasVowel = (stem: string) => Array.from(stem).some((c, i) => isVowel(c, i > 0))
const mGt1AndSOrT = (stem: string) => (stem.endsWith("s") || stem.endsWith("t")) && mGt1(stem)

// The first rule whose suffix ends the word (with something before it) decides; it applies when its condition holds.
const apply = (word: string, rules: readonly Rule[]) => {
  const rule = rules.find(([suffix]) => word.length > suffix.length && word.endsWith(suffix))
  if (!rule) return { word, applied: false }
  const stem = word.slice(0, -rule[0].length)
  return rule[1](stem) ? { word: stem + rule[2], applied: true } : { word, applied: false }
}

const STEP1B: readonly Rule[] = [
  ["ed", hasVowel, ""],
  ["ing", hasVowel, ""],
]
const always = () => true
const STEP1B2: readonly Rule[] = [
  ["at", always, "ate"],
  ["bl", always, "ble"],
  ["iz", always, "ize"],
]
const STEP2: readonly Rule[] = [
  ["ational", mGt0, "ate"],
  ["tional", mGt0, "tion"],
  ["enci", mGt0, "ence"],
  ["anci", mGt0, "ance"],
  ["izer", mGt0, "ize"],
  ["logi", mGt0, "log"],
  ["bli", mGt0, "ble"],
  ["alli", mGt0, "al"],
  ["entli", mGt0, "ent"],
  ["eli", mGt0, "e"],
  ["ousli", mGt0, "ous"],
  ["ization", mGt0, "ize"],
  ["ation", mGt0, "ate"],
  ["ator", mGt0, "ate"],
  ["alism", mGt0, "al"],
  ["iveness", mGt0, "ive"],
  ["fulness", mGt0, "ful"],
  ["ousness", mGt0, "ous"],
  ["aliti", mGt0, "al"],
  ["iviti", mGt0, "ive"],
  ["biliti", mGt0, "ble"],
]
const STEP3: readonly Rule[] = [
  ["ical", mGt0, "ic"],
  ["ness", mGt0, ""],
  ["icate", mGt0, "ic"],
  ["iciti", mGt0, "ic"],
  ["ful", mGt0, ""],
  ["ative", mGt0, ""],
  ["alize", mGt0, "al"],
]
const STEP4: readonly Rule[] = [
  ["al", mGt1, ""],
  ["ance", mGt1, ""],
  ["ence", mGt1, ""],
  ["er", mGt1, ""],
  ["ic", mGt1, ""],
  ["able", mGt1, ""],
  ["ible", mGt1, ""],
  ["ant", mGt1, ""],
  ["ement", mGt1, ""],
  ["ment", mGt1, ""],
  ["ent", mGt1, ""],
  ["ion", mGt1AndSOrT, ""],
  ["ou", mGt1, ""],
  ["ism", mGt1, ""],
  ["ate", mGt1, ""],
  ["iti", mGt1, ""],
  ["ous", mGt1, ""],
  ["ive", mGt1, ""],
  ["ize", mGt1, ""],
]

export const porterStem = (token: string) => {
  if (token.length < 3 || token.length > 64) return token
  let word = token
  if (word.endsWith("s")) {
    if (word.at(-2) === "e") {
      const twoOff = (word.length > 4 && word.endsWith("sses")) || (word.length > 3 && word.at(-3) === "i")
      word = word.slice(0, twoOff ? -2 : -1)
    } else if (word.at(-2) !== "s") word = word.slice(0, -1)
  }
  // "eed" shortens to "ee" without the clean-up that follows removing "ed" or "ing".
  let removed = false
  if (word.length > 3 && word.endsWith("eed")) {
    if (mGt0(word.slice(0, -3))) word = word.slice(0, -1)
  } else {
    const step1b = apply(word, STEP1B)
    word = step1b.word
    removed = step1b.applied
  }
  if (removed) {
    const restored = apply(word, STEP1B2)
    if (restored.applied) word = restored.word
    else {
      const last = word.at(-1) ?? ""
      if (!isVowel(last, false) && !"lsz".includes(last) && last === word.at(-2)) word = word.slice(0, -1)
      else if (mEq1(word) && oStar(word)) word += "e"
    }
  }
  if (word.endsWith("y") && hasVowel(word.slice(0, -1))) word = `${word.slice(0, -1)}i`
  word = apply(word, STEP2).word
  word = apply(word, STEP3).word
  word = apply(word, STEP4).word
  if (word.endsWith("e")) {
    const stem = word.slice(0, -1)
    if (mGt1(stem) || (mEq1(stem) && !oStar(stem))) word = stem
  }
  if (word.length > 1 && word.endsWith("ll") && mGt1(word.slice(0, -1))) word = word.slice(0, -1)
  return word
}
