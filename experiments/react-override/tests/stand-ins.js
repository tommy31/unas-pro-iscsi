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

// Where the stand-in for the router of Drive is, and how a test follows it.
const LocationContext = React.createContext(null);
const router = { pathname: null };
// Set by a test to make the empty page of Drive fail when it is drawn.
let emptyPageFails = false;

// The function of Drive that makes its icons: the icon it returns computes the classes and the size
// of its drawing, with a hook as the one of Drive does, and hands them to that drawing.
const iconOf = function (drawing) {
  const drawn = ORIGINAL.createElement(drawing);
  return (props) => {
    const className = React.useMemo(() => "icon icon-" + props.variant, [props.variant]);
    return React.cloneElement(drawn, { className, baseclassname: props.variant === "fill" ? undefined : "", twotonedclassname: props.variant === "twoTone" ? "twoTone" : undefined, fillclassname: props.variant === "fill" ? "fill" : undefined, width: props.size, height: props.size });
  };
};

// The modules of the stand-in for Drive. The override finds a module by its source: each one holds, in
// a comment or in its code, what the source of the real module holds.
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
  47767: function (module) {
    // The router: v7_relativeSplatPath.
    const d = LocationContext;
    function f(){return React.useContext(d).location}
    module.exports = { C5: function () { return null; }, zy: f, useLocation: f };
  },
  27080: function (module) {
    const mark = { "data-uic-component":"EmptyResult.Root" };
    const EmptyResult = (props) => {
      if (emptyPageFails) throw new Error("no page");
      return ORIGINAL.createElement("section", mark, ORIGINAL.createElement("h1", null, props.title), ORIGINAL.createElement("p", null, props.description));
    };
    EmptyResult.displayName = "EmptyResult_Default";
    module.exports = { A: EmptyResult };
  },
  1: function (module) {
    module.exports = {};
  },
};

// Returns the modules of Drive without these ones.
function without(...ids) {
  return Object.fromEntries(Object.entries(MODULES).filter(([id]) => !ids.includes(Number(id))));
}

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

// Returns an entry of the menu as Drive describes one, with an icon made by the function of Drive,
// or with this component as its icon.
function entry(id, to, type, iconType) {
  const drawing = (props) => ORIGINAL.createElement("svg", { "data-icon": id, className: props.className });
  return { id, to, match: [to], icon: ORIGINAL.createElement(iconType || iconOf(drawing), { variant: "twoTone" }), label: id, type };
}

// Returns an entry that the UniFi OS portal adds to the menu: its icon is a component of the portal, or a plain tag.
function portalEntry(id, iconType) {
  return { id, to: id, match: [id], icon: ORIGINAL.createElement(iconType, { iconName: id, variant: "twoTone" }), label: id, type: "Tertiary" };
}

// The menu of Drive on a NAS where Drive shows its iSCSI page, and on a NAS where it does not. Drive
// keeps the same list while its entries do not change.
const WITH_ISCSI = [entry("Dashboard", "/dashboard"), entry("Home", "/home"), entry("Iscsi", "/iscsi"), entry("BackupTasks", "/backup-tasks"), entry("UserMgmt", "/users", "Secondary"), entry("Settings", "/settings", "Tertiary")];
const STOCK = WITH_ISCSI.filter((item) => item.id !== "Iscsi");
const PAGES = { "/dashboard": "dashboard of Drive", "/home": "files of Drive" };

// The stand-in for the router of Drive: it holds the address and gives the way to change it.
function Router(props) {
  const [pathname, navigate] = React.useState(props.at);
  router.pathname = pathname;
  return ORIGINAL.createElement(LocationContext.Provider, { value: { location: { pathname }, navigate } }, props.children);
}

// One entry of the menu, as Drive draws it: active at the addresses of the entry, and a press goes to its address.
function NavEntry({ to, match, icon, label }) {
  const { location, navigate } = React.useContext(LocationContext);
  const active = match.some((address) => location.pathname.startsWith(address));
  return ORIGINAL.createElement("a", { "aria-label": label, "data-active": active, onClick: () => navigate(to) }, React.cloneElement(icon, { size: 24 }));
}

const SideNav = React.memo(({ items }) => ORIGINAL.createElement("nav", null, items.map((item) => ORIGINAL.createElement(NavEntry, { key: item.id, ...item }))));
const Layout = React.memo(({ sideNav = null, children }) => ORIGINAL.createElement("main", null, sideNav, ORIGINAL.createElement("article", null, children)));

