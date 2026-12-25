// Tests of drive/dashboard/FileServices.js: the rows the kit adds to the card "File Services" of the dashboard.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { React, jsxRuntime, FILES, KIT, Card, Property, Label, Value, driveRow, fileServices, nas, load, render, draw, marks } = require("../../stand-ins.js");

const FILE = FILES.rows;

test("a NAS without the kit: both rows say so, after the last row of Drive and before the tip", async () => {
  const server = nas({});
  const { state, errors } = load({ nas: server });
  assert.equal(state.installed, true);
  assert.deepEqual(await draw(fileServices()), ["File Services", "SMB | Enabled", "NFS | Disabled", "kit:S3 | Not Installed", "kit:iSCSI | Not Installed", "tip"]);
  assert.deepEqual(server.asked, ["/proxy/drive/api/v2/iscsi/ext/s3/status"]);
  assert.deepEqual(state.files[FILE], { kind: "override", on: true, seen: 1, hits: 1, error: "" });
  assert.deepEqual({ waiting: state.waiting, error: state.error }, { waiting: false, error: "" });
  assert.deepEqual(errors, []);
});

test("a NAS with the kit: the state of the S3 server and the hosts connected, each counted once", async () => {
  load({ nas: nas(KIT) });
  assert.deepEqual((await draw(fileServices())).slice(3, 5), ["kit:S3 | Running", "kit:iSCSI | 1 Host Connected"]);
});

test("the rows carry the path of this file, which leads from the page back to the code", async () => {
  load({ nas: nas(KIT) });
  assert.deepEqual(marks(await render(fileServices())), [FILE, FILE]);
});

test("the iSCSI row counts no host, and several hosts", async () => {
  const luns = (hosts) => ({ ...KIT, luns: { status: 200, body: { luns: [{ activeHostInitiators: hosts }] } } });
  load({ nas: nas(luns([])) });
  assert.equal((await draw(fileServices()))[4], "kit:iSCSI | No Host Connected");
  globalThis.fetch = nas(luns(["iqn.a", "iqn.b"])).fetch;
  assert.equal((await draw(fileServices()))[4], "kit:iSCSI | 2 Hosts Connected");
});

test("each state of the S3 server has its text", async () => {
  load();
  for (const [stateName, text] of [["stopped", "Stopped"], ["not_installed", "Not Installed"], ["not_configured", "Not Installed"], ["error", "Unavailable"]]) {
    globalThis.fetch = nas({ ...KIT, "ext/s3/status": { status: 200, body: { state: stateName } } }).fetch;
    assert.equal((await draw(fileServices()))[3], "kit:S3 | " + text);
  }
});

test("a card created by the jsx functions, with its rows as direct children", async () => {
  load({ nas: nas(KIT) });
  const card = jsxRuntime.jsxs(Card, { children: [jsxRuntime.jsx("h2", { children: "File Services" }, "title"), React.cloneElement(driveRow("smb", "on"), { key: "smb" })] });
  assert.deepEqual(await draw(card), ["File Services", "SMB | Enabled", "kit:S3 | Running", "kit:iSCSI | 1 Host Connected"]);
});

test("another card of the dashboard, and a card with one child, stay as Drive created them", async () => {
  const { state } = load({ nas: nas(KIT) });
  const storage = React.createElement(Card, null, React.createElement("h2", null, "Storage"), React.createElement("p", null, "12 TB"));
  assert.deepEqual(await draw(storage), ["Storage", "12 TB"]);
  assert.deepEqual(await draw(jsxRuntime.jsx(Card, { children: jsxRuntime.jsx("h2", { children: "Shared Drives" }) })), ["Shared Drives"]);
  assert.deepEqual(await draw(React.createElement(Card, null)), []);
  assert.deepEqual({ seen: state.files[FILE].seen, hits: state.files[FILE].hits }, { seen: 3, hits: 0 });
});

test("rows the override cannot copy leave the card as Drive created it", async () => {
  const { state } = load({ nas: nas(KIT) });
  const odd = React.createElement(Property, null, React.createElement(Label, null, "SMB"), React.createElement(Value, null, React.createElement("i", null, "a"), React.createElement("i", null, "b")));
  const bare = React.createElement(Property, null, React.createElement(Label, null), "Enabled");
  const card = React.createElement(Card, null, React.createElement(React.Fragment, null, odd, bare, React.createElement(Property, null, "alone")));
  assert.deepEqual(await draw(card), ["SMB | ab", " | Enabled", "alone"]);
  assert.equal(state.files[FILE].hits, 0);
});

test("a label that is a plain text is copied too", async () => {
  load({ nas: nas(KIT) });
  const row = React.createElement(Property, null, React.createElement(Label, null, "SMB"), React.createElement(Value, null, "Enabled"));
  assert.deepEqual(await draw(React.createElement(Card, null, row)), ["SMB | Enabled", "kit:S3 | Running", "kit:iSCSI | 1 Host Connected"]);
});

test("an API that fails shows on both rows, in the state of this file and in the console with its path", async () => {
  const { state, errors } = load({ nas: nas({ "ext/s3/status": { status: 500 } }) });
  assert.deepEqual((await draw(fileServices())).slice(3, 5), ["kit:S3 | Unavailable", "kit:iSCSI | Unavailable"]);
  assert.equal(state.files[FILE].error, "rows not read: ext/s3/status answers HTTP 500");
  assert.deepEqual(errors, ["unas-pro-kit: drive/dashboard/FileServices: rows not read: ext/s3/status answers HTTP 500"]);
});

test("an unknown state of the S3 server, and a kit without its LUNs, are failures", async () => {
  const { state } = load({ nas: nas({ ...KIT, "ext/s3/status": { status: 200, body: { state: "melting" } } }) });
  assert.equal((await draw(fileServices()))[3], "kit:S3 | Unavailable");
  assert.equal(state.files[FILE].error, "rows not read: unknown state of the S3 server: melting");
  globalThis.fetch = nas({ "ext/s3/status": KIT["ext/s3/status"] }).fetch;
  assert.equal((await draw(fileServices()))[4], "kit:iSCSI | Unavailable");
  assert.equal(state.files[FILE].error, "rows not read: the kit answers for S3 and not for the LUNs");
});

test("rows that fail to draw are dropped alone: the card keeps the rows of Drive", async () => {
  const { state } = load({ nas: nas(KIT) });
  const element = fileServices();
  React.cloneElement = () => { throw new Error("no copy"); };
  assert.deepEqual(await draw(element), ["File Services", "SMB | Enabled", "NFS | Disabled", "tip"]);
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: true, error: "rows not drawn: no copy" });
});

test("a failure of the override switches this file off alone: Drive creates its cards as before", async () => {
  const { state } = load({ nas: nas(KIT) });
  const trap = { get type() { throw new Error("odd child"); } };
  const element = React.createElement(Card, { "data-check": "kept" }, trap);
  assert.equal(element.type, Card);
  assert.equal(element.props.children, trap);
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: false, error: "override switched off: odd child" });
  assert.deepEqual([state.files[FILES.menu].on, state.files[FILES.layout].on, state.files[FILES.page].on], [true, true, true]);
  assert.deepEqual(await draw(fileServices()), ["File Services", "SMB | Enabled", "NFS | Disabled", "tip"]);
  assert.equal(state.files[FILE].hits, 0);
});
