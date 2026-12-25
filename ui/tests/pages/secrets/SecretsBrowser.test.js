// Tests of pages/secrets/SecretsBrowser.js, pages/secrets/BrowserState.js, pages/secrets/SecretDetails.js,
// pages/secrets/SidePanels.js, pages/secrets/SecretTable.js, pages/secrets/FrameSession.js and
// pages/secrets/ValueFrame.js: the selection and its panel, the frames of values and of edits, what the
// frame says back, the time a view frame stays, and the new secret.
// Usage: see tests/stand-ins.js.
"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer, router } = require("../../stand-ins.js");
const { ok, refused, running, openSecrets, message, one, find, text, link, rowOf, press, type, frames, TICKET, BASE } = require("./secrets-stand-ins.js");

// Two secrets in the folder k8s/, so that two rows can be checked.
const TWO = running({
  "POST list": (body) => ok(body.folder === "k8s/"
    ? { folders: [{ name: "apps" }], secrets: [{ name: "db", version: 1, updated: "2026-11-20T08:30:00Z" }, { name: "web", version: 4, updated: "2026-12-03T08:30:00Z" }], truncated: false }
    : { folders: [], secrets: [], truncated: false }),
});

// Returns the text drawn right of the menu.
function pageText(renderer) {
  return text(renderer.root.findByType("article"));
}

// Checks or unchecks the row of a secret with this name.
async function check(renderer, name) {
  await TestRenderer.act(async () => { one(renderer, "input", "Select " + name).props.onChange(); });
  await TestRenderer.act(async () => {});
}

// Returns the calls the page made to change the vault, as "METHOD path body".
function changes(server) {
  return server.sent.map((call) => call.method + " " + call.path + " " + JSON.stringify(call.body));
}

// Returns the message a frame gives the page: the source the page checks, and what the frame says.
function fromFrame(frameWindow, data) {
  return { source: frameWindow, data: { source: "unas-secrets", ...data } };
}

test("with nothing checked the side panel is the folder, with its numbers of secrets and folders", async () => {
  const { renderer } = await openSecrets("/secrets/k8s/");
  assert.ok(pageText(renderer).includes("Secrets 1 Folders 1"), pageText(renderer));
});

test("one secret checked: its path, its version, its keys and its versions, with the actions of the secret", async () => {
  const { renderer, server } = await openSecrets("/secrets/k8s/");
  await press(rowOf(renderer, "k8s/db"));
  const panel = text(renderer.root.findAll((node) => node.props["data-side"] === "panel" && typeof node.type === "string")[0]);
  assert.ok(panel.includes("Path k8s/db"), panel);
  assert.ok(panel.includes("Version 1"), panel);
  assert.ok(panel.includes("Keys password, user"), panel);
  assert.ok(panel.includes("Versions Version 1"), panel);
  assert.ok(panel.includes("Show values Edit Delete Secret"), panel);
  assert.deepEqual(server.sent.filter((call) => call.path === "tickets" || call.path === "delete"), []);
});

test("the details of a secret that the API cannot read say so, and the page keeps the reason", async () => {
  const { renderer, state } = await openSecrets("/secrets/k8s/", running({ "POST describe": refused(404, "the secret does not exist") }));
  await press(rowOf(renderer, "k8s/db"));
  assert.ok(pageText(renderer).includes("The secret is not read: the secret does not exist"));
  assert.equal(state.files["pages/secrets/SecretDetails"].on, true);
});

test("several rows checked: their number, and Delete Selected", async () => {
  const { renderer } = await openSecrets("/secrets/k8s/", TWO);
  await check(renderer, "db");
  await check(renderer, "web");
  assert.ok(pageText(renderer).includes("2 Rows Checked"), pageText(renderer));
  assert.ok(pageText(renderer).includes("Secrets 2 Delete Selected"), pageText(renderer));
});

test("the view of the values asks for a ticket with the path in the body, and shows a frame with no path in its address", async () => {
  const { renderer, server } = await openSecrets("/secrets/k8s/");
  await press(rowOf(renderer, "k8s/db"));
  await press(one(renderer, "button", "Show values"));
  assert.deepEqual(changes(server).filter((change) => change.includes("tickets")), ["POST tickets {\"action\":\"view\",\"path\":\"k8s/db\"}"]);
  const [frame] = frames(renderer);
  assert.equal(frame.src, BASE + "frame?ticket=" + TICKET + "&theme=light");
  assert.equal(frame.sandbox, "allow-scripts allow-forms");
  assert.equal(frame.allow, "clipboard-write");
  assert.equal(frame.referrerPolicy, "no-referrer");
  assert.equal(frame.title, "Secret values");
  assert.equal(server.asked.some((address) => address.includes("db") || address.includes("k8s")), false);
});

test("a view the service refuses shows its message, and no frame", async () => {
  const { renderer } = await openSecrets("/secrets/k8s/", running({ "POST tickets": refused(429, "too many tickets, wait a minute") }));
  await press(rowOf(renderer, "k8s/db"));
  await press(one(renderer, "button", "Show values"));
  assert.ok(pageText(renderer).includes("Not done: too many tickets, wait a minute"));
  assert.equal(frames(renderer).length, 0);
});

