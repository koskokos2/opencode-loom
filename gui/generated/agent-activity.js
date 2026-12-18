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

// src/agent-activity.ts
var exports_agent_activity = {};
__export(exports_agent_activity, {
  relativeTime: () => relativeTime,
  observeActivity: () => observeActivity,
  formatElapsed: () => formatElapsed,
  RELATIVE_TIME_TICK_MS: () => RELATIVE_TIME_TICK_MS
});
module.exports = __toCommonJS(exports_agent_activity);

// src/gui/sidebar/edits.ts
function changedLines(patch) {
  const lines = new Set;
  let line = 0;
  for (const text of patch.slice(0, 200000).split(`
`)) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk)
      line = Number(hunk[1]) || 1;
    else if (line) {
      if (text.startsWith("+"))
        lines.add(line++);
      else if (text.startsWith("-"))
        lines.add(line);
      else if (text.startsWith(" "))
        line++;
      else
        line = 0;
    }
    if (lines.size >= 500)
      break;
  }
  return [...lines];
}
function relative(path, directory) {
  if (typeof path !== "string")
    return;
  const prefix = directory.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  const normalized = path.replaceAll("\\", "/");
  const file = normalized.startsWith(prefix) ? normalized.slice(prefix.length) : normalized.replace(/^\.\//, "");
  if (!file || /^(\/|[A-Za-z]:)/.test(file) || file.split("/").includes(".."))
    return;
  return file;
}
function targets(name, input, directory) {
  const paths = new Set;
  const add = (path) => {
    const file = relative(path, directory);
    if (file)
      paths.add(file);
  };
  if (["edit", "write", "multiedit"].includes(name))
    add(input.filePath ?? input.path);
  if (["patch", "apply_patch"].includes(name)) {
    const patch = input.patchText ?? input.patch;
    if (typeof patch === "string")
      for (const m of patch.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/gm))
        add(m[1]);
  }
  return [...paths].slice(0, 100);
}
function overlaps(edits, now) {
  const files = new Map;
  for (const edit of edits) {
    if (now - edit.at > 10 * 60000)
      continue;
    const key = JSON.stringify([edit.directory, edit.file]);
    const sessions = files.get(key) ?? new Map;
    sessions.set(edit.id, edit);
    files.set(key, sessions);
  }
  return [...files.values()].filter((group) => group.size > 1).map((group) => {
    const rows = [...group.values()];
    const seen = new Set;
    const shared = new Set;
    for (const edit of rows)
      for (const line of edit.lines) {
        if (seen.has(line))
          shared.add(line);
        seen.add(line);
      }
    return { directory: rows[0].directory, file: rows[0].file, rows, shared: [...shared].sort((a, b) => a - b) };
  }).sort((a, b) => b.shared.length - a.shared.length);
}