// What Drive draws at an address it has no page for: nothing, and it leaves for its dashboard.
function Leave() {
  const { navigate } = React.useContext(LocationContext);
  React.useEffect(() => { navigate("/dashboard"); }, [navigate]);
  return null;
}

// Returns the page of Drive at this address.
function pageAt(pathname) {
  return PAGES[pathname] ? ORIGINAL.createElement("p", null, PAGES[pathname]) : ORIGINAL.createElement(Leave);
}

// Drive itself, as it creates its layout: the menu with its entries, and the page of the address.
function Drive({ items }) {
  const { location } = React.useContext(LocationContext);
  return React.createElement(Layout, { sideNav: items.length > 0 && React.createElement(SideNav, { items }) },
    React.createElement(React.Suspense, { fallback: null }, pageAt(location.pathname)));
}

// The same Drive, written with the jsx functions.
function DriveWithJsx({ items }) {
  const { location } = React.useContext(LocationContext);
  return jsxRuntime.jsx(Layout, { sideNav: jsxRuntime.jsx(SideNav, { items }), children: jsxRuntime.jsx(React.Suspense, { fallback: null, children: pageAt(location.pathname) }) });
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
  if (options.chunks !== null) globalThis[CHUNKS] = options.chunks || webpackChunks(options.modules || MODULES);
  globalThis.fetch = (options.nas || nas({})).fetch;
  delete require.cache[OVERRIDE];
  require(OVERRIDE);
  return { state: globalThis.unasProKit, errors };
}

// Waits for what the kit reads and for what Drive does once a page is drawn.
async function settle() {
  await TestRenderer.act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}

// Draws an element, waits for the rows to be read, and returns the text of each line of the card.
async function draw(element) {
  let renderer;
  await TestRenderer.act(async () => { renderer = TestRenderer.create(element); });
  await settle();
  return lines(renderer.toJSON());
}

// Opens Drive at an address and returns what is drawn.
async function open(at, items, component = Drive) {
  let renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(ORIGINAL.createElement(Router, { at }, ORIGINAL.createElement(component, { items })));
  });
  await settle();
  return renderer;
}

// Presses an entry of the menu.
async function press(renderer, label) {
  const [link] = renderer.root.findAll((node) => node.type === "a" && node.props["aria-label"] === label);
  await TestRenderer.act(async () => { link.props.onClick(); });
  await settle();
}

// Returns the entries of the drawn menu, the active one in brackets.
function menu(renderer) {
  return renderer.root.findAllByType("a").map((link) => (link.props["data-active"] ? "[" + link.props["aria-label"] + "]" : link.props["aria-label"]));
}

// Returns the text of the drawn page.
function page(renderer) {
  return textOf(renderer.toJSON().children[renderer.toJSON().children.length - 1]);
}

// Returns the text of a drawn node.
function textOf(node) {
  if (node === null) return "";
  if (typeof node === "string") return node;
  return (node.children || []).map(textOf).join(node.type === "div" || node.type === "section" ? " | " : "");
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
  emptyPageFails = false;
  delete globalThis[CHUNKS];
  delete globalThis.unasProKit;
});

test("a NAS without the kit: both rows say so, after the last row of Drive and before the tip", async () => {
  const server = nas({});
  const { state, errors } = load({ nas: server });
  assert.equal(state.installed, true);
  assert.deepEqual(await draw(fileServices()), ["File Services", "SMB | Enabled", "NFS | Disabled", "kit:S3 | Not Installed", "kit:iSCSI | Not Installed", "tip"]);
  assert.deepEqual(server.asked, ["/proxy/drive/api/v2/iscsi/ext/s3/status"]);
  assert.deepEqual({ waiting: state.waiting, error: state.error, rows: state.rows }, { waiting: false, error: "", rows: { on: true, cards: 1, hits: 1, error: "" } });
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
  assert.deepEqual({ cards: state.rows.cards, hits: state.rows.hits }, { cards: 3, hits: 0 });
});

