var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toCommonJS = (from) => {
  var entry = (__moduleCache ??= new WeakMap).get(from), desc;
  if (entry)
    return entry;
  entry = __defProp({}, "__esModule", { value: true });
  if (from && typeof from === "object" || typeof from === "function") {
    for (var key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(entry, key))
        __defProp(entry, key, {
          get: __accessProp.bind(from, key),
          enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
        });
  }
  __moduleCache.set(from, entry);
  return entry;
};
var __moduleCache;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};

// src/folder-groups.ts
var exports_folder_groups = {};
__export(exports_folder_groups, {
  GROUP_COLORS: () => GROUP_COLORS,
  addGroup: () => addGroup,
  addToGroup: () => addToGroup,
  defaultGroupName: () => defaultGroupName,
  groupOf: () => groupOf,
  groupSuggestions: () => groupSuggestions,
  nextGroupColor: () => nextGroupColor,
  pruneGroups: () => pruneGroups,
  removeGroup: () => removeGroup,
  updateGroup: () => updateGroup,
  withKnownColors: () => withKnownColors,
  withoutMembers: () => withoutMembers,
  wordsMatch: () => wordsMatch
});
module.exports = __toCommonJS(exports_folder_groups);
var GROUP_COLORS = ["purple", "pink", "green", "cyan", "lime", "slate", "coral", "brown", "pear"];
var nextGroupColor = (groups) => {
  const uses = new Map(GROUP_COLORS.map((color) => [color, 0]));
  for (const group of groups)
    uses.set(group.color, (uses.get(group.color) ?? 0) + 1);
  return GROUP_COLORS.reduce((best, color) => (uses.get(color) ?? 0) < (uses.get(best) ?? 0) ? color : best, GROUP_COLORS[0]);
};
var knownColor = (color) => GROUP_COLORS.includes(color);
var hasKnownColor = (group) => knownColor(group.color);
var withKnownColors = (groups) => {
  if (groups.every(hasKnownColor))
    return groups;
  const used = groups.filter(hasKnownColor);
  return groups.map((group) => {
    if (hasKnownColor(group))
      return group;
    const fixed = { ...group, color: nextGroupColor(used) };
    used.push(fixed);
    return fixed;
  });
};
var defaultGroupName = (branches, firstFolder) => {
  const shared = branches[0];
  if (shared && branches.every((branch) => branch === shared)) {
    const slash = shared.indexOf("/");
    return slash > 0 && slash < shared.length - 1 ? shared.slice(slash + 1) : shared;
  }
  return firstFolder;
};
var addGroup = (groups, group) => {
  const members = [...new Set(group.members)];
  return [...withoutMembers(groups, members), { ...group, members }];
};
var addToGroup = (groups, id, directories) => {
  const target = groups.find((group) => group.id === id);
  if (!target)
    return [...groups];
  const added = directories.filter((directory) => !target.members.includes(directory));
  return withoutMembers(groups, added).map((group) => group.id === id ? { ...group, members: [...group.members, ...added] } : group);
};
var withoutMembers = (groups, directories) => {
  const drop = new Set(directories);
  return groups.map((group) => group.members.some((member) => drop.has(member)) ? { ...group, members: group.members.filter((member) => !drop.has(member)) } : group).filter((group) => group.members.length > 0);
};
var pruneGroups = (groups, exists) => withoutMembers(groups, groups.flatMap((group) => group.members.filter((member) => !exists(member))));
var updateGroup = (groups, id, patch) => groups.map((group) => group.id === id ? { ...group, ...patch } : group);
var removeGroup = (groups, id) => groups.filter((group) => group.id !== id);
var groupOf = (groups, directory) => groups.find((group) => group.members.includes(directory));
var DEFAULT_BRANCHES = new Set(["main", "master"]);
var isDefault = (name, base) => !!name && (DEFAULT_BRANCHES.has(name) || name === base);
var onBaseBranch = (folder) => isDefault(folder.branch, folder.base) || isDefault(folder.upstream?.replace(/^[^/]+\//, ""), folder.base);
var groupSuggestions = (folders, groups, dismissed) => {
  const grouped = new Set(groups.flatMap((group) => group.members));
  const skip = new Set(dismissed);
  const byBranch = new Map;
  for (const folder of folders) {
    const branch = folder.branch;
    if (!branch || onBaseBranch(folder) || skip.has(branch))
      continue;
    if (grouped.has(folder.directory))
      continue;
    const list = byBranch.get(branch) ?? [];
    if (!list.some((item) => item.directory === folder.directory))
      list.push(folder);
    byBranch.set(branch, list);
  }
  return [...byBranch].filter(([, list]) => new Set(list.map((folder) => folder.repo)).size >= 2).map(([branch, list]) => ({ branch, directories: list.map((folder) => folder.directory) })).sort((a, b) => b.directories.length - a.directories.length || a.branch.localeCompare(b.branch));
};
var wordsMatch = (text, needle) => {
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const parts = needle.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return parts.length > 0 && parts.every((part) => words.some((word) => word.startsWith(part)));
};
