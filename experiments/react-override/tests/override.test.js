// Tests of the React override with the real React 18, in place of the script of Drive: a stand-in for
// webpack hands React over, and stand-ins for the components of Drive carry the names Drive gives them.
// Usage, in a disposable container:
//   docker run --rm -v "$PWD/experiments/react-override:/src:ro" node:22-alpine sh -c \
//     'mkdir /deps && cd /deps && npm install --silent --no-audit --no-fund react@18.3.1 react-test-renderer@18.3.1 \
//      && NODE_PATH=/deps/node_modules node --test --experimental-test-coverage /src/tests/override.test.js'
"use strict";

const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const React = require("react");
const jsxRuntime = require("react/jsx-runtime");
const TestRenderer = require("react-test-renderer");

const CHUNKS = "WEBPACK_CHUNK_DRIVE_@ubnt/unifi-drive-ui@9.9.9";
// The override as apply.sh installs it: with the name of the chunk list of this Drive.
const OVERRIDE = path.join(os.tmpdir(), "unas-kit-override.js");
fs.writeFileSync(OVERRIDE, fs.readFileSync(path.join(__dirname, "..", "override.js"), "utf8").replace("@DRIVE_CHUNKS@", CHUNKS));
const ORIGINAL = { createElement: React.createElement, cloneElement: React.cloneElement, jsx: jsxRuntime.jsx, jsxs: jsxRuntime.jsxs, error: console.error };
const MESSAGES = { smb: "SMB", nfs: "NFS", on: "Enabled", off: "Disabled" };

globalThis.window = globalThis;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The modules of the stand-in for Drive. The override finds a module by its source: the comment inside
// each one holds what the source of the real module holds.
const MODULES = {
  14304: function (module) {
    // React: version="18.3.1", useState, createElement.
    module.exports = React;
  },
  47400: function (module) {
    // react-dom: version="18.3.1", useState, createElement, and __reactContainer$.
    module.exports = {};
  },
  73335: function (module) {
    // The jsx functions: e.jsx=a, e.jsxs=a.
    module.exports = jsxRuntime;
  },
  1: function (module) {
    module.exports = {};
  },
};

// Returns the list where webpack registers its chunks: it hands its require to the code of a chunk.
function webpackChunks(modules) {
  const cache = {};
  const require = (id) => {
    if (!cache[id]) {
      cache[id] = { exports: {} };
      modules[id](cache[id]);
    }
    return cache[id].exports;
  };
  require.m = modules;
  const chunks = [];
  chunks.push = (chunk) => { if (chunk[2]) chunk[2](require); };
  return chunks;
}

// Returns a stand-in for a styled component of Drive, with the name Drive gives it.
function named(name, tag) {
  const component = (props) => ORIGINAL.createElement(tag, { "data-unas-kit": props["data-unas-kit"] }, props.children);
  component.displayName = name;
  return component;
}

const Card = named("styles__DashboardCard", "section");
const Property = named("FileServices__Property", "div");
const Label = named("FileServices__PropertyLabel", "span");
const Value = named("FileServices__PropertyValue", "span");
const Text = named("Text", "b");
// Drive draws a text as a component that takes the name of a message and no child.
const Message = (props) => MESSAGES[props.id];

// Returns a row as Drive creates it: a label and a value, each a message inside its wrappers.
function driveRow(label, value) {
  return React.createElement(Property, null,
    React.createElement(Label, null, React.createElement(Text, { size: "body" }, React.createElement(Message, { id: label }))),
    React.createElement(Value, null, React.createElement(Text, { size: "body" }, React.createElement(Message, { id: value }))));
}

// Returns the card "File Services" as Drive creates it: no property, the rows in a fragment.
function fileServices() {
  return React.createElement(Card, null,
    React.createElement("h2", null, "File Services"),
    React.createElement(React.Fragment, null, driveRow("smb", "on"), driveRow("nfs", "off"), React.createElement("p", null, "tip")));
}

// Returns the answers of fetch for a NAS without the kit, or with it.
function nas(answers) {
  const asked = [];
  const fetch = (address) => {
    asked.push(address);
    const answer = answers[address.replace("/proxy/drive/api/v2/iscsi/", "")] || { status: 404 };
    return Promise.resolve({ status: answer.status, ok: answer.status === 200, json: () => Promise.resolve(answer.body) });
  };
  return { fetch, asked };
}

const KIT = {
  "ext/s3/status": { status: 200, body: { state: "running" } },
  luns: { status: 200, body: { luns: [{ activeHostInitiators: ["iqn.a"] }, { activeHostInitiators: ["iqn.a"] }, { activeHostInitiators: [] }] } },
};

