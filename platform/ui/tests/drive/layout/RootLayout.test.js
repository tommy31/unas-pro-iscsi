// Tests of drive/layout/RootLayout.js: the pages of the kit, shown in the place of the page of Drive.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { React, FILES, KIT, STOCK, Layout, SideNav, DriveWithJsx, router, flags, without, fileServices, nas, load, draw, open, press, menu, page } = require("../../stand-ins.js");

const FILE = FILES.layout;

test("the S3 entry opens the S3 page in the layout of Drive, and Drive does not leave for its dashboard", async () => {
  const server = nas({});
  const { state } = load({ nas: server });
  const renderer = await open("/dashboard", STOCK);
  await press(renderer, "S3");
  assert.equal(router.pathname, "/s3");
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "[S3]", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
  assert.match(page(renderer), /Create Bucket .* S3 Server .* Not Installed .* Clear Filters /);
  assert.deepEqual(server.asked, ["/proxy/drive/api/v2/iscsi/ext/s3/status"]);
  await press(renderer, "Home");
  assert.equal(page(renderer), "files of Drive");
  assert.deepEqual(menu(renderer), ["Dashboard", "[Home]", "S3", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
  assert.deepEqual({ kind: state.files[FILE].kind, on: state.files[FILE].on, error: state.files[FILE].error }, { kind: "override", on: true, error: "" });
  assert.equal(state.files[FILE].hits >= 1, true);
});

test("a page loaded at the address of the S3 page, or under it, shows the S3 page", async () => {
  load({ nas: nas({ ...KIT, "ext/s3/status": { status: 200, body: { state: "stopped" } } }) });
  const renderer = await open("/s3", STOCK);
  assert.match(page(renderer), /Create Bucket .* S3 Server .* Stopped .* Clear Filters /);
  assert.equal(router.pathname, "/s3");
  const under = await open("/s3/photos/2026", STOCK);
  assert.match(page(under), /Create Bucket .* S3 Server .* Stopped .* Clear Filters /);
  assert.deepEqual(menu(under), ["Dashboard", "Home", "[S3]", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
});

test("an address that is neither a page of Drive nor a page of the kit: Drive leaves for its dashboard as before", async () => {
  load();
  const renderer = await open("/s3-other", STOCK);
  assert.equal(router.pathname, "/dashboard");
  assert.equal(page(renderer), "dashboard of Drive");
});

test("a Drive written with the jsx functions shows the S3 page too", async () => {
  load();
  const renderer = await open("/home", STOCK, DriveWithJsx);
  await press(renderer, "S3");
  assert.match(page(renderer), /Create Bucket .* S3 Server .* Not Installed .* Clear Filters /);
});

test("a layout whose menu holds no page of the kit keeps its page", () => {
  const { state } = load();
  const plain = React.createElement(SideNav, { items: [] });
  const drawn = React.createElement("p", null, "page of Drive");
  assert.equal(React.createElement(Layout, { sideNav: plain }, drawn).props.children, drawn);
  assert.equal(React.createElement(Layout, { sideNav: false }, drawn).props.children, drawn);
  assert.equal(React.createElement(Layout, { sideNav: "menu" }, drawn).props.children, drawn);
  assert.equal(state.files[FILE].seen, 0);
});

test("a page of the kit that fails to draw leaves the menu and the layout of Drive, and is kept on the file of the page", async () => {
  const { state } = load();
  flags.emptyPageFails = true;
  const renderer = await open("/s3", STOCK);
  assert.equal(page(renderer), "");
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "[S3]", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
  assert.deepEqual({ on: state.files[FILES.page].on, error: state.files[FILES.page].error }, { on: true, error: "page not drawn: no page" });
  assert.equal(state.files[FILE].error, "");
});

test("a Drive whose router is not found shows no page of the kit, and keeps the rows of the dashboard", async () => {
  const { state } = load({ modules: without(47767), nas: nas(KIT) });
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: false, error: "not set up: expected one export for the location of the router of Drive, found 0" });
  assert.deepEqual(menu(await open("/dashboard", STOCK)), ["[Dashboard]", "Home", "BackupTasks", "UserMgmt", "Settings"]);
  assert.deepEqual((await draw(fileServices())).slice(3, 5), ["kit:S3 | Running", "kit:iSCSI | 1 Host Connected"]);
  assert.equal(state.files[FILES.rows].on, true);
});

test("the Secrets entry opens the Secrets page in the layout of Drive", async () => {
  const { vault, running, text } = require("../../pages/secrets/secrets-stand-ins.js");
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  load({ nas: vault(running()) });
  const renderer = await open("/dashboard", STOCK);
  await press(renderer, "Secrets");
  assert.equal(router.pathname, "/secrets");
  assert.match(text(renderer.root.findByType("article")), /Vault Running/);
});
