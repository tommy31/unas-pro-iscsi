// Tests of pages/secrets/Removal.js, and of what the secrets page never does with a value: the deletions
// wait five seconds, delete each name once, and stop at the first failure; and a value that a service
// would give is never drawn, sent or asked for by the page.
// Usage: see tests/stand-ins.js.
"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer } = require("../../stand-ins.js");
const { ok, refused, running, openSecrets, one, find, text, link, within, press, rowOf, frames, VALUE_MARKER, DESCRIBED } = require("./secrets-stand-ins.js");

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

// Returns the calls the page made to delete, as "POST delete body".
function deletions(server) {
  return server.sent.filter((call) => call.path === "delete").map((call) => "POST delete " + JSON.stringify(call.body));
}

// Returns the button with this text inside the confirmation of a deletion with this title.
function dialogButton(renderer, title, label) {
  const dialog = one(renderer, "dialog", title);
  const found = dialog.findAll((node) => node.type === "button" && text(node) === label);
  if (found.length !== 1) throw new Error("expected one button " + label + " in " + title + ", found " + found.length);
  return found[0];
}

// Checks the row of the secret with this name.
async function check(renderer, name) {
  await TestRenderer.act(async () => { one(renderer, "input", "Select " + name).props.onChange(); });
  await TestRenderer.act(async () => {});
}

test("Delete Secret waits five seconds before its button deletes, then deletes once and says so", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer, server } = await openSecrets("/secrets");
    await press(rowOf(renderer, "db"));
    await press(link(renderer, "Delete Secret"));
    assert.equal(one(renderer, "dialog", "Delete \"db\"?").props["aria-label"], "Delete \"db\"?");
    assert.equal(dialogButton(renderer, "Delete \"db\"?", "Delete (5)").props.disabled, true);
    await wait(4000);
    assert.equal(dialogButton(renderer, "Delete \"db\"?", "Delete (1)").props.disabled, true);
    await wait(1000);
    await press(dialogButton(renderer, "Delete \"db\"?", "Delete"));
    assert.deepEqual(deletions(server), ["POST delete {\"name\":\"db\"}"]);
    assert.equal(find(renderer, "dialog", "Delete \"db\"?").length, 0);
    assert.ok(pageText(renderer).includes("1 secret deleted."), pageText(renderer));
    assert.equal(server.sent.filter((call) => call.path === "list").length, 2);
  } finally {
    mock.timers.reset();
  }
});

test("a secret deleted from the menu of its row goes through the same confirmation", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer, server } = await openSecrets("/secrets");
    await press(within(rowOf(renderer, "db"), "button", "Delete"));
    await wait(5000);
    await press(dialogButton(renderer, "Delete \"db\"?", "Delete"));
    assert.deepEqual(deletions(server), ["POST delete {\"name\":\"db\"}"]);
  } finally {
    mock.timers.reset();
  }
});

test("several secrets checked are deleted one after the other, each name once", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer, server } = await openSecrets("/secrets");
    await check(renderer, "db");
    await check(renderer, "web");
    await press(link(renderer, "Delete Selected"));
    await wait(5000);
    await press(dialogButton(renderer, "Delete the 2 secrets checked?", "Delete"));
    assert.deepEqual(deletions(server), ["POST delete {\"name\":\"db\"}", "POST delete {\"name\":\"web\"}"]);
    assert.ok(pageText(renderer).includes("2 secrets deleted."), pageText(renderer));
  } finally {
    mock.timers.reset();
  }
});

test("a deletion that fails stops at its name and says how many went before it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const answers = running({
      "POST delete": (body) => (body.name === "web" ? refused(500, "the vault is busy") : ok({ deleted: true })),
    });
    const { renderer, server } = await openSecrets("/secrets", answers);
    await check(renderer, "db");
    await check(renderer, "web");
    await press(link(renderer, "Delete Selected"));
    await wait(5000);
    await press(dialogButton(renderer, "Delete the 2 secrets checked?", "Delete"));
    assert.equal(deletions(server).length, 2);
    assert.ok(pageText(renderer).includes("Not everything is deleted, 1 done: the vault is busy"), pageText(renderer));
  } finally {
    mock.timers.reset();
  }
});

test("a value the service would give is never drawn, asked for or sent by the page, in any state", async () => {
  const withValue = {
    "POST describe": (body) => ok({ ...DESCRIBED[body.name], value: VALUE_MARKER, values: { password: VALUE_MARKER } }),
    "POST list": ok({ secrets: [{ name: "db", version: 1, updated: "2026-11-20T08:30:00Z", value: VALUE_MARKER }], truncated: false }),
    "POST tickets": ok({ ticket: "T".repeat(43), expires: "2026-12-25T10:01:00Z", value: VALUE_MARKER }),
  };
  const states = [
    running(withValue),
    running({ ...withValue, "GET status": ok({ state: "sealed", version: "2.7.4" }) }),
    running({ ...withValue, "GET status": ok({ state: "stopped", version: "2.7.4" }) }),
    running({ ...withValue, "GET status": refused(404, "no such service") }),
  ];
  for (const answers of states) {
    const { renderer, server } = await openSecrets("/secrets", answers);
    if (renderer.root.findAll((node) => node.props["data-name"] === "db").length) {
      await press(rowOf(renderer, "db"));
      await press(one(renderer, "button", "Show value"));
    }
    assert.equal(pageText(renderer).includes(VALUE_MARKER), false);
    assert.equal(frames(renderer).some((frame) => frame.src.includes(VALUE_MARKER)), false);
    assert.equal(JSON.stringify(server.sent).includes(VALUE_MARKER), false);
    assert.equal(server.asked.some((address) => /value|values|read/.test(address)), false);
  }
});
