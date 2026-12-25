// Tests of pages/s3/BucketBrowser.js, pages/s3/ObjectTable.js, pages/s3/FilesParts.js, pages/s3/BucketDetails.js,
// pages/s3/ItemDetails.js, pages/s3/DeleteSelected.js, pages/s3/UploadButton.js and pages/s3/CopyButton.js: an open
// bucket, laid out as the files of a shared drive of Drive, and what the page changes in it.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer, router, settle } = require("../../stand-ins.js");
const { STATUS, ROOT, ok, refused, running, openS3, drawnText, tags, one, press, type, rows, alerts, item, side, within, check } = require("./s3-stand-ins.js");

const EMPTY = { folders: [], objects: [], next: "" };
const MENU_OF_FOLDER = " Details Open Copy Key Delete";
const MENU_OF_OBJECT = " Details Download Copy Key Delete";

// Returns a date and its time as the page writes them.
function moment(date) {
  return new Date(date).toLocaleString();
}

// Returns the button of the removal dialog with this title.
function removal(renderer, title) {
  const found = tags(renderer, "button").filter((node) => node.props["data-title"] === title);
  assert.equal(found.length, 1, "one removal dialog titled " + title);
  return found[0];
}

// Makes the clipboard of the browser take the texts, or refuse them, and returns what it took.
function clipboard(refusal) {
  const taken = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText: (text) => (refusal ? Promise.reject(new Error(refusal)) : Promise.resolve(taken.push(text))) },
  });
  return taken;
}

// Returns the changes the page asked the NAS for.
function sent(server) {
  return server.sent.map((change) => change.method + " " + change.path);
}

// Answers the uploads of the page in the place of the NAS, and returns what was uploaded.
function uploads(answer) {
  const put = [];
  const nasFetch = globalThis.fetch;
  globalThis.fetch = (address, options = {}) => {
    if (options.method !== "PUT") return nasFetch(address, options);
    put.push({ address, token: options.headers["X-CSRF-Token"], file: options.body.name });
    return Promise.resolve({ status: answer.status, ok: answer.status === 200, headers: { get: () => null }, json: () => Promise.resolve(answer.body) });
  };
  return put;
}

// Chooses files in the field of "Upload", and waits for the uploads.
async function choose(renderer, files) {
  const [field] = tags(renderer, "input").filter((node) => node.props.type === "file");
  const target = { files, value: "chosen" };
  await TestRenderer.act(async () => { field.props.onChange({ target }); });
  await settle();
  await settle();
  return target;
}


test("a bucket shows its column, its path, the table of its folder and its side panel", async () => {
  const { renderer } = await openS3("/s3/photos/", running());
  assert.equal(drawnText(side(renderer, "column")), "New Upload File Type Folder (1) File (1) Clear All Added by unas-pro-kit, not by Ubiquiti.");
  assert.equal(one(renderer, "input", "Search in photos").props.type, "search");
  assert.equal(drawnText(side(renderer, "content")).split(" 2026 ")[0], "Buckets photos Name Last Modified Type Size");
  assert.deepEqual(rows(renderer), ["2026 - Folder -" + MENU_OF_FOLDER, "readme.txt " + moment("2026-12-01T08:30:00Z") + " File 1.20 kB" + MENU_OF_OBJECT]);
  assert.equal(drawnText(side(renderer, "panel")), "photos Usage 3.14 MB Content 3 Objects Folder in Drive Documents/buckets/photos Created on " + moment("2026-11-02T10:00:00Z") +
    " Delete Bucket Connection Endpoint https://nas.example:9000 Bucket photos Access Key ID KEYID0001");
  assert.equal(one(renderer, "button", "Clear All").props.disabled, true);
});

test("the endpoint is the one of the name the browser reached the NAS with, or the first one", async () => {
  const { renderer } = await openS3("/s3/photos/", running(), "elsewhere.example");
  assert.match(drawnText(side(renderer, "panel")), /Endpoint https:\/\/other\.example:9000 Bucket/);
});

