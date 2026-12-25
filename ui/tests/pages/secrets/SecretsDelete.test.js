// Tests of pages/secrets/Removal.js, and of what the secrets page never does with a value: the
// deletions wait five seconds, delete each path once, and stop at the first failure; and a value
// that a service would give is never drawn, sent or asked for by the page.
// Usage: see tests/stand-ins.js.
"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer } = require("../../stand-ins.js");
const { ok, refused, running, openSecrets, one, find, text, link, press, rowOf, frames, VALUE_MARKER, DESCRIBED, LISTS } = require("./secrets-stand-ins.js");

// Returns the button with this text inside a drawn node.
function within(node, tag, label) {
  const found = node.findAll((child) => child.type === tag && text(child) === label);
  if (found.length !== 1) throw new Error("expected one <" + tag + "> named " + label + " inside, found " + found.length);
  return found[0];
}

// Two secrets in the folder k8s/, so that two rows can be checked.
const TWO = {
  "POST list": (body) => ok(body.folder === "k8s/"
    ? { folders: [], secrets: [{ name: "db", version: 1, updated: "2026-11-20T08:30:00Z" }, { name: "web", version: 4, updated: "2026-12-03T08:30:00Z" }], truncated: false }
    : { folders: [], secrets: [], truncated: false }),
};

// Returns the text drawn right of the menu.
function pageText(renderer) {
  return text(renderer.root.findByType("article"));
}

// Lets the clock of the test run for these milliseconds, one second at a time, as the dialog counts.
async function wait(milliseconds) {
  for (let elapsed = 0; elapsed < milliseconds; elapsed += 1000) {
    await TestRenderer.act(async () => { mock.timers.tick(1000); });
  }
}

// Returns the calls the page made to change the vault, as "METHOD path body".
function changes(server) {
  return server.sent.map((call) => call.method + " " + call.path + " " + JSON.stringify(call.body));
}

// Returns the button with this text inside the confirmation of a deletion with this title.
function dialogButton(renderer, title, label) {
  const dialog = one(renderer, "dialog", title);
  const found = dialog.findAll((node) => node.type === "button" && text(node) === label);
  if (found.length !== 1) throw new Error("expected one button " + label + " in " + title + ", found " + found.length);
  return found[0];
}

test("Delete Secret waits five seconds before its button deletes, then deletes once and says so", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer, server } = await openSecrets("/secrets/k8s/");
    await press(rowOf(renderer, "k8s/db"));
    await press(link(renderer, "Delete Secret"));
    assert.equal(one(renderer, "dialog", "Delete \"db\"?").props["aria-label"], "Delete \"db\"?");
    assert.equal(dialogButton(renderer, "Delete \"db\"?", "Delete (5)").props.disabled, true);
    await wait(4000);
    assert.equal(dialogButton(renderer, "Delete \"db\"?", "Delete (1)").props.disabled, true);
    await wait(1000);
    await press(dialogButton(renderer, "Delete \"db\"?", "Delete"));
    assert.deepEqual(changes(server).filter((call) => call.startsWith("POST delete")), ["POST delete {\"path\":\"k8s/db\"}"]);
    assert.equal(find(renderer, "dialog", "Delete \"db\"?").length, 0);
    assert.ok(pageText(renderer).includes("1 secret deleted."), pageText(renderer));
    assert.equal(server.sent.filter((call) => call.path === "list").length, 2);
  } finally {
    mock.timers.reset();
  }
});

test("a secret of the menu of its row is deleted through the same confirmation", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer, server } = await openSecrets("/secrets/k8s/");
    await press(one(renderer, "button", "Menu of k8s/db"));
    await press(within(rowOf(renderer, "k8s/db"), "button", "Delete"));
    await wait(5000);
    await press(dialogButton(renderer, "Delete \"db\"?", "Delete"));
    assert.deepEqual(changes(server).filter((call) => call.startsWith("POST delete")), ["POST delete {\"path\":\"k8s/db\"}"]);
  } finally {
    mock.timers.reset();
  }
});

test("several rows checked are deleted one after the other, each path once", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer, server } = await openSecrets("/secrets/k8s/", running(TWO));
    await TestRenderer.act(async () => { one(renderer, "input", "Select db").props.onChange(); });
    await TestRenderer.act(async () => { one(renderer, "input", "Select web").props.onChange(); });
    await press(link(renderer, "Delete Selected"));
    assert.ok(find(renderer, "dialog", "Delete the 2 secrets checked?").length === 1);
    await wait(5000);
    await press(dialogButton(renderer, "Delete the 2 secrets checked?", "Delete"));
    assert.deepEqual(changes(server).filter((call) => call.startsWith("POST delete")), [
      "POST delete {\"path\":\"k8s/db\"}", "POST delete {\"path\":\"k8s/web\"}",
    ]);
    assert.ok(pageText(renderer).includes("2 secrets deleted."), pageText(renderer));
  } finally {
    mock.timers.reset();
  }
});

test("a deletion that fails stops at its path and says how many went before it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const answers = running({
      ...TWO,
      "POST delete": (body) => (body.path === "k8s/web" ? refused(500, "the vault is busy") : ok({ deleted: true })),
    });
    const { renderer, server } = await openSecrets("/secrets/k8s/", answers);
    await TestRenderer.act(async () => { one(renderer, "input", "Select db").props.onChange(); });
    await TestRenderer.act(async () => { one(renderer, "input", "Select web").props.onChange(); });
    await press(link(renderer, "Delete Selected"));
    await wait(5000);
    await press(dialogButton(renderer, "Delete the 2 secrets checked?", "Delete"));
    assert.equal(server.sent.filter((call) => call.method === "POST" && call.path === "delete").length, 2);
    assert.ok(pageText(renderer).includes("Not everything is deleted, 1 done: the vault is busy"), pageText(renderer));
  } finally {
    mock.timers.reset();
  }
});

test("a value the service would give is never drawn, asked for or sent by the page, in any state", async () => {
  const withValue = {
    "POST describe": (body) => ok({ ...DESCRIBED[body.path === "k8s/db" ? "k8s/db" : "demo"], value: VALUE_MARKER, values: { password: VALUE_MARKER } }),
    "POST list": (body) => ok({ ...(LISTS[body.folder] || { folders: [], secrets: [], truncated: false }), value: VALUE_MARKER }),
    "POST tickets": ok({ ticket: "T".repeat(43), expires: "2026-12-25T10:01:00Z", value: VALUE_MARKER }),
  };
  const states = [
    running(withValue),
    running({ ...withValue, "GET status": ok({ state: "sealed", version: "2.7.4" }) }),
    running({ ...withValue, "GET status": ok({ state: "stopped", version: "2.7.4" }) }),
    running({ ...withValue, "GET status": refused(404, "no such service") }),
  ];
  for (const answers of states) {
    const { renderer, server } = await openSecrets("/secrets/k8s/", answers);
    if (renderer.root.findAll((node) => node.props["data-path"] === "k8s/db").length) {
      await press(rowOf(renderer, "k8s/db"));
      await press(one(renderer, "button", "Show values"));
    }
    assert.equal(pageText(renderer).includes(VALUE_MARKER), false);
    assert.equal(frames(renderer).some((frame) => frame.src.includes(VALUE_MARKER)), false);
    assert.equal(JSON.stringify(server.sent).includes(VALUE_MARKER), false);
    assert.equal(server.asked.some((address) => /value|values|read/.test(address)), false);
  }
});
