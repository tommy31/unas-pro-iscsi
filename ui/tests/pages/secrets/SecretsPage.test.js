// Tests of pages/secrets/SecretsPage.js, pages/secrets/VaultPanel.js, pages/secrets/VaultStates.js,
// pages/secrets/SecretsList.js and pages/secrets/Paths.js: the menu entry, the state of the vault, the flat
// list of secrets, the search, and the names a secret may take.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { router, menu, press: pressMenu } = require("../../stand-ins.js");
const { ok, refused, running, openSecrets, one, find, text, type, SECRETS } = require("./secrets-stand-ins.js");

const PAGE = "pages/secrets/SecretsPage";
const BASE = "/proxy/drive/api/v2/secrets/";

// Returns the text drawn right of the menu.
function pageText(renderer) {
  return text(renderer.root.findByType("article"));
}

// Returns the names of the rows of the table, in the order drawn.
function namesOf(renderer) {
  return renderer.root.findAll((node) => node.type === "div" && node.props.role === "row" && node.props["data-name"] !== undefined)
    .map((node) => node.props["data-name"]);
}

test("the menu holds Secrets after S3, and its address opens the page", async () => {
  const { renderer } = await openSecrets("/dashboard");
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Home", "S3", "Secrets", "BackupTasks", "UserMgmt", "Settings"]);
  await pressMenu(renderer, "Secrets");
  assert.equal(router.pathname, "/secrets");
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "S3", "[Secrets]", "BackupTasks", "UserMgmt", "Settings"]);
});

test("a running vault shows its state and version, then the flat list of its secrets, with no folder", async () => {
  const { renderer, state } = await openSecrets("/secrets");
  assert.ok(pageText(renderer).includes("Vault Running Version 2.7.4"), pageText(renderer));
  assert.deepEqual(namesOf(renderer), ["db", "demo", "web"]);
  assert.equal(find(renderer, "span", "Readable by Kubernetes").length, 0);
  assert.equal(pageText(renderer).includes("External Secrets"), false);
  assert.deepEqual(state.files[PAGE], { kind: "page", on: true, seen: 0, hits: 0, error: "" });
});

test("a vault that is not running draws the whole layout: Create Secret off, one sentence, and no list is asked", async () => {
  const sentences = {
    sealed: ["Sealed", "The secrets vault is sealed, so it serves no secret until it is unsealed on the NAS."],
    stopped: ["Stopped", "The secrets vault is stopped, so it serves no secret until it is started on the NAS."],
  };
  for (const [state, [name, sentence]] of Object.entries(sentences)) {
    const { renderer, server } = await openSecrets("/secrets", running({ "GET status": ok({ state, version: "" }) }));
    assert.equal(one(renderer, "button", "Create Secret").props.disabled, true, state);
    assert.ok(pageText(renderer).includes("Vault " + name), state);
    assert.ok(pageText(renderer).includes(sentence), state);
    assert.equal(find(renderer, "button", "View").length, 0, state);
    assert.deepEqual(server.sent, [], state);
  }
});

test("a NAS without the secrets API has its vault not installed, and says so", async () => {
  const { renderer } = await openSecrets("/secrets", { "GET status": refused(404, "no such service") });
  assert.ok(pageText(renderer).includes("The secrets vault is not installed on this NAS."));
  assert.equal(one(renderer, "button", "Create Secret").props.disabled, true);
});

test("a state the page does not know, or a status that fails, shows the page as not available and is kept by the kit", async () => {
  const unknown = await openSecrets("/secrets", running({ "GET status": ok({ state: "melting" }) }));
  assert.ok(pageText(unknown.renderer).includes("The state of the secrets vault is not available."));
  assert.equal(unknown.state.files[PAGE].error, "page not read: unknown state of the secrets vault: melting");
  assert.deepEqual(unknown.errors, ["unas-pro-kit: pages/secrets/SecretsPage: page not read: unknown state of the secrets vault: melting"]);
  const failing = await openSecrets("/secrets", running({ "GET status": refused(500, "no") }));
  assert.equal(failing.state.files[PAGE].error, "page not read: status answers HTTP 500");
});

test("the search matches anywhere in the full name, so a prefix of a grouped name finds it", async () => {
  const grouped = running({ "POST list": ok({ secrets: [...SECRETS, { name: "k8s/truc/machin", version: 1, updated: "2026-12-04T08:30:00Z" }], truncated: false }) });
  const { renderer } = await openSecrets("/secrets", grouped);
  await type(one(renderer, "input", "Search secrets"), "k8s/");
  assert.deepEqual(namesOf(renderer), ["k8s/truc/machin"]);
  await type(one(renderer, "input", "Search secrets"), "TRUC");
  assert.deepEqual(namesOf(renderer), ["k8s/truc/machin"]);
});

test("an address under the page shows the same list, and no address names a folder", async () => {
  const { renderer, server } = await openSecrets("/secrets/anything/deeper");
  assert.deepEqual(namesOf(renderer), ["db", "demo", "web"]);
  assert.equal(pageText(renderer).includes("folder"), false);
  assert.deepEqual(server.asked.map((address) => address.replace(BASE, "")), ["status", "list"]);
});

test("an empty vault says how a secret is made in it", async () => {
  const { renderer } = await openSecrets("/secrets", running({ "POST list": ok({ secrets: [], truncated: false }) }));
  assert.ok(pageText(renderer).includes("This Vault Is Empty A secret is created with Create Secret."));
});

test("a list the API refuses says why, in the centre of the page", async () => {
  const { renderer } = await openSecrets("/secrets", running({ "POST list": refused(403, "you may not read the vault") }));
  assert.ok(pageText(renderer).includes("The secrets are not listed: you may not read the vault"));
});

test("the search keeps the secrets whose name holds the text, and says when none does", async () => {
  const { renderer } = await openSecrets("/secrets");
  await type(one(renderer, "input", "Search secrets"), "DEM");
  assert.deepEqual(namesOf(renderer), ["demo"]);
  await type(one(renderer, "input", "Search secrets"), "zzz");
  assert.ok(pageText(renderer).includes("No Rows Found"));
  await type(one(renderer, "input", "Search secrets"), "");
  assert.deepEqual(namesOf(renderer), ["db", "demo", "web"]);
});

test("the list is asked with an empty body, and no address of a call holds a name", async () => {
  const { server } = await openSecrets("/secrets");
  assert.deepEqual(server.sent.map((call) => call.path + " " + JSON.stringify(call.body)), ["list {}"]);
  assert.deepEqual(server.asked.map((address) => address.replace(BASE, "")), ["status", "list"]);
  assert.equal(server.asked.some((address) => /db|demo|web/.test(address)), false);
});

test("the page and the pieces of the table carry the paths of their files", async () => {
  const { renderer } = await openSecrets("/secrets");
  const marks = new Set(renderer.root.findAll((node) => typeof node.type === "string" && node.props["data-unas-kit"]).map((node) => node.props["data-unas-kit"]));
  assert.ok(marks.has(PAGE), [...marks].join(" "));
  assert.ok(marks.has("pages/secrets/SecretsBrowser"), [...marks].join(" "));
  assert.ok(marks.has("pages/secrets/SecretTable"), [...marks].join(" "));
});
