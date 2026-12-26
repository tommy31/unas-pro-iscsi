// Tests of pages/s3/S3Page.js, pages/s3/DriveParts.js and pages/s3/BucketIcon.js: the S3 page of
// the kit, what it shows for each state of the S3 server, and the components of Drive it needs.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { FILES, KIT, STOCK, router, without, nas, load, open, menu, page, marks } = require("../../stand-ins.js");
const { ok, running, openS3, pageText, tags, one, press } = require("./s3-stand-ins.js");

const FILE = FILES.page;
const PARTS = "pages/s3/DriveParts";

const INSTALL = "ssh root@nas.example 'bash /persistent/unas-kit/s3-install.sh'";
// What the page draws under its search field for each state of a server that does not run.
const NOT_RUNNING = {
  stopped: "Create Bucket S3 Server Stopped Connection Details Refresh Clear Filters Added by unas-pro-kit, not by Ubiquiti. S3 Server Stopped The S3 server is installed but does not answer. On the NAS, over SSH: "
    + "systemctl status unas-s3 journalctl -u unas-s3 -n 50",
  not_installed: "Create Bucket S3 Server Not Installed Connection Details Refresh Clear Filters Added by unas-pro-kit, not by Ubiquiti. S3 Server Not Installed "
    + "The settings name a shared drive, but the S3 server is not installed. From the workstation: " + INSTALL,
  not_configured: "Create Bucket S3 Server Not Set Up Connection Details Refresh Clear Filters Added by unas-pro-kit, not by Ubiquiti. S3 Server Not Set Up Create a shared drive for the buckets in Drive. "
    + "In platform/nas/settings.env of unas-pro-kit, set S3_SHARE to its name and S3_HOSTS to the addresses the clients will use. "
    + "Then, from the workstation: ./deploy.sh root@nas.example " + INSTALL,
  error: "Create Bucket S3 Server Error Connection Details Refresh Clear Filters Added by unas-pro-kit, not by Ubiquiti. S3 Server Error The S3 server does not answer as expected. On the NAS, over SSH: "
    + "bash /persistent/unas-kit/s3-install.sh journalctl -u unas-kitd -u unas-s3 -n 50",
};

test("a server that does not run: the list of the buckets with \"Create Bucket\" off, and the commands that bring it up", async () => {
  for (const [stateName, text] of Object.entries(NOT_RUNNING)) {
    const { renderer, server, state } = await openS3("/s3", { ...KIT, "ext/s3/status": ok({ state: stateName }) });
    assert.equal(pageText(renderer), text);
    assert.equal(one(renderer, "button", "Create Bucket").props.disabled, true);
    assert.equal(server.asked.some((address) => address.endsWith("ext/s3/buckets")), false);
    assert.deepEqual(state.files[FILE], { kind: "page", on: true, seen: 0, hits: 0, error: "" });
  }
});

test("a server that does not run shows the same page under the address of a bucket, with what the NAS says of it", async () => {
  const answers = { ...KIT, "ext/s3/status": ok({ state: "not_installed", detail: "unas-s3.service is not installed" }) };
  const { renderer } = await openS3("/s3/photos/2026/", answers);
  assert.equal(pageText(renderer), NOT_RUNNING.not_installed + " The NAS says: unas-s3.service is not installed");
});

test("a kit without the S3 API: the page tells how to install the server", async () => {
  const { renderer } = await openS3("/s3", {});
  assert.equal(pageText(renderer), "Create Bucket S3 Server Not Installed Connection Details Refresh Clear Filters Added by unas-pro-kit, not by Ubiquiti. S3 Server Not Installed "
    + "The kit on this NAS has no S3 server. From the workstation, in unas-pro-kit: ./deploy.sh root@nas.example " + INSTALL);
  assert.deepEqual(tags(renderer, "i").map((ball) => ball.props["data-status"]), ["neutral"]);
});

test("a command is copied with the address of the NAS in it", async () => {
  const copied = [];
  Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: (text) => Promise.resolve(copied.push(text)) } });
  const { renderer } = await openS3("/s3", { ...KIT, "ext/s3/status": ok({ state: "not_installed" }) }, "192.0.2.7");
  await press(one(renderer, "button", "Copy Command"));
  assert.deepEqual(copied, ["ssh root@192.0.2.7 'bash /persistent/unas-kit/s3-install.sh'"]);
  assert.equal(one(renderer, "button", "Command Copied").type, "button");
});

