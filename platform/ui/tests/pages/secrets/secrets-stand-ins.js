// Shared by the tests of pages/secrets/: a vault that runs, with invented secrets, a fetch that answers
// the secrets API and records every call, and the ways a test opens, reads and presses what the secrets
// page draws, with the stand-ins of tests/stand-ins.js. No answer of this file holds a value.
// Usage: see tests/stand-ins.js.
"use strict";

const { TestRenderer, ORIGINAL, Router, Drive, STOCK, load, restore } = require("../../stand-ins.js");

const BASE = "/proxy/drive/api/v2/secrets/";
const STATUS = { state: "running", version: "2.7.4" };
const TICKET = "T".repeat(43);
// The secrets of the vault, as the API lists them: sorted by name, one part each.
const SECRETS = [
  { name: "db", version: 1, updated: "2026-11-20T08:30:00Z" },
  { name: "demo", version: 3, updated: "2026-12-01T08:30:00Z" },
  { name: "web", version: 4, updated: "2026-12-03T08:30:00Z" },
];
// What the API says of one secret: its versions. Never a value.
const DESCRIBED = {
  db: { name: "db", version: 1, created: "2026-11-20T08:00:00Z", updated: "2026-11-20T08:30:00Z", versions: [{ version: 1, created: "2026-11-20T08:30:00Z", deleted: false, destroyed: false }] },
  demo: { name: "demo", version: 3, created: "2026-11-01T08:00:00Z", updated: "2026-12-01T08:30:00Z", versions: [
    { version: 3, created: "2026-12-01T08:30:00Z", deleted: false, destroyed: false },
    { version: 2, created: "2026-11-15T08:30:00Z", deleted: true, destroyed: false },
  ] },
  web: { name: "web", version: 4, created: "2026-11-01T08:00:00Z", updated: "2026-12-03T08:30:00Z", versions: [{ version: 4, created: "2026-12-03T08:30:00Z", deleted: false, destroyed: false }] },
};

// Returns one answer of the API.
function ok(body) {
  return { status: 200, body };
}

// Returns a refusal of the API, with the message it gives the person who asked.
function refused(status, message) {
  return { status, body: { err: { code: "Err", msg: message } } };
}

// Returns the answers of a vault that runs, with these ones added or replaced. A key is "GET status" or
// "POST list"; an answer can be a function of the body sent.
function running(changes = {}) {
  return {
    "GET status": ok(STATUS),
    "POST list": ok({ secrets: SECRETS, truncated: false }),
    "POST describe": (body) => (DESCRIBED[body.name] ? ok(DESCRIBED[body.name]) : refused(404, "the secret does not exist")),
    "POST tickets": ok({ ticket: TICKET, expires: "2026-12-25T10:01:00Z" }),
    "POST delete": ok({ deleted: true }),
    ...changes,
  };
}

// Returns the fetch of a vault with these answers. It answers the calls of the secrets base only, and records
// every address called ("asked"), and every change with its method, its path, its body and its CSRF token ("sent").
function vault(answers) {
  const asked = [];
  const sent = [];
  const fetch = (address, options = {}) => {
    const path = address.replace(BASE, "");
    const method = options.method || "GET";
    const body = options.body === undefined ? undefined : JSON.parse(options.body);
    asked.push(address);
    if (method !== "GET") sent.push({ method, path, body, token: options.headers["X-CSRF-Token"] });
    let answer = answers[method + " " + path] || refused(404, "not found");
    if (typeof answer === "function") answer = answer(body);
    return Promise.resolve({
      status: answer.status, ok: answer.status === 200,
      headers: { get: (name) => (name === "X-Csrf-Token" ? "token-of-the-session" : null) },
      json: () => Promise.resolve(answer.body),
    });
  };
  return { fetch, asked, sent };
}

// The message listeners the page adds to the window, which the tests dispatch to.
const listeners = [];

// Lets the promises of the page and of the stand-ins settle, without a timer (a test may fake the timers).
async function flush() {
  await TestRenderer.act(async () => {
    for (let turn = 0; turn < 6; turn++) await new Promise((resolve) => setImmediate(resolve));
  });
}

