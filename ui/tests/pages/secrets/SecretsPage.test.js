// Tests of pages/secrets/SecretsPage.js, pages/secrets/VaultPanel.js, pages/secrets/VaultStates.js,
// pages/secrets/SecretsList.js and pages/secrets/Paths.js: the menu entry, the state of the vault, the
// folders, the Kubernetes label, and the search.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { router, menu, press: pressMenu } = require("../../stand-ins.js");
const { ok, refused, running, openSecrets, one, find, text, link, rowOf, press, type } = require("./secrets-stand-ins.js");

const PAGE = "pages/secrets/SecretsPage";

// Returns the text drawn right of the menu.
function pageText(renderer) {
  return text(renderer.root.findByType("article"));
}

// Returns the rows of the table, each as its text: the first word of a row is its name.
function rowsOf(renderer) {
  return renderer.root.findAll((node) => node.type === "div" && node.props.role === "row" && node.props["data-path"] !== undefined).map(text);
}

// Returns the names of the rows of the table.
function namesOf(renderer) {
  return rowsOf(renderer).map((line) => line.split(" ")[0]);
}

test("the menu holds Secrets after Home, and its address opens the page", async () => {
  const { renderer } = await openSecrets("/dashboard");
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Home", "S3", "Secrets", "BackupTasks", "UserMgmt", "Settings"]);
  await pressMenu(renderer, "Secrets");
  assert.equal(router.pathname, "/secrets");
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "S3", "[Secrets]", "BackupTasks", "UserMgmt", "Settings"]);
});

test("a running vault shows its state and version, then the root: the folders, then the secrets", async () => {
  const { renderer, state } = await openSecrets("/secrets");
  assert.ok(pageText(renderer).includes("Vault Running Version 2.7.4"), pageText(renderer));
  assert.deepEqual(namesOf(renderer), ["k8s", "ops", "demo"]);
  assert.deepEqual(state.files[PAGE], { kind: "page", on: true, seen: 0, hits: 0, error: "" });
});

test("a vault that is not running draws the whole layout: New Secret off, one sentence, and no list is asked", async () => {
  const sentences = {
    sealed: ["Sealed", "The secrets vault is sealed, so it serves no secret until it is unsealed on the NAS."],
    stopped: ["Stopped", "The secrets vault is stopped, so it serves no secret until it is started on the NAS."],
    not_installed: ["Not Installed", "The secrets vault is not installed on this NAS."],
  };
  for (const [state, [name, sentence]] of Object.entries(sentences)) {
    const { renderer, server } = await openSecrets("/secrets", running({ "GET status": ok({ state, version: "" }) }));
    assert.equal(one(renderer, "button", "New Secret").props.disabled, true, state);
    assert.ok(pageText(renderer).includes("Vault " + name), state);
    assert.ok(pageText(renderer).includes(sentence), state);
    assert.equal(find(renderer, "button", "View").length, 0, state);
    assert.deepEqual(server.sent, [], state);
  }
});

test("a NAS without the secrets API has its vault not installed, and says so", async () => {
  const { renderer } = await openSecrets("/secrets", { "GET status": refused(404, "no such service") });
  assert.ok(pageText(renderer).includes("The secrets vault is not installed on this NAS."));
  assert.equal(one(renderer, "button", "New Secret").props.disabled, true);
});

test("a state the page does not know, or a status that fails, shows the page as not available and is kept by the kit", async () => {
  const unknown = await openSecrets("/secrets", running({ "GET status": ok({ state: "melting" }) }));
  assert.ok(pageText(unknown.renderer).includes("The state of the secrets vault is not available."));
  assert.equal(unknown.state.files[PAGE].error, "page not read: unknown state of the secrets vault: melting");
  assert.deepEqual(unknown.errors, ["unas-pro-kit: pages/secrets/SecretsPage: page not read: unknown state of the secrets vault: melting"]);
  const failing = await openSecrets("/secrets", running({ "GET status": refused(500, "no") }));
  assert.equal(failing.state.files[PAGE].error, "page not read: status answers HTTP 500");
});