test("rows the override cannot copy leave the card as Drive created it", async () => {
  const { state } = load({ nas: nas(KIT) });
  const odd = React.createElement(Property, null, React.createElement(Label, null, "SMB"), React.createElement(Value, null, React.createElement("i", null, "a"), React.createElement("i", null, "b")));
  const bare = React.createElement(Property, null, React.createElement(Label, null), "Enabled");
  const card = React.createElement(Card, null, React.createElement(React.Fragment, null, odd, bare, React.createElement(Property, null, "alone")));
  assert.deepEqual(await draw(card), ["SMB | ab", " | Enabled", "alone"]);
  assert.equal(state.rows.hits, 0);
});

test("a label that is a plain text is copied too", async () => {
  load({ nas: nas(KIT) });
  const row = React.createElement(Property, null, React.createElement(Label, null, "SMB"), React.createElement(Value, null, "Enabled"));
  assert.deepEqual(await draw(React.createElement(Card, null, row)), ["SMB | Enabled", "kit:S3 | Running", "kit:iSCSI | 1 Host Connected"]);
});

test("an API that fails shows on both rows and in the state", async () => {
  const { state, errors } = load({ nas: nas({ "ext/s3/status": { status: 500 } }) });
  assert.deepEqual((await draw(fileServices())).slice(3, 5), ["kit:S3 | Unavailable", "kit:iSCSI | Unavailable"]);
  assert.equal(state.rows.error, "rows not read: ext/s3/status answers HTTP 500");
  assert.deepEqual(errors, ["unas-pro-kit: rows not read: ext/s3/status answers HTTP 500"]);
});

test("an unknown state of the S3 server, and a kit without its LUNs, are failures", async () => {
  const { state } = load({ nas: nas({ ...KIT, "ext/s3/status": { status: 200, body: { state: "melting" } } }) });
  assert.equal((await draw(fileServices()))[3], "kit:S3 | Unavailable");
  assert.equal(state.rows.error, "rows not read: unknown state of the S3 server: melting");
  globalThis.fetch = nas({ "ext/s3/status": KIT["ext/s3/status"] }).fetch;
  assert.equal((await draw(fileServices()))[4], "kit:iSCSI | Unavailable");
  assert.equal(state.rows.error, "rows not read: the kit answers for S3 and not for the LUNs");
});

test("rows that fail to draw are dropped alone: the card keeps the rows of Drive", async () => {
  const { state } = load({ nas: nas(KIT) });
  const element = fileServices();
  React.cloneElement = () => { throw new Error("no copy"); };
  assert.deepEqual(await draw(element), ["File Services", "SMB | Enabled", "NFS | Disabled", "tip"]);
  assert.deepEqual({ on: state.rows.on, error: state.rows.error }, { on: true, error: "rows not drawn: no copy" });
});

test("a failure of an override switches its part off: Drive creates its cards as before", async () => {
  const { state } = load({ nas: nas(KIT) });
  const trap = { get type() { throw new Error("odd child"); } };
  const element = React.createElement(Card, { "data-check": "kept" }, trap);
  assert.equal(element.type, Card);
  assert.equal(element.props.children, trap);
  assert.deepEqual({ on: state.rows.on, error: state.rows.error, s3: state.s3.on }, { on: false, error: "override switched off: odd child", s3: true });
  assert.deepEqual(await draw(fileServices()), ["File Services", "SMB | Enabled", "NFS | Disabled", "tip"]);
  assert.equal(state.rows.hits, 0);
});

test("the menu gets the S3 entry after the iSCSI entry, with an icon that has the classes and the size Drive gives its own", async () => {
  const { state, errors } = load({});
  const renderer = await open("/dashboard", WITH_ISCSI);
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Home", "Iscsi", "S3", "BackupTasks", "UserMgmt", "Settings"]);
  const [icon] = renderer.root.findAll((node) => node.type === "svg" && node.props["data-icon"] === "UnasKitBucketIcon");
  assert.deepEqual({ className: icon.props.className, width: icon.props.width, viewBox: icon.props.viewBox }, { className: "icon icon-twoTone", width: 24, viewBox: "0 0 24 24" });
  assert.deepEqual(icon.findAllByType("path").map((shape) => shape.props.className), ["", "twoTone"]);
  assert.equal(page(renderer), "dashboard of Drive");
  assert.deepEqual(state.s3, { on: true, menus: 1, error: "" });
  assert.deepEqual(errors, []);
});

test("without the iSCSI entry the S3 entry follows the files", async () => {
  load({});
  assert.deepEqual(menu(await open("/home", STOCK)), ["Dashboard", "[Home]", "S3", "BackupTasks", "UserMgmt", "Settings"]);
});

