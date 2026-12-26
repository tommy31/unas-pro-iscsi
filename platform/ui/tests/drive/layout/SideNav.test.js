// Tests of drive/layout/SideNav.js: the entries the kit adds to the menu of Drive for its pages.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { React, TestRenderer, ORIGINAL, FILES, STOCK, WITH_ISCSI, Layout, SideNav, Router, Drive, DriveWithJsx, router, without, entry, portalEntry, load, settle, open, menu, page } = require("../../stand-ins.js");

const FILE = FILES.menu;

// Returns the icons of the S3 entry that are drawn.
function bucketIcons(renderer) {
  return renderer.root.findAll((node) => node.type === "svg" && node.props["data-icon"] === "UnasKitBucketIcon");
}

test("the menu gets the S3 and Secrets entries after the iSCSI entry, with an icon that has the classes and the size Drive gives its own", async () => {
  const { state, errors } = load();
  const renderer = await open("/dashboard", WITH_ISCSI);
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Home", "Iscsi", "S3", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
  const [icon] = bucketIcons(renderer);
  assert.deepEqual({ className: icon.props.className, width: icon.props.width, viewBox: icon.props.viewBox }, { className: "icon icon-twoTone", width: 24, viewBox: "0 0 24 24" });
  assert.deepEqual(icon.findAllByType("path").map((shape) => shape.props.className), ["", "twoTone"]);
  assert.equal(icon.props["data-unas-kit"], FILES.icon);
  assert.equal(page(renderer), "dashboard of Drive");
  assert.deepEqual({ kind: state.files[FILE].kind, on: state.files[FILE].on, error: state.files[FILE].error }, { kind: "override", on: true, error: "" });
  assert.equal(state.files[FILE].hits >= 1, true);
  assert.deepEqual(errors, []);
});

test("without the iSCSI entry the S3 and Secrets entries follow the files", async () => {
  load();
  assert.deepEqual(menu(await open("/home", STOCK)), ["Dashboard", "[Home]", "S3", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
});

test("a Drive written with the jsx functions gets the S3 and Secrets entries too", async () => {
  load();
  assert.deepEqual(menu(await open("/home", STOCK, DriveWithJsx)), ["Dashboard", "[Home]", "S3", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
});

test("Drive keeps a list while its entries do not change, and so does the kit", () => {
  load();
  const first = React.createElement(SideNav, { items: STOCK }).props.items;
  assert.equal(React.createElement(SideNav, { items: STOCK }).props.items, first);
  assert.equal(first.length, STOCK.length + 3);
  assert.equal(STOCK.length, 5);
});

test("a menu that already holds the entry of a page is left alone", () => {
  const { state } = load();
  const extended = React.createElement(SideNav, { items: STOCK }).props.items;
  assert.equal(React.createElement(SideNav, { items: extended }).props.items, extended);
  assert.equal(state.files[FILE].hits, 1);
});

test("entries of the UniFi OS portal, with icons of their own, stay in the menu next to the S3 and Secrets entries", async () => {
  const { state } = load();
  const PortalIcon = (props) => ORIGINAL.createElement("i", { "data-icon": props.iconName });
  const renderer = await open("/home", STOCK.concat([portalEntry("/network", PortalIcon), portalEntry("/admins", "em")]));
  assert.deepEqual(menu(renderer), ["Dashboard", "[Home]", "S3", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings", "/network", "/admins"]);
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: true, error: "" });
});

test("the menu Drive shows when it could not sign in, without its files, keeps its entries and its pages", async () => {
  const { state } = load();
  const signedOut = STOCK.filter((item) => item.id === "Dashboard" || item.id === "Settings");
  const renderer = await open("/s3", signedOut);
  assert.equal(router.pathname, "/dashboard");
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Settings"]);
  assert.equal(page(renderer), "dashboard of Drive");
  assert.deepEqual({ on: state.files[FILE].on, seen: state.files[FILE].seen, layout: state.files[FILES.layout].seen }, { on: true, seen: 0, layout: 0 });
});

test("a list that is not the menu of Drive, and a Drive without a menu, are left alone", async () => {
  const { state } = load();
  const items = [{ id: "a", label: "A" }];
  assert.equal(React.createElement("ul", { items }).props.items, items);
  assert.equal(React.createElement(Layout, { items }).props.items, items);
  assert.equal(React.createElement(Layout, { items: [] }).props.items.length, 0);
  const renderer = await open("/dashboard", []);
  assert.deepEqual(menu(renderer), []);
  assert.equal(page(renderer), "dashboard of Drive");
  assert.equal(state.files[FILE].seen, 0);
});

test("an entry before the S3 entry whose icon is not a plain component: the menu and the pages stay those of Drive", async () => {
  const { state } = load();
  const Wrapped = React.memo(() => null);
  const odd = STOCK.map((item) => (item.id === "Home" ? entry("Home", "/home", undefined, Wrapped) : item));
  const renderer = await open("/s3", odd);
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: false, error: "override switched off: the icon of the entry before an entry of the kit is not a component its icon can take its look from" });
  assert.equal(router.pathname, "/dashboard");
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Home", "BackupTasks", "UserMgmt", "Settings"]);
  assert.equal(state.files[FILES.rows].on, true);
});

test("an icon of Drive that returns no drawing: the S3 and Secrets entries and their pages stay, without the icon", async () => {
  const { state } = load();
  const odd = STOCK.map((item) => (item.id === "Home" ? entry("Home", "/home", undefined, () => null) : item));
  const renderer = await open("/s3", odd);
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "[S3]", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
  assert.equal(bucketIcons(renderer).length, 0);
  assert.match(page(renderer), /Create Bucket .* S3 Server .* Not Installed .* Clear Filters /);
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: true, error: "icon not drawn: an icon of Drive did not return its drawing" });
});

test("the S3 icon follows the icon of the entry it comes after, when Drive changes its menu", async () => {
  load();
  let renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(ORIGINAL.createElement(Router, { at: "/home" }, ORIGINAL.createElement(Drive, { items: STOCK })));
  });
  await TestRenderer.act(async () => {
    renderer.update(ORIGINAL.createElement(Router, { at: "/home" }, ORIGINAL.createElement(Drive, { items: WITH_ISCSI })));
  });
  await settle();
  assert.deepEqual(menu(renderer), ["Dashboard", "[Home]", "Iscsi", "S3", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
  assert.deepEqual(bucketIcons(renderer).map((icon) => icon.props.className), ["icon icon-twoTone"]);
});

test("without the file that shows the pages, the menu gets no entry: an entry alone would send to the dashboard", async () => {
  const { state } = load({ modules: without(47767) });
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: false, error: "not set up: drive/layout/RootLayout is not set up" });
  assert.deepEqual(menu(await open("/dashboard", STOCK)), ["[Dashboard]", "Home", "BackupTasks", "UserMgmt", "Settings"]);
});

test("the Secrets entry follows the S3 entry after the iSCSI entry, and after Home where Drive has no iSCSI entry", async () => {
  load();
  assert.deepEqual(menu(await open("/dashboard", WITH_ISCSI)), ["[Dashboard]", "Home", "Iscsi", "S3", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
  assert.deepEqual(menu(await open("/dashboard", STOCK)), ["[Dashboard]", "Home", "S3", "Secrets", "BackupTasks", "LUN Backup", "UserMgmt", "Settings"]);
});