// Runs the code of Drive as webpack starts it: it creates its list, then makes it hand over its require.
function driveRuns() {
  const chunks = globalThis[CHUNKS] = globalThis[CHUNKS] || [];
  chunks.push = webpackChunks(MODULES).push;
}

// Loads the override as nginx makes the browser run it: after the script of Drive, before Drive draws.
function load(options) {
  const errors = [];
  console.error = (...parts) => errors.push(parts.join(" "));
  if (options.chunks !== null) globalThis[CHUNKS] = options.chunks || webpackChunks(MODULES);
  globalThis.fetch = (options.nas || nas({})).fetch;
  delete require.cache[OVERRIDE];
  require(OVERRIDE);
  return { state: globalThis.unasProKit, errors };
}

// Draws an element, waits for the rows to be read, and returns the text of each line of the card.
async function draw(element) {
  let renderer;
  await TestRenderer.act(async () => { renderer = TestRenderer.create(element); });
  await TestRenderer.act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  return lines(renderer.toJSON());
}

// Returns the text of a drawn node.
function textOf(node) {
  if (node === null) return "";
  if (typeof node === "string") return node;
  return (node.children || []).map(textOf).join(node.type === "div" ? " | " : "");
}

// Returns one text per child of the drawn card, with a mark on the rows of the kit.
function lines(card) {
  return (card.children || []).map((child) => (child.props["data-unas-kit"] ? "kit:" : "") + textOf(child));
}

afterEach(() => {
  React.createElement = ORIGINAL.createElement;
  React.cloneElement = ORIGINAL.cloneElement;
  jsxRuntime.jsx = ORIGINAL.jsx;
  jsxRuntime.jsxs = ORIGINAL.jsxs;
  console.error = ORIGINAL.error;
  delete globalThis[CHUNKS];
  delete globalThis.unasProKit;
});

test("a NAS without the kit: both rows say so, after the last row of Drive and before the tip", async () => {
  const server = nas({});
  const { state, errors } = load({ nas: server });
  assert.equal(state.installed, true);
  assert.deepEqual(await draw(fileServices()), ["File Services", "SMB | Enabled", "NFS | Disabled", "kit:S3 | Not Installed", "kit:iSCSI | Not Installed", "tip"]);
  assert.deepEqual(server.asked, ["/proxy/drive/api/v2/iscsi/ext/s3/status"]);
  assert.deepEqual({ waiting: state.waiting, cards: state.cards, hits: state.hits, off: state.off, error: state.error }, { waiting: false, cards: 1, hits: 1, off: false, error: "" });
  assert.deepEqual(errors, []);
});

test("a NAS with the kit: the state of the S3 server and the hosts connected, each counted once", async () => {
  load({ nas: nas(KIT) });
  assert.deepEqual((await draw(fileServices())).slice(3, 5), ["kit:S3 | Running", "kit:iSCSI | 1 Host Connected"]);
});

test("the iSCSI row counts no host, and several hosts", async () => {
  const luns = (hosts) => ({ ...KIT, luns: { status: 200, body: { luns: [{ activeHostInitiators: hosts }] } } });
  load({ nas: nas(luns([])) });
  assert.equal((await draw(fileServices()))[4], "kit:iSCSI | No Host Connected");
  globalThis.fetch = nas(luns(["iqn.a", "iqn.b"])).fetch;
  assert.equal((await draw(fileServices()))[4], "kit:iSCSI | 2 Hosts Connected");
});

test("each state of the S3 server has its text", async () => {
  load({});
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
  assert.deepEqual({ cards: state.cards, hits: state.hits }, { cards: 3, hits: 0 });
});

test("rows the override cannot copy leave the card as Drive created it", async () => {
  const { state } = load({ nas: nas(KIT) });
  const odd = React.createElement(Property, null, React.createElement(Label, null, "SMB"), React.createElement(Value, null, React.createElement("i", null, "a"), React.createElement("i", null, "b")));
  const bare = React.createElement(Property, null, React.createElement(Label, null), "Enabled");
  const card = React.createElement(Card, null, React.createElement(React.Fragment, null, odd, bare, React.createElement(Property, null, "alone")));
  assert.deepEqual(await draw(card), ["SMB | ab", " | Enabled", "alone"]);
  assert.equal(state.hits, 0);
});

test("a label that is a plain text is copied too", async () => {
  load({ nas: nas(KIT) });
  const row = React.createElement(Property, null, React.createElement(Label, null, "SMB"), React.createElement(Value, null, "Enabled"));
  assert.deepEqual(await draw(React.createElement(Card, null, row)), ["SMB | Enabled", "kit:S3 | Running", "kit:iSCSI | 1 Host Connected"]);
});

