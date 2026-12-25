// Tests of pages/secrets/Removal.js, and of what the secrets page never does with a value: the deletion
// goes through the removal dialog of Drive, which waits five seconds, and deletes the secret once; and a
// value that a service would give is never drawn, sent or asked for by the page.
// Usage: see tests/stand-ins.js. The stand-in of the removal dialog is its last button, the one that confirms.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ok, refused, running, openSecrets, one, text, link, press, names, rowOf, panel, panelTitle, frames, VALUE_MARKER, DESCRIBED } = require("./secrets-stand-ins.js");

// Returns the text drawn right of the menu.
function pageText(renderer) {
  return text(renderer.root.findByType("article"));
}

// Returns the calls the page made to delete, as "POST delete body".
function deletions(server) {
  return server.sent.filter((call) => call.path === "delete").map((call) => "POST delete " + JSON.stringify(call.body));
}

test("Delete Secret hands the removal dialog of Drive five seconds, the question and what goes", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  const button = one(renderer, "button", "Delete Secret");
  assert.equal(button.props["data-seconds"], 5);
  assert.equal(button.props["data-title"], "Delete the secret \"db\"?");
  assert.equal(button.props["data-body"], "It deletes the secret db and all its versions in the vault. This page cannot bring it back.");
  assert.deepEqual(deletions(server), []);
});

test("a confirmed deletion deletes the secret once, closes its panel, says so and reads the list again", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Delete Secret"));
  assert.deepEqual(deletions(server), ["POST delete {\"name\":\"db\"}"]);
  assert.equal(panel(renderer), null);
  assert.ok(pageText(renderer).includes("The secret db is deleted."), pageText(renderer));
  assert.equal(server.sent.filter((call) => call.path === "list").length, 2);
});

test("a deletion the vault refuses says why, and keeps the panel of the secret open", async () => {
  const { renderer, server } = await openSecrets("/secrets", running({ "POST delete": refused(500, "the vault is busy") }));
  await press(rowOf(renderer, "web"));
  await press(one(renderer, "button", "Delete Secret"));
  assert.deepEqual(deletions(server), ["POST delete {\"name\":\"web\"}"]);
  assert.ok(pageText(renderer).includes("Not done: the vault is busy"), pageText(renderer));
  assert.equal(panelTitle(renderer), "web");
  assert.equal(server.sent.filter((call) => call.path === "list").length, 1);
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
    if (names(renderer).includes("db")) {
      await press(rowOf(renderer, "db"));
      await press(link(renderer, "Show"));
      assert.equal(frames(renderer).length, 1);
    }
    assert.equal(pageText(renderer).includes(VALUE_MARKER), false);
    assert.equal(frames(renderer).some((frame) => frame.src.includes(VALUE_MARKER)), false);
    assert.equal(JSON.stringify(server.sent).includes(VALUE_MARKER), false);
    assert.equal(server.asked.some((address) => /value|values|read/.test(address)), false);
  }
});
