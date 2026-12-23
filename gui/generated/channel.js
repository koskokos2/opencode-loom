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

// src/changes-panel/channel.ts
var exports_channel = {};
__export(exports_channel, {
  createChannel: () => createChannel
});
module.exports = __toCommonJS(exports_channel);
var fragmentLimit = 192 * 1024;
var messageLimit = 24 * 1024 * 1024;
var queueLimit = 64 * 1024 * 1024;
var queueCount = 32;
var maxParts = Math.ceil(messageLimit / (fragmentLimit - 1));
function frame(value) {
  if (!value || typeof value !== "object")
    return false;
  const f = value;
  return f.v === 1 && Number.isSafeInteger(f.scope) && typeof f.seq === "number" && Number.isSafeInteger(f.seq) && f.seq > 0 && typeof f.part === "number" && Number.isInteger(f.part) && f.part >= 0 && f.part < maxParts && (f.kind === "ack" || f.kind === "part" && typeof f.last === "boolean" && typeof f.text === "string" && f.text.length > 0 && f.text.length <= fragmentLimit);
}
function createChannel(scope, hooks) {
  const queue = [];
  let queued = 0;
  let seq = 1;
  let part = 0;
  let offset = 0;
  let end = 0;
  let attempts = 0;
  let incoming = 1;
  let length = 0;
  const chunks = [];
  let stopped = false;
  let cancel;
  let abandon;
  function close() {
    stopped = true;
    cancel?.();
    abandon?.();
    queue.length = chunks.length = 0;
  }
  function fail(message) {
    if (stopped)
      return;
    close();
    hooks.fail(message);
  }
  function post(packet) {
    try {
      if (hooks.post(packet))
        return true;
    } catch {}
    fail("Changes could not reach the renderer.");
    return false;
  }
  function dispatch() {
    if (stopped || !queue.length)
      return;
    if (++attempts > 3)
      return fail("Changes stopped responding.");
    const value = queue[0];
    end = Math.min(offset + fragmentLimit, value.length);
    const tail = value.charCodeAt(end - 1);
    if (tail >= 55296 && tail <= 56319 && end < value.length)
      end--;
    cancel = hooks.delay(2500, dispatch);
    post({ v: 1, kind: "part", scope, seq, part, last: end === value.length, text: value.slice(offset, end) });
  }
  function send(body) {
    if (stopped || queue.length >= queueCount)
      return false;
    let value;
    try {
      value = JSON.stringify(body);
    } catch {
      return false;
    }
    if (!value || value.length > messageLimit || queued + value.length > queueLimit)
      return false;
    queued += value.length;
    queue.push(value);
    if (queue.length === 1)
      dispatch();
    return !stopped;
  }
  function receive(packet) {
    if (stopped || !frame(packet) || packet.scope !== scope)
      return;
    if (packet.kind === "ack") {
      if (!queue.length || packet.seq !== seq || packet.part !== part)
        return;
      cancel?.();
      attempts = 0;
      if (end === queue[0].length) {
        queued -= queue[0].length;
        queue.shift();
        offset = part = 0;
        seq++;
      } else {
        offset = end;
        part++;
      }
      dispatch();
      return;
    }
    if (packet.seq > incoming || packet.seq === incoming && packet.part > chunks.length)
      return;
    const ack = { v: 1, kind: "ack", scope, seq: packet.seq, part: packet.part };
    if (packet.seq < incoming || packet.part < chunks.length) {
      post(ack);
      return;
    }
    length += packet.text.length;
    if (length > messageLimit)
      return fail("Changes received an oversized response.");
    chunks.push(packet.text);
    abandon?.();
    if (!packet.last) {
      abandon = hooks.delay(1e4, () => fail("Changes received an incomplete response."));
      post(ack);
      return;
    }
    let body;
    try {
      body = JSON.parse(chunks.join(""));
    } catch {
      return fail("Changes received an invalid response.");
    }
    chunks.length = length = 0;
    incoming++;
    if (post(ack))
      hooks.receive(body);
  }
  return { send, receive, close };
}
