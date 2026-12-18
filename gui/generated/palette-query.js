var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __moduleCache = /* @__PURE__ */ new WeakMap;
var __toCommonJS = (from) => {
  var entry = __moduleCache.get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function")
    __getOwnPropNames(from).map((key) => !__hasOwnProp.call(entry, key) && __defProp(entry, key, {
      get: () => from[key],
      enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
    }));
  __moduleCache.set(from, entry);
  return entry;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: (newValue) => all[name] = () => newValue
    });
};

// src/gui/dialog/palette-query.ts
var exports_palette_query = {};
__export(exports_palette_query, {
  paletteQuery: () => paletteQuery
});
module.exports = __toCommonJS(exports_palette_query);
function paletteQuery(raw) {
  const input = raw.trim();
  const commands = input.startsWith(">");
  const terms = (commands ? input.slice(1) : input).trim().split(/\s+/).filter(Boolean);
  const words = [];
  const filters = [];
  const contains = (text, needle) => !!text?.toLowerCase().includes(needle);
  for (const term of terms) {
    const token = term.toLowerCase();
    const value = token.slice(token.indexOf(":") + 1);
    if (/^is:(waiting|running|unread)$/.test(token))
      filters.push((row) => row.session === value);
    else if (/^repo:.+/.test(token))
      filters.push((row) => contains(row.repo, value));
    else if (/^branch:.+/.test(token))
      filters.push((row) => contains(row.branch, value));
    else if (token === "pr:failed")
      filters.push((row) => !!row.failed);
    else if (token === "pr:ready")
      filters.push((row) => !!row.ready);
    else if (token === "has:changes")
      filters.push((row) => !!row.changes);
    else if (token === "has:unpushed")
      filters.push((row) => !!row.unpushed);
    else if (/^#\d+$/.test(token))
      filters.push((row) => row.number === Number(token.slice(1)));
    else if (/^@.+/.test(token))
      filters.push((row) => !!row.people?.some((name) => contains(name, token.slice(1))));
    else
      words.push(token);
  }
  return {
    commands,
    sprint: !commands && !terms.some((term) => /^(is:|has:)/i.test(term)),
    history: !commands && !filters.length && input ? raw.trimStart() : "",
    matches: (item) => {
      if (!filters.every((f) => f(item)))
        return false;
      const text = [item.title, item.detail, item.repo, item.branch, ...item.people ?? []].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    }
  };
}