test("a bucket whose date or size the NAS does not give says so in the panel", async () => {
  const { renderer } = await openS3("/s3/photos/", running({ "ext/s3/buckets": refused(500, "no"), "ext/s3/buckets/photos/usage": refused(500, "slow") }));
  assert.match(drawnText(side(renderer, "panel")), /^photos Usage Not available Content Not available Folder in Drive Documents\/buckets\/photos Created on Not available /);
  assert.equal(removal(renderer, "Delete the bucket \"photos\"?").props.disabled, true);
  const unlisted = await openS3("/s3/photos/", running({ "ext/s3/buckets": ok({ buckets: [] }) }));
  assert.match(drawnText(side(unlisted.renderer, "panel")), /Created on Not available/);
  const absent = await openS3("/s3/photos/", running({ "ext/s3/buckets": { status: 404, body: {} } }));
  assert.match(drawnText(side(absent.renderer, "panel")), /Created on Not available/);
});

test("a press on a folder enters it, and the path goes back to a folder above, to the bucket and to the buckets", async () => {
  const { renderer } = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/objects?prefix=2026%2Fsummer%2F": ok(EMPTY) }));
  await press(item(renderer, "2026/"));
  assert.equal(router.pathname, "/s3/photos/2026/");
  assert.deepEqual(rows(renderer), ["summer - Folder -" + MENU_OF_FOLDER, "a b.png " + moment("2026-06-11T08:30:00Z") + " File 5 B" + MENU_OF_OBJECT]);
  assert.equal(one(renderer, "input", "Search in 2026").props.value, "");
  await press(within(item(renderer, "2026/summer/"), "button", "Open"));
  assert.equal(router.pathname, "/s3/photos/2026/summer/");
  assert.match(drawnText(side(renderer, "content")), /^Buckets photos 2026 summer This Folder Is Empty In S3 a folder exists only while it holds an object: upload one to create it\.$/);
  await press(within(side(renderer, "content"), "a", "2026"));
  assert.equal(router.pathname, "/s3/photos/2026/");
  await press(within(side(renderer, "content"), "a", "photos"));
  assert.equal(router.pathname, "/s3/photos/");
  await press(within(side(renderer, "content"), "a", "Buckets"));
  assert.equal(router.pathname, "/s3");
});

test("an empty bucket says how to fill it, and a folder that cannot be listed says why", async () => {
  const empty = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/objects?prefix=": ok(EMPTY) }));
  assert.match(drawnText(side(empty.renderer, "content")), /This Bucket Is Empty Upload a file, or create a folder and upload a file to it\.$/);
  const failed = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/objects?prefix=": refused(500, "disk asleep") }));
  assert.deepEqual(alerts(failed.renderer), ["danger: This folder is not listed: ext/s3/buckets/photos/objects?prefix= answers HTTP 500"]);
  const absent = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/objects?prefix=": { status: 404, body: {} } }));
  assert.deepEqual(alerts(absent.renderer), ["danger: This folder is not listed: the NAS does not list photos/"]);
});

test("\"Load More\" adds the next page of the folder, and says when it cannot be read", async () => {
  const next = { bucket: "photos", prefix: "", folders: [], objects: [{ key: "z.txt", size: 1, modified: "2026-12-02T08:30:00Z" }], next: "" };
  const { renderer } = await openS3("/s3/photos/", running({
    "ext/s3/buckets/photos/objects?prefix=": ok({ ...ROOT, next: "t1" }),
    "ext/s3/buckets/photos/objects?prefix=&token=t1": ok(next),
  }));
  await press(one(renderer, "button", "Load More"));
  assert.deepEqual(rows(renderer).map((row) => row.split(" ")[0]), ["2026", "readme.txt", "z.txt"]);
  assert.equal(tags(renderer, "button").filter((node) => drawnText(node) === "Load More").length, 0);
  const failing = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/objects?prefix=": ok({ ...ROOT, next: "t1" }) }));
  await press(one(failing.renderer, "button", "Load More"));
  assert.deepEqual(alerts(failing.renderer), ["danger: The next rows are not listed: the NAS does not list photos/"]);
  assert.equal(one(failing.renderer, "button", "Load More").props.disabled, false);
  assert.equal(rows(failing.renderer).length, 2);
});