test("entries of the UniFi OS portal, with icons of their own, stay in the menu next to the S3 entry", async () => {
  const { state } = load({});
  const PortalIcon = (props) => ORIGINAL.createElement("i", { "data-icon": props.iconName });
  const renderer = await open("/home", STOCK.concat([portalEntry("/network", PortalIcon), portalEntry("/admins", "em")]));
  assert.deepEqual(menu(renderer), ["Dashboard", "[Home]", "S3", "BackupTasks", "UserMgmt", "Settings", "/network", "/admins"]);
  assert.deepEqual(state.s3, { on: true, menus: 1, error: "" });
});

test("the menu Drive shows when it could not sign in, without its files, keeps its entries and its pages", async () => {
  const { state } = load({});
  const signedOut = STOCK.filter((item) => item.id === "Dashboard" || item.id === "Settings");
  const renderer = await open("/s3", signedOut);
  assert.equal(router.pathname, "/dashboard");
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Settings"]);
  assert.equal(page(renderer), "dashboard of Drive");
  assert.deepEqual(state.s3, { on: true, menus: 0, error: "" });
});

test("the S3 entry opens the S3 page in the layout of Drive, and Drive does not leave for its dashboard", async () => {
  const server = nas({});
  const { state } = load({ nas: server });
  const renderer = await open("/dashboard", STOCK);
  await press(renderer, "S3");
  assert.equal(router.pathname, "/s3");
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "[S3]", "BackupTasks", "UserMgmt", "Settings"]);
  assert.equal(page(renderer), "S3 | The S3 server is not installed on this NAS.");
  assert.equal(renderer.root.findAll((node) => node.props && node.props["data-unas-kit"] === "s3-page").length, 1);
  assert.deepEqual(server.asked, ["/proxy/drive/api/v2/iscsi/ext/s3/status"]);
  await press(renderer, "Home");
  assert.equal(page(renderer), "files of Drive");
  assert.deepEqual(menu(renderer), ["Dashboard", "[Home]", "S3", "BackupTasks", "UserMgmt", "Settings"]);
  assert.deepEqual(state.s3, { on: true, menus: 1, error: "" });
});

test("a page loaded at the address of the S3 page, or under it, shows the S3 page with the state of the server", async () => {
  load({ nas: nas(KIT) });
  const renderer = await open("/s3", STOCK);
  assert.equal(page(renderer), "S3 | The S3 server is running.");
  assert.equal(router.pathname, "/s3");
  globalThis.fetch = nas({ ...KIT, "ext/s3/status": { status: 200, body: { state: "stopped" } } }).fetch;
  const under = await open("/s3/photos/2026", STOCK);
  assert.equal(page(under), "S3 | The S3 server is stopped.");
  assert.deepEqual(menu(under), ["Dashboard", "Home", "[S3]", "BackupTasks", "UserMgmt", "Settings"]);
});

test("an address that is neither a page of Drive nor the S3 page: Drive leaves for its dashboard as before", async () => {
  load({});
  const renderer = await open("/s3-other", STOCK);
  assert.equal(router.pathname, "/dashboard");
  assert.equal(page(renderer), "dashboard of Drive");
});

test("a Drive written with the jsx functions gets the S3 entry and the S3 page too", async () => {
  load({});
  const renderer = await open("/home", STOCK, DriveWithJsx);
  assert.deepEqual(menu(renderer), ["Dashboard", "[Home]", "S3", "BackupTasks", "UserMgmt", "Settings"]);
  await press(renderer, "S3");
  assert.equal(page(renderer), "S3 | The S3 server is not installed on this NAS.");
});

test("an API that fails shows on the S3 page and in the state", async () => {
  const { state } = load({ nas: nas({ "ext/s3/status": { status: 403 } }) });
  assert.equal(page(await open("/s3", STOCK)), "S3 | The state of the S3 server is not available.");
  assert.equal(state.s3.error, "page not read: ext/s3/status answers HTTP 403");
});

test("an S3 page that fails to draw leaves the menu and the layout of Drive", async () => {
  const { state } = load({});
  emptyPageFails = true;
  const renderer = await open("/s3", STOCK);
  assert.equal(page(renderer), "");
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "[S3]", "BackupTasks", "UserMgmt", "Settings"]);
  assert.deepEqual({ on: state.s3.on, error: state.s3.error }, { on: true, error: "page not drawn: no page" });
});

