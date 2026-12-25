// Tests of pages/s3/BucketList.js, pages/s3/ConnectionDetails.js and pages/s3/Usage.js: the list of the
// buckets, its search, and the side panels that create a bucket and tell how to reach the server.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { router } = require("../../stand-ins.js");
const { ok, refused, running, openS3, drawnText, pageText, tags, one, press, type } = require("./s3-stand-ins.js");

// Returns the day of a date as the page writes it.
function day(date) {
  return new Date(date).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

// Returns the drawn link with this text.
function link(renderer, name) {
  return one(renderer, "a", name);
}

// Writes a date and its time as the page does.
function moment(date) {
  return new Date(date).toLocaleString();
}

// Returns the lines of the table of the buckets.
function lines(renderer) {
  return tags(renderer, "tr").map(drawnText);
}

// Returns the side panels that are in: the stand-in draws a panel only while it is.
function panels(renderer) {
  return tags(renderer, "aside").filter((node) => node.props["data-side"] === "panel");
}

// Returns the side panel that is in.
function panel(renderer) {
  const found = panels(renderer);
  assert.equal(found.length, 1, "one side panel is in");
  return found[0];
}

// Returns the field of the side panel that is in.
function field(renderer) {
  return panel(renderer).findByType("input");
}

test("the buckets are listed with their objects, their size and their date, under the state of the server", async () => {
  const { renderer, server } = await openS3("/s3", running());
  assert.deepEqual(lines(renderer), [
    "Bucket Objects Usage Created Folder in Drive",
    "photos 3 3.14 MB " + moment("2026-11-02T10:00:00Z") + " Documents/buckets/photos",
    "backups 1 4.50 GB " + moment("2026-12-01T08:30:00Z") + " Documents/buckets/backups",
  ]);
  // The bar of a bucket is its share of what all the buckets use, in thousandths.
  assert.deepEqual(tags(renderer, "progress").map((bar) => bar.props.value + "/" + bar.props.max), ["1/1000", "999/1000"]);
  assert.deepEqual(tags(renderer, "input").filter((input) => input.props.type === "radio").map((radio) => radio.props.id), ["unas-kit-bucket-photos", "unas-kit-bucket-backups"]);
  assert.match(pageText(renderer), /^Create Bucket Bucket photos backups S3 Server Running Connection Details Refresh Clear Filters Added by unas-pro-kit, not by Ubiquiti\. /);
  assert.deepEqual(tags(renderer, "i").map((ball) => ball.props["data-status"]), ["success", "success", "success", "success", "success"]);
  // A bucket is measured once, whatever the number of cells that show its size.
  assert.equal(server.asked.filter((address) => address.endsWith("buckets/photos/usage")).length, 1);
});

test("a size that could not be measured, or not to the end, says so", async () => {
  const { renderer } = await openS3("/s3", running({
    "ext/s3/buckets/photos/usage": ok({ objects: 9000, bytes: 1200, complete: false }),
    "ext/s3/buckets/backups/usage": refused(500, "too slow"),
  }));
  assert.deepEqual(lines(renderer).slice(1), [
    "photos More than 9,000 More than 1.20 kB " + moment("2026-11-02T10:00:00Z") + " Documents/buckets/photos",
    "backups Not measured Not measured " + moment("2026-12-01T08:30:00Z") + " Documents/buckets/backups",
  ]);
  const { renderer: unknown } = await openS3("/s3", running({ "ext/s3/buckets/backups/usage": { status: 404 }, "ext/s3/buckets": ok({ buckets: [{ name: "backups" }] }) }));
  assert.deepEqual(lines(unknown).slice(1), ["backups Not measured Not measured Documents/buckets/backups"]);
});

test("the search keeps the buckets whose name holds the text, and says when none does", async () => {
  const { renderer } = await openS3("/s3", running());
  await type(one(renderer, "input", "Search the buckets"), " BACK ");
  assert.deepEqual(lines(renderer).slice(1).map((line) => line.split(" ")[0]), ["backups"]);
  await type(one(renderer, "input", "Search the buckets"), "zzz");
  assert.deepEqual(lines(renderer), []);
  assert.match(pageText(renderer), /not by Ubiquiti\. No Buckets Found No bucket has "zzz" in its name\. +Clear the filters \.$/);
});

test("a server without a bucket, and buckets that cannot be listed, say so", async () => {
  const { renderer } = await openS3("/s3", running({ "ext/s3/buckets": ok({ buckets: [] }) }));
  assert.match(pageText(renderer), /not by Ubiquiti\. No Buckets Created A bucket is a folder of "Documents\/buckets" in Drive\. +Create a bucket +to store objects\.$/);
  const { renderer: failed } = await openS3("/s3", running({ "ext/s3/buckets": refused(500, "down") }));
  assert.match(pageText(failed), /The buckets are not listed: ext\/s3\/buckets answers HTTP 500/);
  const { renderer: absent } = await openS3("/s3", running({ "ext/s3/buckets": { status: 404 } }));
  assert.match(pageText(absent), /The buckets are not listed: the NAS does not list the buckets/);
});

test("a row opens its bucket", async () => {
  const { renderer } = await openS3("/s3", running());
  await press(tags(renderer, "tr")[2]);
  assert.equal(router.pathname, "/s3/backups/");
});

test("\"Create Bucket\" opens a side panel that asks a name, refuses a bad one, creates the bucket and opens it", async () => {
  const { renderer, server } = await openS3("/s3", running({ "POST ext/s3/buckets": ok({ name: "new-bucket" }) }));
  assert.equal(panels(renderer).length, 0);
  await press(one(renderer, "button", "Create Bucket"));
  assert.equal(drawnText(panel(renderer)), "Create Bucket Name* A bucket is a new folder in \"Documents/buckets\" of Drive. Cancel Create");
  assert.equal(tags(renderer, "dialog").length, 0);
  assert.deepEqual(panel(renderer).findAllByType("button").map((button) => button.props["data-variant"] || button.props["aria-label"]), ["Close", "tertiary", "primary"]);
  assert.equal(one(renderer, "button", "Create").props.disabled, true);
  await type(field(renderer), "Bad Name");
  assert.equal(drawnText(panel(renderer)), "Create Bucket Name* 3 to 63 lower-case letters, digits or dashes; a letter or a digit first and last Cancel Create");
  assert.deepEqual([field(renderer).props["aria-invalid"], one(renderer, "button", "Create").props.disabled], [true, true]);
  await type(field(renderer), "new-bucket");
  assert.deepEqual([field(renderer).props["aria-invalid"], one(renderer, "button", "Create").props.disabled], [false, false]);
  await press(one(renderer, "button", "Create"));
  assert.deepEqual(server.sent, [{ method: "POST", path: "ext/s3/buckets", body: { name: "new-bucket" }, token: "token-of-the-session" }]);
  assert.equal(router.pathname, "/s3/new-bucket/");
});

test("a bucket the server refuses stays in the panel with the reason, and \"Cancel\" or the cross closes the panel", async () => {
  const { renderer } = await openS3("/s3", running({ "POST ext/s3/buckets": refused(409, "the bucket exists") }));
  await press(one(renderer, "button", "Create Bucket"));
  await type(field(renderer), "photos");
  await press(one(renderer, "button", "Create"));
  assert.match(drawnText(panel(renderer)), /the bucket exists Cancel Create$/);
  assert.equal(one(renderer, "button", "Create").props.disabled, false);
  assert.equal(router.pathname, "/s3");
  await press(one(renderer, "button", "Cancel"));
  assert.equal(panels(renderer).length, 0);
  // A panel opened again starts empty: neither the name nor the refusal of the last one stays.
  await press(one(renderer, "button", "Create Bucket"));
  assert.equal(field(renderer).props.value, "");
  assert.doesNotMatch(drawnText(panel(renderer)), /the bucket exists/);
  await press(one(renderer, "button", "Close"));
  assert.equal(panels(renderer).length, 0);
});

test("the link of a server without a bucket opens the panel \"Create Bucket\"", async () => {
  const { renderer } = await openS3("/s3", running({ "ext/s3/buckets": ok({ buckets: [] }) }));
  await press(link(renderer, "Create a bucket"));
  assert.match(drawnText(panel(renderer)), /^Create Bucket Name\* /);
});

test("the radio of a bucket opens it, and \"Clear Filters\" works once there is a filter", async () => {
  const { renderer } = await openS3("/s3", running());
  assert.equal(link(renderer, "Clear Filters").props["aria-disabled"], true);
  await type(one(renderer, "input", "Search the buckets"), "back");
  await press(link(renderer, "Clear Filters"));
  assert.equal(lines(renderer).length, 3);
  const [, backups] = tags(renderer, "input").filter((input) => input.props.type === "radio");
  await press(backups);
  assert.equal(router.pathname, "/s3/backups/");
});

test("\"Refresh\" reads the state of the server and its buckets again", async () => {
  const { renderer, server } = await openS3("/s3", running());
  const before = server.asked.length;
  await press(link(renderer, "Refresh"));
  assert.deepEqual(server.asked.slice(before).map((address) => address.split("/ext/")[1]).sort(), ["s3/buckets", "s3/status"]);
});

test("\"Connection Details\" opens a side panel that tells a client how to reach the server, and never a secret", async () => {
  const { renderer } = await openS3("/s3", running());
  await press(link(renderer, "Connection Details"));
  const text = drawnText(panel(renderer));
  assert.equal(tags(renderer, "dialog").length, 0);
  assert.match(text, /^Connection Details State Running Folder of the Buckets Documents\/buckets in Drive: each folder in it is a bucket Endpoint https:/);
  assert.match(text, /Access Key ID \S+ Secret Access Key Kept on the NAS in \/persistent\/unas-iscsi\/s3\/auth\.env/);
  assert.match(text, /Download Certificate AWS CLI Example export AWS_ACCESS_KEY_ID='\S+' AWS_SECRET_ACCESS_KEY='<secret access key>'/);
  assert.deepEqual(panel(renderer).findAllByType("button").map((button) => button.props["aria-label"]),
    ["Close", "Copy Endpoint", "Copy Endpoint", "Copy Access Key ID", "Copy Example"]);
  await press(one(renderer, "button", "Close"));
  assert.equal(panels(renderer).length, 0);
  const stopped = await openS3("/s3", { "ext/s3/status": ok({ state: "not_installed", detail: "no certificate", share: "Documents", folder: "buckets" }) });
  await press(link(stopped.renderer, "Connection Details"));
  assert.equal(drawnText(panel(stopped.renderer)), "Connection Details State Not Installed Folder of the Buckets Documents/buckets in Drive: each folder in it is a bucket Cause no certificate");
});

test("one side panel is in at a time: \"Create Bucket\" takes the place of \"Connection Details\"", async () => {
  const { renderer } = await openS3("/s3", running());
  await press(link(renderer, "Connection Details"));
  await press(one(renderer, "button", "Create Bucket"));
  assert.match(drawnText(panel(renderer)), /^Create Bucket Name\* /);
  await press(link(renderer, "Connection Details"));
  assert.match(drawnText(panel(renderer)), /^Connection Details State Running /);
});