test("a page read for a folder the page left is dropped", async () => {
  const { renderer } = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/objects?prefix=": ok({ ...ROOT, next: "t1" }) }));
  const nasFetch = globalThis.fetch;
  const held = [];
  globalThis.fetch = (address, options) => (address.includes("objects?") ? new Promise((resolve) => held.push(() => resolve(nasFetch(address, options)))) : nasFetch(address, options));
  await press(one(renderer, "button", "Load More"));
  assert.equal(one(renderer, "button", "Load More").props.disabled, true);
  await press(within(side(renderer, "content"), "a", "Buckets"));
  await TestRenderer.act(async () => { held.forEach((answer) => answer()); });
  await settle();
  assert.equal(router.pathname, "/s3");
});

test("the search and the types keep the rows that pass both, and \"Clear All\" shows them all again", async () => {
  const { renderer } = await openS3("/s3/photos/", running());
  await type(one(renderer, "input", "Search in photos"), " READ ");
  assert.deepEqual(rows(renderer).map((row) => row.split(" ")[0]), ["readme.txt"]);
  assert.match(drawnText(side(renderer, "column")), /Folder \(0\) File \(1\)/);
  await TestRenderer.act(async () => { one(renderer, "input", "Folder (0)").props.onChange(); });
  assert.match(drawnText(side(renderer, "content")), /No Rows Found No row of this folder passes the search and the filter\.\s+Clear all \.$/);
  await press(within(side(renderer, "content"), "a", "Clear all"));
  assert.equal(rows(renderer).length, 2);
  await TestRenderer.act(async () => { one(renderer, "input", "Folder (1)").props.onChange(); });
  assert.deepEqual(rows(renderer).map((row) => row.split(" ")[0]), ["2026"]);
  await TestRenderer.act(async () => { one(renderer, "input", "File (1)").props.onChange(); });
  assert.equal(rows(renderer).length, 2);
  await TestRenderer.act(async () => { one(renderer, "input", "File (1)").props.onChange(); });
  assert.deepEqual(rows(renderer).map((row) => row.split(" ")[0]), ["2026"]);
  assert.equal(one(renderer, "button", "Clear All").props.disabled, false);
  await press(one(renderer, "button", "Clear All"));
  assert.equal(rows(renderer).length, 2);
});

test("a checked object shows in the side panel, with its key, its figures and its actions", async () => {
  const taken = clipboard();
  const { renderer } = await openS3("/s3/photos/2026/", running());
  await press(item(renderer, "2026/a b.png"));
  assert.equal(item(renderer, "2026/a b.png").props.className, "selected");
  assert.equal(one(renderer, "input", "Select all").props["aria-checked"], "mixed");
  assert.equal(drawnText(side(renderer, "panel")), "a b.png Key 2026/a b.png Type File Size 5 B Last Modified " + moment("2026-06-11T08:30:00Z") + " Download Copy Key Delete");
  await press(within(side(renderer, "panel"), "a", "Copy Key"));
  await press(within(side(renderer, "panel"), "button", ""));
  assert.deepEqual(taken, ["2026/a b.png", "2026/a b.png"]);
  const clicked = [];
  globalThis.document = { createElement: () => ({ click() { clicked.push(this.href + " as " + this.download); } }) };
  await press(within(side(renderer, "panel"), "a", "Download"));
  await press(within(item(renderer, "2026/a b.png"), "button", "Download"));
  delete globalThis.document;
  const address = "/proxy/drive/api/v2/iscsi/ext/s3/buckets/photos/object?key=2026%2Fa%20b.png as a b.png";
  assert.deepEqual(clicked, [address, address]);
  await check(renderer, "a b.png");
  assert.match(drawnText(side(renderer, "panel")), /^photos Usage/);
});