test("a list that is not the menu of Drive, and a Drive without a menu, are left alone", async () => {
  const { state } = load({});
  const items = [{ id: "a", label: "A" }];
  assert.equal(React.createElement("ul", { items }).props.items, items);
  assert.equal(React.createElement(Layout, { items }).props.items, items);
  assert.equal(React.createElement(Layout, { items: [] }).props.items.length, 0);
  const renderer = await open("/dashboard", []);
  assert.deepEqual(menu(renderer), []);
  assert.equal(page(renderer), "dashboard of Drive");
  assert.equal(state.s3.menus, 0);
});

test("a Drive whose router or empty page is not found has no S3 part, and keeps the rows", async () => {
  const lost = load({ modules: without(47767), nas: nas(KIT) });
  assert.deepEqual(lost.state.s3, { on: false, menus: 0, error: "not set up: expected one export for the location of the router of Drive, found 0" });
  assert.deepEqual(menu(await open("/dashboard", STOCK)), ["[Dashboard]", "Home", "BackupTasks", "UserMgmt", "Settings"]);
  assert.deepEqual((await draw(fileServices())).slice(3, 5), ["kit:S3 | Running", "kit:iSCSI | 1 Host Connected"]);
  assert.equal(lost.state.rows.on, true);
  React.createElement = ORIGINAL.createElement;
  jsxRuntime.jsx = ORIGINAL.jsx;
  jsxRuntime.jsxs = ORIGINAL.jsxs;
  assert.equal(load({ modules: without(27080) }).state.s3.error, "not set up: expected one export for the empty page of Drive, found 0");
});

test("an entry before the S3 entry whose icon is not a plain component: the menu and the pages stay those of Drive", async () => {
  const { state } = load({});
  const Wrapped = React.memo(() => null);
  const odd = STOCK.map((item) => (item.id === "Home" ? entry("Home", "/home", undefined, Wrapped) : item));
  const renderer = await open("/s3", odd);
  assert.deepEqual(state.s3, { on: false, menus: 0, error: "override switched off: the icon of the entry before the S3 entry is not a component the S3 icon can take its look from" });
  assert.equal(router.pathname, "/dashboard");
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Home", "BackupTasks", "UserMgmt", "Settings"]);
  assert.equal(state.rows.on, true);
});

test("an icon of Drive that returns no drawing: the S3 entry and its page stay, without the icon", async () => {
  const { state } = load({});
  const odd = STOCK.map((item) => (item.id === "Home" ? entry("Home", "/home", undefined, () => null) : item));
  const renderer = await open("/s3", odd);
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "[S3]", "BackupTasks", "UserMgmt", "Settings"]);
  assert.equal(renderer.root.findAll((node) => node.type === "svg" && node.props["data-icon"] === "UnasKitBucketIcon").length, 0);
  assert.equal(page(renderer), "S3 | The S3 server is not installed on this NAS.");
  assert.deepEqual({ on: state.s3.on, error: state.s3.error }, { on: true, error: "icon not drawn: an icon of Drive did not return its drawing" });
});

test("the S3 icon follows the icon of the entry it comes after, when Drive changes its menu", async () => {
  load({});
  let renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(ORIGINAL.createElement(Router, { at: "/home" }, ORIGINAL.createElement(Drive, { items: STOCK })));
  });
  await TestRenderer.act(async () => {
    renderer.update(ORIGINAL.createElement(Router, { at: "/home" }, ORIGINAL.createElement(Drive, { items: WITH_ISCSI })));
  });
  await settle();
  assert.deepEqual(menu(renderer), ["Dashboard", "[Home]", "Iscsi", "S3", "BackupTasks", "UserMgmt", "Settings"]);
  const icons = renderer.root.findAll((node) => node.type === "svg" && node.props["data-icon"] === "UnasKitBucketIcon");
  assert.deepEqual(icons.map((icon) => icon.props.className), ["icon icon-twoTone"]);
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
  assert.equal(load({ modules: without(14304) }).state.error, "override not installed: expected one module for React 18, found 0");
  const twice = { ...MODULES, 73336: MODULES[73335] };
  assert.equal(load({ modules: twice }).state.error, "override not installed: expected one module for the jsx functions of React, found 2");
  assert.equal(React.createElement, ORIGINAL.createElement);
  assert.equal(jsxRuntime.jsx, ORIGINAL.jsx);
});