// Opens the secrets page at an address on a vault with these answers. Returns what is drawn, the fetch of
// the vault, the state of the kit, its errors, the clipboard texts, and the window the frame stands for.
async function openSecrets(at, answers = running()) {
  restore();
  listeners.length = 0;
  globalThis.addEventListener = (type, listener) => { if (type === "message") listeners.push(listener); };
  globalThis.removeEventListener = (type, listener) => { const place = listeners.indexOf(listener); if (place !== -1) listeners.splice(place, 1); };
  const copied = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: (text) => Promise.resolve(copied.push(text)) } } });
  const posted = [];
  const frameWindow = { name: "the frame of the page", postMessage: (message, target) => posted.push({ message, target }) };
  const server = vault(answers);
  const { state, errors } = load({ nas: server });
  const element = ORIGINAL.createElement(Router, { at }, ORIGINAL.createElement(Drive, { items: STOCK }));
  let renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(element, { createNodeMock: (node) => (node.type === "iframe" ? { contentWindow: frameWindow } : null) });
  });
  await flush();
  return { renderer, server, state, errors, frameWindow, copied, posted };
}

// Presses a drawn node, and waits for what follows.
async function press(node) {
  await TestRenderer.act(async () => { node.props.onClick(); });
  await flush();
}

// Types a text in a drawn field, as the fields of Drive hand it over.
async function type(node, text) {
  await TestRenderer.act(async () => { node.props.onChange(text); });
  await flush();
}

// Gives a message to the listeners of the window, as the frame does with postMessage.
async function message(event) {
  await TestRenderer.act(async () => { listeners.slice().forEach((listener) => listener(event)); });
  await flush();
}

// Returns the text drawn below a node.
function text(node) {
  const parts = [];
  (function walk(instance) {
    for (const child of instance.children) {
      if (typeof child === "string") { if (child) parts.push(child); } else walk(child);
    }
  })(node);
  return parts.join(" ");
}

// Returns the drawn nodes with this tag and this text, or this aria-label.
function find(renderer, tag, name) {
  return renderer.root.findAll((node) => node.type === tag && (text(node) === name || node.props["aria-label"] === name));
}

// Returns the one drawn node with this tag and this text, or this aria-label.
function one(renderer, tag, name) {
  const found = find(renderer, tag, name);
  if (found.length !== 1) throw new Error("expected one <" + tag + "> named " + name + ", found " + found.length);
  return found[0];
}

// Returns the one link of the page with this text.
function link(renderer, name) {
  const found = renderer.root.findAll((node) => node.type === "a" && text(node) === name);
  if (found.length !== 1) throw new Error("expected one link " + name + ", found " + found.length);
  return found[0];
}

// Returns the button with this text inside a drawn node.
function within(node, tag, label) {
  const found = node.findAll((child) => child.type === tag && text(child) === label);
  if (found.length !== 1) throw new Error("expected one <" + tag + "> named " + label + " inside, found " + found.length);
  return found[0];
}

// Returns the rows of the table of the page, as the table of Drive draws them.
function rows(renderer) {
  return renderer.root.findAll((node) => node.type === "tbody").flatMap((body) => body.findAll((node) => node.type === "tr"));
}

// Returns the name a row of the table shows, in its second cell: the first one holds the key.
function nameIn(row) {
  return text(row.findAll((node) => node.type === "td")[1]);
}

// Returns the names of the rows of the table, in the order drawn.
function names(renderer) {
  return rows(renderer).map(nameIn);
}

// Returns the row of the table of the page with this name.
function rowOf(renderer, name) {
  const found = rows(renderer).filter((row) => nameIn(row) === name);
  if (found.length !== 1) throw new Error("expected one row " + name + ", found " + found.length);
  return found[0];
}

// Returns the side panel while it is in the page, or null while it is away.
function panel(renderer) {
  const found = renderer.root.findAll((node) => node.type === "aside" && node.props["data-side"] === "panel");
  if (found.length > 1) throw new Error("expected one side panel at most, found " + found.length);
  return found[0] || null;
}

// Returns the title of the side panel, its first heading, or "" while it is away.
function panelTitle(renderer) {
  const shown = panel(renderer);
  return shown ? text(shown.findAll((node) => node.type === "h2")[0]) : "";
}

// Returns the frames the page draws: their source, their height and their attributes.
function frames(renderer) {
  return renderer.root.findAll((node) => node.type === "iframe").map((node) => node.props);
}

// Returns every value the page could have drawn: this marker must never be drawn or sent.
const VALUE_MARKER = "MARKER-VALUE-7f3a";

module.exports = {
  STATUS, SECRETS, DESCRIBED, TICKET, VALUE_MARKER, BASE, ok, refused, running, vault, openSecrets, flush, press, type, message, one, find, text, link, within,
  names, rowOf, panel, panelTitle, frames,
};