test("a checked folder shows what it holds once measured, and \"Open\" enters it", async () => {
  const { renderer } = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/usage?prefix=2026%2F": ok({ objects: 1, bytes: 5, complete: true }) }));
  await check(renderer, "2026");
  assert.equal(drawnText(side(renderer, "panel")), "2026 Key 2026/ Type Folder Content 1 Object Size 5 B Open Delete");
  await press(within(side(renderer, "panel"), "a", "Open"));
  assert.equal(router.pathname, "/s3/photos/2026/");
  const unmeasured = await openS3("/s3/photos/", running());
  await check(unmeasured.renderer, "2026");
  assert.match(drawnText(side(unmeasured.renderer, "panel")), /Content Not measured Size Not measured/);
});

test("the checkbox of the head checks every row, and several rows show their number in the side panel", async () => {
  const { renderer } = await openS3("/s3/photos/", running());
  await check(renderer, "all");
  assert.deepEqual([one(renderer, "input", "Select all").props["aria-checked"], item(renderer, "2026/").props.className, item(renderer, "readme.txt").props.className], [true, "selected opens", "selected"]);
  assert.equal(drawnText(side(renderer, "panel")), "2 Rows Checked Folders 1 Objects 1 Delete Selected");
  await check(renderer, "readme.txt");
  assert.match(drawnText(side(renderer, "panel")), /^2026 Key 2026\//);
  await check(renderer, "all");
  await check(renderer, "all");
  assert.match(drawnText(side(renderer, "panel")), /^photos Usage/);
});

test("the button of the menu of a row checks that row alone, and \"Details\" shows the side panel on a narrow window", async () => {
  const { renderer } = await openS3("/s3/photos/", running());
  await check(renderer, "2026");
  await press(one(renderer, "button", "Menu of readme.txt"));
  assert.match(drawnText(side(renderer, "panel")), /^readme\.txt Key readme\.txt/);
  assert.equal(side(renderer, "panel").props["data-shown"], false);
  await press(within(item(renderer, "2026/"), "button", "Details"));
  assert.match(drawnText(side(renderer, "panel")), /^2026 Key 2026\//);
  assert.equal(side(renderer, "panel").props["data-shown"], true);
  await TestRenderer.act(async () => { side(renderer, "panel").props.onClose(); });
  assert.equal(side(renderer, "panel").props["data-shown"], false);
});

test("the menu of a row copies its key, and a browser that refuses the clipboard is told in the state of the file", async () => {
  const taken = clipboard();
  const { renderer } = await openS3("/s3/photos/", running());
  await press(within(item(renderer, "2026/"), "button", "Copy Key"));
  assert.deepEqual(taken, ["2026/"]);
  clipboard("denied");
  const refusing = await openS3("/s3/photos/", running());
  await press(within(item(refusing.renderer, "readme.txt"), "button", "Copy Key"));
  assert.equal(refusing.state.files["pages/s3/ObjectTable"].error, "text not copied: denied");
  await press(item(refusing.renderer, "readme.txt"));
  await press(within(side(refusing.renderer, "panel"), "a", "Copy Key"));
  assert.equal(refusing.state.files["pages/s3/ItemDetails"].error, "text not copied: denied");
  await press(within(side(refusing.renderer, "panel"), "button", ""));
  assert.equal(refusing.state.files["pages/s3/CopyButton"].error, "text not copied: denied");
});

test("the copy buttons of the panel of the bucket give the clipboard what a client needs", async () => {
  const taken = clipboard();
  const { renderer } = await openS3("/s3/photos/", running());
  await press(one(renderer, "button", "Copy Endpoint"));
  await press(one(renderer, "button", "Copy Access Key ID"));
  await press(one(renderer, "button", "Copy Bucket"));
  assert.deepEqual(taken, ["https://nas.example:9000", "KEYID0001", "photos"]);
  assert.equal(tags(renderer, "button").filter((node) => /Copied$/.test(node.props["aria-label"] || "")).length, 3);
});

test("\"Delete\" of the menu of a row asks in a dialog whose button waits 5 seconds, then deletes and reads the folder again", async () => {
  const { renderer, server } = await openS3("/s3/photos/", running({ "DELETE ext/s3/buckets/photos/object?key=readme.txt": ok({}) }));
  await press(within(item(renderer, "readme.txt"), "button", "Delete"));
  const dialog = tags(renderer, "dialog")[0];
  assert.match(drawnText(dialog), /^Delete "readme\.txt"\? It deletes this object from the bucket "photos", and the file from the shared drive: it is the same file\. This page cannot bring it back\. Cancel Delete \(5\)$/);
  assert.equal(within(dialog, "button", "Delete (5)").props.disabled, true);
  for (let second = 0; second < 5; second += 1) await TestRenderer.act(async () => { await new Promise((resolve) => setTimeout(resolve, 1020)); });
  await press(within(tags(renderer, "dialog")[0], "button", "Delete"));
  assert.deepEqual(sent(server), ["DELETE ext/s3/buckets/photos/object?key=readme.txt"]);
  assert.deepEqual([tags(renderer, "dialog").length, alerts(renderer)], [0, ["success: 1 object deleted."]]);
  assert.equal(server.asked.filter((address) => address.endsWith("objects?prefix=")).length, 2, "the folder is read again");
  await press(within(item(renderer, "2026/"), "button", "Delete"));
  assert.match(drawnText(tags(renderer, "dialog")[0]), /^Delete "2026"\? It deletes 0 objects and 1 folder of the bucket "photos", with everything below the folders\./);
  await press(within(tags(renderer, "dialog")[0], "button", "Cancel"));
  assert.equal(tags(renderer, "dialog").length, 0);
});

test("\"Delete\" of the side panel deletes the checked object after the removal dialog of Drive, and a refusal says why", async () => {
  const { renderer, server } = await openS3("/s3/photos/", running({ "DELETE ext/s3/buckets/photos/object?key=readme.txt": ok({}) }));
  await check(renderer, "readme.txt");
  const dialog = removal(renderer, "Delete \"readme.txt\"?");
  assert.deepEqual([dialog.props["data-seconds"], drawnText(dialog)], [5, "Delete"]);
  await press(dialog);
  assert.deepEqual(sent(server), ["DELETE ext/s3/buckets/photos/object?key=readme.txt"]);
  assert.deepEqual(alerts(renderer), ["success: 1 object deleted."]);
  assert.match(drawnText(side(renderer, "panel")), /^photos Usage/, "nothing is checked once the folder is read again");
  const refusing = await openS3("/s3/photos/", running({ "DELETE ext/s3/buckets/photos/object?key=readme.txt": refused(423, "locked") }));
  await check(refusing.renderer, "readme.txt");
  await press(removal(refusing.renderer, "Delete \"readme.txt\"?"));
  assert.deepEqual(alerts(refusing.renderer), ["danger: Not everything is deleted: locked"]);
  await press(item(refusing.renderer, "2026/"));
  assert.deepEqual(alerts(refusing.renderer), [], "the outcome leaves with the folder");
});

test("\"Delete Selected\" deletes the rows checked, the folders once counted, and a folder beyond 1,000 objects stops everything", async () => {
  const { renderer, server } = await openS3("/s3/photos/", running({
    "ext/s3/buckets/photos/usage?prefix=2026%2F": ok({ objects: 2, bytes: 10, complete: true }),
    "DELETE ext/s3/buckets/photos/objects?prefix=2026%2F&expect=2": ok({ deleted: 2 }),
    "DELETE ext/s3/buckets/photos/object?key=readme.txt": ok({}),
  }));
  await check(renderer, "all");
  const dialog = removal(renderer, "Delete the 2 rows checked?");
  assert.match(dialog.props["data-body"], /^It deletes 1 object and 1 folder of the bucket "photos", with everything below the folders\. They are files of the shared drive\. This page cannot bring them back\.$/);
  await press(dialog);
  assert.deepEqual(sent(server), ["DELETE ext/s3/buckets/photos/objects?prefix=2026%2F&expect=2", "DELETE ext/s3/buckets/photos/object?key=readme.txt"]);
  assert.deepEqual(alerts(renderer), ["success: 3 objects deleted."]);
  const large = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/usage?prefix=2026%2F": ok({ objects: 5000, bytes: 10, complete: false }) }));
  await check(large.renderer, "all");
  await press(removal(large.renderer, "Delete the 2 rows checked?"));
  assert.deepEqual(sent(large.server), []);
  assert.deepEqual(alerts(large.renderer), ["danger: Not everything is deleted: \"2026/\" is not deleted. It holds more than 1,000 objects: delete them with an S3 client, or delete the folder in Drive."]);
});

test("the bucket is deleted with the number of objects shown, and the page goes back to the buckets", async () => {
  const { renderer, server } = await openS3("/s3/photos/", running({ "DELETE ext/s3/buckets/photos?expect=3": ok({ deleted: 3 }) }));
  const dialog = removal(renderer, "Delete the bucket \"photos\"?");
  assert.deepEqual([dialog.props["data-seconds"], dialog.props.disabled], [5, false]);
  assert.match(dialog.props["data-body"], /^It deletes 3 objects \(3\.14 MB\), which are files of the shared drive, and the bucket, which is a folder of "Documents\/buckets" in Drive\./);
  await press(dialog);
  assert.deepEqual(sent(server), ["DELETE ext/s3/buckets/photos?expect=3"]);
  assert.equal(router.pathname, "/s3");
});

test("a bucket the server does not delete says why, and one that holds too much cannot be deleted here", async () => {
  const { renderer } = await openS3("/s3/photos/", running({ "DELETE ext/s3/buckets/photos?expect=3": refused(409, "the bucket changed") }));
  await press(removal(renderer, "Delete the bucket \"photos\"?"));
  assert.deepEqual(alerts(renderer), ["danger: Bucket not deleted: the bucket changed"]);
  assert.equal(router.pathname, "/s3/photos/");
  const large = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/usage": ok({ objects: 5000, bytes: 10, complete: false }) }));
  assert.equal(removal(large.renderer, "Delete the bucket \"photos\"?").props.disabled, true);
  assert.deepEqual(alerts(large.renderer), ["warning: This bucket cannot be deleted here. It holds more than 1,000 objects: delete them with an S3 client, or delete the folder in Drive."]);
  assert.match(drawnText(side(large.renderer, "panel")), /Usage More than 10 B Content More than 5,000 Objects/);
});

test("files are uploaded to the folder shown, one after the other, with the token of the session", async () => {
  const { renderer, server } = await openS3("/s3/photos/2026/", running({
    "ext/s3/buckets/photos/exists?key=2026%2Fnew.txt": ok({ exists: false }),
    "ext/s3/buckets/photos/exists?key=2026%2Fother.txt": ok({ exists: false }),
  }));
  const put = uploads(ok({}));
  const target = await choose(renderer, [{ name: "new.txt", size: 3 }, { name: "other.txt", size: 4 }]);
  assert.deepEqual(put, [
    { address: "/proxy/drive/api/v2/iscsi/ext/s3/buckets/photos/object?key=2026%2Fnew.txt", token: "token-of-the-session", file: "new.txt" },
    { address: "/proxy/drive/api/v2/iscsi/ext/s3/buckets/photos/object?key=2026%2Fother.txt", token: "token-of-the-session", file: "other.txt" },
  ]);
  assert.deepEqual(alerts(renderer), ["success: 2 objects uploaded."]);
  assert.equal(target.value, "", "the field is emptied");
  assert.equal(one(renderer, "button", "Upload").props.disabled, false);
  assert.equal(server.asked.filter((address) => address.endsWith("objects?prefix=2026%2F")).length, 2, "the folder is read again");
  await choose(renderer, []);
  assert.equal(put.length, 2);
});

test("an object of the same name is replaced only after the user said so", async () => {
  const answers = running({ "ext/s3/buckets/photos/exists?key=readme.txt": ok({ exists: true }) });
  const { renderer } = await openS3("/s3/photos/", answers);
  const put = uploads(ok({}));
  await choose(renderer, [{ name: "readme.txt", size: 3 }]);
  assert.match(drawnText(tags(renderer, "dialog")[0]), /^Replace "readme\.txt"\? An object has this name in photos\/\. This page cannot bring the replaced object back\. Keep Replace$/);
  assert.deepEqual([put.length, one(renderer, "button", "Upload").props.disabled], [0, true]);
  assert.deepEqual(alerts(renderer), ["info: Uploading readme.txt (1 of 1)\u2026"]);
  await press(one(renderer, "button", "Replace"));
  await settle();
  assert.deepEqual([put.length, tags(renderer, "dialog").length], [1, 0]);
  assert.deepEqual(alerts(renderer), ["success: 1 object uploaded."]);
  const kept = await openS3("/s3/photos/", answers);
  const none = uploads(ok({}));
  await choose(kept.renderer, [{ name: "readme.txt", size: 3 }]);
  await press(one(kept.renderer, "button", "Keep"));
  await settle();
  assert.equal(none.length, 0);
  assert.deepEqual(alerts(kept.renderer), ["danger: Upload stopped at readme.txt: the object that has this name was kept"]);
});

test("the uploads stop at the first file that fails: too large, refused, or not checked", async () => {
  const answers = running({ "ext/s3/buckets/photos/exists?key=new.txt": ok({ exists: false }) });
  const large = await openS3("/s3/photos/", answers);
  const none = uploads(ok({}));
  await choose(large.renderer, [{ name: "big.bin", size: 2000 }, { name: "new.txt", size: 3 }]);
  assert.equal(none.length, 0);
  assert.deepEqual(alerts(large.renderer), ["danger: Upload stopped at big.bin: it is larger than 1.00 kB, the most this page sends. Use an S3 client."]);
  for (const [answer, reason] of [[refused(507, "disk full"), "disk full"], [{ status: 502, body: {} }, "HTTP 502"]]) {
    const refusedUpload = await openS3("/s3/photos/", answers);
    uploads(answer);
    await choose(refusedUpload.renderer, [{ name: "new.txt", size: 3 }]);
    assert.deepEqual(alerts(refusedUpload.renderer), ["danger: Upload stopped at new.txt: " + reason]);
  }
  const unchecked = await openS3("/s3/photos/", running());
  uploads(ok({}));
  await choose(unchecked.renderer, [{ name: "new.txt", size: 3 }]);
  assert.deepEqual(alerts(unchecked.renderer), ["danger: Upload stopped at new.txt: the NAS does not tell whether the object exists"]);
});

test("\"New\" asks the name of a folder, refuses a bad one, and opens the folder, which holds nothing yet", async () => {
  const { renderer, server } = await openS3("/s3/photos/", running({ "ext/s3/buckets/photos/objects?prefix=fresh%2F": ok(EMPTY) }));
  await press(one(renderer, "button", "New"));
  const field = tags(renderer, "dialog")[0].findByType("input");
  for (const bad of ["a/b", "..", "."]) {
    await type(field, bad);
    assert.equal(within(tags(renderer, "dialog")[0], "button", "Open").props.disabled, true, bad);
  }
  assert.match(drawnText(tags(renderer, "dialog")[0]), /1 to 255 characters, without \/ or \\, and not \. or \.\./);
  await press(one(renderer, "button", "Cancel"));
  assert.equal(tags(renderer, "dialog").length, 0);
  await press(one(renderer, "button", "New"));
  await type(tags(renderer, "dialog")[0].findByType("input"), "fresh");
  await press(within(tags(renderer, "dialog")[0], "button", "Open"));
  assert.equal(router.pathname, "/s3/photos/fresh/");
  assert.equal(tags(renderer, "dialog").length, 0);
  assert.deepEqual(server.sent, [], "nothing is created: the folder exists once an object is uploaded to it");
  assert.match(drawnText(side(renderer, "content")), /^Buckets photos fresh This Folder Is Empty/);
});