test("a server that runs: the buckets at /s3, a bucket at /s3/<bucket>/, a folder below", async () => {
  const { renderer } = await openS3("/s3", running());
  assert.match(pageText(renderer), /^Create Bucket Bucket photos backups S3 Server Running Connection Details Refresh Clear Filters Added by unas-pro-kit, not by Ubiquiti\. Bucket Objects Usage Created Folder in Drive photos /);
  assert.match(pageText((await openS3("/s3/photos/", running())).renderer), /^New Upload File Type Folder \(1\) File \(1\) Clear All Added by unas-pro-kit, not by Ubiquiti\. Buckets photos Name Last Modified Type Size 2026 /);
  assert.match(pageText((await openS3("/s3/photos/2026/", running())).renderer), /Buckets photos 2026 Name Last Modified Type Size summer /);
});

test("the page and the pieces it is made of carry the paths of their files", async () => {
  const { renderer } = await openS3("/s3/photos/", running());
  assert.deepEqual([...new Set(marks(renderer))].sort(), [
    "pages/s3/BucketBrowser", "pages/s3/BucketDetails", FILES.icon, "pages/s3/CopyButton", "pages/s3/ObjectTable", FILE, "pages/s3/UploadButton", "pages/secrets/SecretIcon", "pages/backup/BackupIcon",
  ].sort());
  assert.deepEqual([...new Set(marks((await openS3("/s3", running())).renderer))].sort(), ["pages/backup/BackupIcon", FILES.icon, "pages/s3/BucketList", FILE, "pages/secrets/SecretIcon"]);
});

test("an API that fails, or gives a state the kit does not know, shows on the page and in the state of this file", async () => {
  const { state, errors } = load({ nas: nas({ "ext/s3/status": { status: 403 } }) });
  assert.equal(page(await open("/s3", STOCK)), "S3 | The state of the S3 server is not available.");
  assert.equal(state.files[FILE].error, "page not read: ext/s3/status answers HTTP 403");
  assert.deepEqual(errors, ["unas-pro-kit: pages/s3/S3Page: page not read: ext/s3/status answers HTTP 403"]);
  globalThis.fetch = nas({ "ext/s3/status": ok({ state: "absent" }) }).fetch;
  assert.equal(page(await open("/s3", STOCK)), "S3 | The state of the S3 server is not available.");
  assert.equal(state.files[FILE].error, "page not read: unknown state of the S3 server: absent");
  globalThis.fetch = nas({ "ext/s3/status": ok({ state: "melting" }) }).fetch;
  assert.equal(page(await open("/s3", STOCK)), "S3 | The state of the S3 server is not available.");
  assert.equal(state.files[FILE].error, "page not read: unknown state of the S3 server: melting");
});

test("an address that cannot be read names no bucket", async () => {
  const { renderer } = await openS3("/s3/%E0%A4%A", running());
  assert.equal(page(renderer), "S3 | This address names no bucket.");
});

test("a Drive without one of the components the page needs has no S3 page and no S3 entry", async () => {
  const { state } = load({ modules: without(27080) });
  assert.deepEqual({ on: state.files[PARTS].on, error: state.files[PARTS].error }, { on: false, error: "not set up: expected one export for the empty page of Drive, found 0" });
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: false, error: "not set up: pages/s3/DriveParts is not set up" });
  assert.deepEqual([state.files[FILES.icon].on, state.files[FILES.menu].on, state.files[FILES.layout].on], [true, true, true]);
  const renderer = await open("/s3", STOCK);
  assert.equal(router.pathname, "/dashboard");
  assert.deepEqual(menu(renderer), ["[Dashboard]", "Home", "BackupTasks", "UserMgmt", "Settings"]);
});

test("each component of Drive is told by its name when it is not found", () => {
  for (const [id, label] of [[90101, "the text of Drive"], [90104, 'the component "TextInput_Default"'], [90102, "the button of Drive"], [5011, "the removal dialog of Drive"], [90117, 'the icon "TrashIcon" of Drive'], [90119, "the navigation of the router of Drive"]]) {
    const { state } = load({ modules: without(id) });
    assert.equal(state.files[PARTS].error, "not set up: expected one export for " + label + ", found 0");
  }
});