// src/gui/format.ts
var formatElapsed = (ms) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (value) => String(value).padStart(2, "0");
  if (seconds < 60)
    return `${seconds}s`;
  if (seconds < 3600)
    return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`;
  if (seconds < 86400)
    return `${Math.floor(seconds / 3600)}h ${pad(Math.floor(seconds % 3600 / 60))}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h`;
};
var RELATIVE_TIME_TICK_MS = 15000;
var relativeTime = (time, now) => {
  const minutes = Math.round((now - time) / 60000);
  if (minutes < 1)
    return "now";
  if (minutes < 60)
    return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24)
    return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30)
    return `${days}d`;
  return `${Math.round(days / 30)}mo`;
};
var DAY_MS = 24 * 60 * 60 * 1000;

// src/agent-activity.ts
function report(run, paths, at) {
  const latest = new Set(paths);
  run.files = [
    ...run.files.filter((file) => !latest.has(file.path)),
    ...Array.from(latest, (path) => ({ path, at }))
  ].slice(-200);
}
var record = (x) => !!x && typeof x === "object" && !Array.isArray(x);
var amount = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0;
function remember(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit)
    map.delete(map.keys().next().value ?? "");
}
function observeActivity() {
  const calls = new Map;
  const runs = new Map;
  const completed = new Map;
  const pending = new Map;
  let edits = [];
  function reset(root) {
    runs.delete(root);
    for (const [key, call] of calls)
      if (call.root === root)
        calls.delete(key);
  }
  function receive(type, data, root, directory, now) {
    if (!record(data) || typeof data.sessionID !== "string" || !root)
      return;
    const id = data.sessionID;
    let edited = false;
    if (type.startsWith("session.inbox.")) {
      if (typeof data.inboxID !== "string")
        return;
      const key2 = JSON.stringify(["inbox", id, data.inboxID]);
      if (type === "session.inbox.enqueued" && !completed.has(key2) && record(data.item) && data.item.type === "user") {
        remember(pending, key2, root, 500);
        return true;
      }
      if (type === "session.inbox.delivered" || type === "session.inbox.cancelled") {
        remember(completed, key2, true, 1000);
        return pending.delete(key2);
      }
      return;
    }
    const step = data.assistantMessageID;
    if (typeof step !== "string")
      return;
    const stepKey = JSON.stringify(["step", id, step]);
    const key = JSON.stringify(["call", id, step, data.id]);
    if (type.startsWith("session.step.") && completed.has(stepKey) || completed.has(key))
      return;
    const run = runs.get(root) ?? { at: now, failures: 0, tests: [], files: [], tasks: [] };
    if (type === "session.step.started") {
      if (record(data.model) && typeof data.model.id === "string")
        run.model = data.model.id;
    } else if (type === "session.step.ended") {
      remember(completed, stepKey, true, 1000);
      if (record(data.tokens) && amount(data.tokens.input) && amount(data.tokens.output))
        run.tokens = (run.tokens ?? 0) + data.tokens.input + data.tokens.output;
      if (amount(data.cost))
        run.cost = (run.cost ?? 0) + data.cost;
      if (Array.isArray(data.files)) {
        const files = data.files.slice(0, 200).filter((s) => typeof s === "string");
        report(run, files, now);
      }
    } else if (typeof data.id === "string") {
      if (type === "session.tool.input.started" && typeof data.name === "string") {
        if (!calls.has(key))
          remember(calls, key, { root, name: data.name, directory, paths: [] }, 300);
      } else {
        const call = calls.get(key);
        const terminal = type === "session.tool.success" || type === "session.tool.failed";
        if (terminal) {
          remember(completed, key, true, 1000);
          calls.delete(key);
        }
        if (!call || call.root !== root)
          return;
        if (type === "session.tool.called" && record(data.input)) {
          const input = data.input;
          call.directory = directory || call.directory;
          if (call.directory)
            call.paths = targets(call.name, input, call.directory);
          if (call.name === "todowrite" && Array.isArray(input.todos))
            call.tasks = input.todos.slice(0, 50).flatMap((t) => record(t) && typeof t.content === "string" ? [(t.status === "completed" ? "✓ " : "○ ") + t.content.slice(0, 160)] : []);
          if (/^(bash|shell)$/.test(call.name) && typeof input.command === "string")
            call.test = /^\s*(?:(?:bun|npm|pnpm|yarn|cargo|go) test|pytest|vitest|jest)(?:\s|$)/.test(input.command);
        } else if (terminal) {
          const meta = record(data.metadata) ? data.metadata : {};
          const exit = meta.exit ?? meta.exitCode;
          const ok = type === "session.tool.success" && (typeof exit !== "number" || exit === 0);
          run.last = call.name;
          run.failures = ok ? 0 : run.failed === call.name ? run.failures + 1 : 1;
          run.failed = ok ? undefined : call.name;
          if (ok && call.tasks)
            run.tasks = call.tasks;
          if (call.test)
            run.tests = [...run.tests, { at: now, ok }].slice(-20);
          if (ok && data.executed !== true && call.paths.length) {
            const patches = new Map;
            if (Array.isArray(meta.files)) {
              for (const entry of meta.files.slice(0, 100))
                if (record(entry) && typeof entry.file === "string" && typeof entry.patch === "string")
                  patches.set(entry.file, entry.patch);
            }
            const batch = call.paths.map((file) => {
              const patch = patches.get(file) ?? (call.paths.length === 1 ? meta.diff : undefined);
              const lines = typeof patch === "string" ? changedLines(patch) : [];
              return { directory: call.directory, file, id: root, at: now, lines };
            });
            edits = [...edits, ...batch].slice(-500);
            edited = true;
            report(run, call.paths, now);
          }
        }
      }
    } else
      return;
    run.at = now;
    remember(runs, root, run, 100);
    return edited;
  }
  function conflicts(now, locations) {
    edits = edits.filter((e) => now - e.at <= 600000 && (!locations.has(e.id) || locations.get(e.id) === e.directory));
    return overlaps(edits.filter((e) => locations.has(e.id)), now);
  }
  return {
    receive,
    reset,
    conflicts,
    queued: () => new Set(pending.values()),
    run: (root) => runs.get(root),
    tools: (root) => [...calls.values()].filter((c) => c.root === root).map((c) => c.name),
    expires: () => edits.length ? edits[0].at + 600001 : undefined
  };
}