test("an address that names no folder of the vault says so", async () => {
  const { renderer } = await openSecrets("/secrets/%E0%A4%A");
  assert.ok(pageText(renderer).includes("This address names no folder of the vault."));
});

test("a press on a folder enters it; the path goes back to the root and each folder of the path is a step", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(rowOf(renderer, "k8s/"));
  assert.equal(router.pathname, "/secrets/k8s/");
  assert.deepEqual(namesOf(renderer), ["apps", "db"]);
  await press(rowOf(renderer, "k8s/apps/"));
  assert.equal(router.pathname, "/secrets/k8s/apps/");
  assert.deepEqual(namesOf(renderer), ["api-key"]);
  await press(link(renderer, "k8s"));
  assert.equal(router.pathname, "/secrets/k8s/");
  await press(link(renderer, "Secrets"));
  assert.equal(router.pathname, "/secrets");
});

test("the folder named by the status carries a label at the root; inside it a line says what Kubernetes reads", async () => {
  const root = await openSecrets("/secrets");
  assert.equal(find(root.renderer, "span", "Readable by Kubernetes").length, 1);
  assert.equal(pageText(root.renderer).includes("External Secrets in the cluster"), false);
  const inside = await openSecrets("/secrets/k8s/apps/");
  assert.ok(pageText(inside.renderer).includes("External Secrets in the cluster can read every secret of this folder."));
  assert.equal(find(inside.renderer, "span", "Readable by Kubernetes").length, 0);
  const elsewhere = await openSecrets("/secrets/ops/");
  assert.equal(pageText(elsewhere.renderer).includes("External Secrets in the cluster"), false);
});

test("the search keeps the rows of the open folder whose name holds the text, and says when none does", async () => {
  const { renderer } = await openSecrets("/secrets");
  await type(one(renderer, "input", "Search in Secrets"), "DEM");
  assert.deepEqual(namesOf(renderer), ["demo"]);
  await type(one(renderer, "input", "Search in Secrets"), "zzz");
  assert.ok(pageText(renderer).includes("No Rows Found"));
  await type(one(renderer, "input", "Search in Secrets"), "");
  assert.deepEqual(namesOf(renderer), ["k8s", "ops", "demo"]);
});

test("an empty folder says how a secret is made in it", async () => {
  const { renderer } = await openSecrets("/secrets/ops/");
  assert.ok(pageText(renderer).includes("This Folder Is Empty A secret is created with New Secret."));
});

test("a folder the API cannot list says why, in the centre of the page", async () => {
  const { renderer } = await openSecrets("/secrets", running({ "POST list": refused(403, "you may not read this folder") }));
  assert.ok(pageText(renderer).includes("The secrets are not listed: you may not read this folder"));
});

test("the list is asked with the folder in its body, and no address of a call holds a path", async () => {
  const { server } = await openSecrets("/secrets/k8s/apps/");
  assert.deepEqual(server.sent.map((call) => call.path + " " + JSON.stringify(call.body)), ["list {\"folder\":\"k8s/apps/\"}"]);
  assert.deepEqual(server.asked.map((address) => address.replace("/proxy/drive/api/v2/secrets/", "")), ["status", "list"]);
  assert.equal(server.sent[0].token, "token-of-the-session");
});

test("the page and the pieces of the table carry the paths of their files", async () => {
  const { renderer } = await openSecrets("/secrets");
  const marks = new Set(renderer.root.findAll((node) => typeof node.type === "string" && node.props["data-unas-kit"]).map((node) => node.props["data-unas-kit"]));
  assert.ok(marks.has(PAGE), [...marks].join(" "));
  assert.ok(marks.has("pages/secrets/SecretsBrowser"), [...marks].join(" "));
  assert.ok(marks.has("pages/secrets/SecretTable"), [...marks].join(" "));
});