test("an API that fails shows on both rows and in the state", async () => {
  const { state, errors } = load({ nas: nas({ "ext/s3/status": { status: 500 } }) });
  assert.deepEqual((await draw(fileServices())).slice(3, 5), ["kit:S3 | Unavailable", "kit:iSCSI | Unavailable"]);
  assert.equal(state.error, "rows not read: ext/s3/status answers HTTP 500");
  assert.deepEqual(errors, ["unas-pro-kit: rows not read: ext/s3/status answers HTTP 500"]);
});

test("an unknown state of the S3 server, and a kit without its LUNs, are failures", async () => {
  const { state } = load({ nas: nas({ ...KIT, "ext/s3/status": { status: 200, body: { state: "melting" } } }) });
  assert.equal((await draw(fileServices()))[3], "kit:S3 | Unavailable");
  assert.equal(state.error, "rows not read: unknown state of the S3 server: melting");
  globalThis.fetch = nas({ "ext/s3/status": KIT["ext/s3/status"] }).fetch;
  assert.equal((await draw(fileServices()))[4], "kit:iSCSI | Unavailable");
  assert.equal(state.error, "rows not read: the kit answers for S3 and not for the LUNs");
});

test("rows that fail to draw are dropped alone: the card keeps the rows of Drive", async () => {
  const { state } = load({ nas: nas(KIT) });
  const element = fileServices();
  React.cloneElement = () => { throw new Error("no copy"); };
  assert.deepEqual(await draw(element), ["File Services", "SMB | Enabled", "NFS | Disabled", "tip"]);
  assert.equal(state.error, "rows not drawn: no copy");
  assert.equal(state.off, false);
});

test("a failure of the wrapper switches it off: Drive creates its cards as before", async () => {
  const { state } = load({ nas: nas(KIT) });
  const trap = { get type() { throw new Error("odd child"); } };
  const element = React.createElement(Card, { "data-check": "kept" }, trap);
  assert.equal(element.type, Card);
  assert.equal(element.props.children, trap);
  assert.deepEqual({ off: state.off, error: state.error }, { off: true, error: "override switched off: odd child" });
  assert.deepEqual(await draw(fileServices()), ["File Services", "SMB | Enabled", "NFS | Disabled", "tip"]);
  assert.equal(state.hits, 0);
});

test("the UniFi OS portal runs the code of Drive after the script: the override waits for the end of that code", async () => {
  const { state, errors } = load({ chunks: null, nas: nas(KIT) });
  assert.deepEqual({ installed: state.installed, waiting: state.waiting }, { installed: false, waiting: true });
  assert.equal(React.createElement, ORIGINAL.createElement);
  driveRuns();
  assert.equal(state.installed, false);
  await Promise.resolve();
  assert.deepEqual({ installed: state.installed, waiting: state.waiting, error: state.error }, { installed: true, waiting: false, error: "" });
  // Each later chunk of Drive names the list again: the override is installed once.
  driveRuns();
  await Promise.resolve();
  assert.deepEqual(await draw(fileServices()), ["File Services", "SMB | Enabled", "NFS | Disabled", "kit:S3 | Running", "kit:iSCSI | 1 Host Connected", "tip"]);
  assert.deepEqual(errors, []);
});

test("a Drive that never runs leaves React as it is", () => {
  const { state, errors } = load({ chunks: null });
  assert.deepEqual({ installed: state.installed, waiting: state.waiting, error: state.error }, { installed: false, waiting: true, error: "" });
  assert.equal(React.createElement, ORIGINAL.createElement);
  assert.deepEqual(errors, []);
});

test("a list that cannot be watched is a failure, and Drive is left alone", () => {
  const define = Object.defineProperty;
  Object.defineProperty = () => { throw new Error("sealed"); };
  try {
    const { state } = load({ chunks: null });
    assert.deepEqual({ waiting: state.waiting, error: state.error }, { waiting: false, error: "override not installed: sealed" });
  } finally {
    Object.defineProperty = define;
  }
  assert.equal(React.createElement, ORIGINAL.createElement);
});

test("a webpack that does not hand over its require, and a Drive without React 18, wrap nothing", () => {
  assert.equal(load({ chunks: [] }).state.error, "override not installed: webpack did not hand over its require");
  const { 14304: _react, ...withoutReact } = MODULES;
  assert.equal(load({ chunks: webpackChunks(withoutReact) }).state.error, "override not installed: expected one module for React 18, found 0");
  const twice = { ...MODULES, 73336: MODULES[73335] };
  assert.equal(load({ chunks: webpackChunks(twice) }).state.error, "override not installed: expected one module for the jsx functions of React, found 2");
  assert.equal(React.createElement, ORIGINAL.createElement);
  assert.equal(jsxRuntime.jsx, ORIGINAL.jsx);
});