test("a frame is dropped when another row is checked", async () => {
  const { renderer } = await openSecrets("/secrets/k8s/", TWO);
  await press(rowOf(renderer, "k8s/db"));
  await press(one(renderer, "button", "Show values"));
  assert.equal(frames(renderer).length, 1);
  await press(rowOf(renderer, "k8s/web"));
  assert.equal(frames(renderer).length, 0);
});

test("a frame is dropped when the panel closes on the folder", async () => {
  const { renderer } = await openSecrets("/secrets/k8s/", TWO);
  await press(rowOf(renderer, "k8s/db"));
  await press(one(renderer, "button", "Show values"));
  await check(renderer, "db");
  assert.equal(frames(renderer).length, 0);
  assert.ok(pageText(renderer).includes("Secrets 2 Folders 1"), pageText(renderer));
});

test("a view frame is dropped 60 seconds after it was shown, and not before", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer } = await openSecrets("/secrets/k8s/");
    await press(rowOf(renderer, "k8s/db"));
    await press(one(renderer, "button", "Show values"));
    await TestRenderer.act(async () => { mock.timers.tick(59999); });
    assert.equal(frames(renderer).length, 1);
    await TestRenderer.act(async () => { mock.timers.tick(1); });
    assert.equal(frames(renderer).length, 0);
    assert.ok(find(renderer, "button", "Show values").length === 1);
  } finally {
    mock.timers.reset();
  }
});

test("a message counts only from the frame of the page, and only when it says unas-secrets", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets/k8s/");
  await press(rowOf(renderer, "k8s/db"));
  await press(one(renderer, "button", "Show values"));
  await message({ source: {}, data: { source: "unas-secrets", event: "height", height: 500 } });
  await message({ source: frameWindow, data: { source: "other", event: "saved" } });
  assert.equal(frames(renderer).length, 1);
  assert.equal(frames(renderer)[0].style.height, "320px");
});

test("the height the frame asks for is kept, clamped to 80 to 600 pixels", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets/k8s/");
  await press(rowOf(renderer, "k8s/db"));
  await press(one(renderer, "button", "Show values"));
  for (const [asked, drawn] of [[1000, "600px"], [10, "80px"], [250.4, "250px"], ["tall", "250px"]]) {
    await message(fromFrame(frameWindow, { event: "height", height: asked }));
    assert.equal(frames(renderer)[0].style.height, drawn, String(asked));
  }
});

test("a cancelled edit closes the editor, and a saved edit refreshes the folder and the details", async () => {
  const { renderer, frameWindow, server } = await openSecrets("/secrets/k8s/");
  await press(rowOf(renderer, "k8s/db"));
  await press(link(renderer, "Edit"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"edit\",\"path\":\"k8s/db\"}"]);
  assert.equal(frames(renderer)[0].title, "Secret values");
  assert.equal(frames(renderer)[0]["data-mode"], "edit");
  await message(fromFrame(frameWindow, { event: "cancelled" }));
  assert.equal(frames(renderer).length, 0);
  assert.equal(pageText(renderer).includes("The secret is saved."), false);
  await press(link(renderer, "Edit"));
  const listsBefore = server.sent.filter((call) => call.path === "list").length;
  await message(fromFrame(frameWindow, { event: "saved" }));
  assert.equal(frames(renderer).length, 0);
  assert.ok(pageText(renderer).includes("The secret is saved."), pageText(renderer));
  assert.equal(server.sent.filter((call) => call.path === "list").length, listsBefore + 1);
});

test("New Secret asks for a path below the open folder, checks it, and opens the editor of the new secret", async () => {
  const { renderer, server } = await openSecrets("/secrets/k8s/apps/");
  await press(one(renderer, "button", "New Secret"));
  const dialog = one(renderer, "dialog", "New Secret");
  assert.ok(dialog);
  const field = () => renderer.root.findAll((node) => node.type === "input" && node.props["aria-invalid"] !== undefined)[0];
  assert.equal(one(renderer, "button", "Create").props.disabled, true);
  await type(field(), "-bad");
  assert.equal(one(renderer, "button", "Create").props.disabled, true);
  await type(field(), "");
  assert.equal(one(renderer, "button", "Create").props.disabled, true);
  await type(field(), "new-one");
  assert.equal(one(renderer, "button", "Create").props.disabled, false);
  await press(one(renderer, "button", "Create"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"edit\",\"path\":\"k8s/apps/new-one\"}"]);
  assert.equal(find(renderer, "dialog", "New Secret").length, 0);
  assert.equal(frames(renderer)[0]["data-mode"], "edit");
  assert.equal(router.pathname, "/secrets/k8s/apps/");
});

test("the path of a new secret keeps the rules of the API: at most 8 parts, each one a name", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(one(renderer, "button", "New Secret"));
  const field = renderer.root.findAll((node) => node.type === "input" && node.props["aria-invalid"] !== undefined)[0];
  for (const bad of ["-start", "a..b/", "a/b/c/d/e/f/g/h/i", "x".repeat(64)]) {
    await type(field, bad);
    assert.equal(one(renderer, "button", "Create").props.disabled, true, bad);
  }
  await type(field, "a/b/c/d/e/f/g/h");
  assert.equal(one(renderer, "button", "Create").props.disabled, false);
});
