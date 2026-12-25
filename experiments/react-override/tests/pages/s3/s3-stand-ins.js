// Shared by the tests of pages/s3/: a NAS whose S3 server runs, with invented buckets, and the ways
// a test reads and presses what the S3 page draws with the stand-ins of tests/stand-ins.js.
// Usage: see tests/stand-ins.js.
"use strict";

const { TestRenderer, KIT, STOCK, nas, load, open, settle, restore } = require("../../stand-ins.js");

const STATUS = {
  state: "running", detail: "", share: "Documents", folder: "buckets", endpoints: ["https://other.example:9000", "https://nas.example:9000"],
  keyIds: ["KEYID0001"], certificateExpires: "2036-01-01T00:00:00Z", maxUploadBytes: 1000,
};
const BUCKETS = [{ name: "photos", created: "2026-11-02T10:00:00Z" }, { name: "backups", created: "2026-12-01T08:30:00Z" }];
const ROOT = { bucket: "photos", prefix: "", folders: ["2026/"], objects: [{ key: "readme.txt", size: 1200, modified: "2026-12-01T08:30:00Z" }], next: "" };
const INSIDE = { bucket: "photos", prefix: "2026/", folders: ["2026/summer/"], objects: [{ key: "2026/a b.png", size: 5, modified: "2026-06-11T08:30:00Z" }], next: "" };

// Returns one answer of the API.
function ok(body) {
  return { status: 200, body };
}

// Returns a refusal of the API, with the message it gives the person who asked.
function refused(status, message) {
  return { status, body: { err: { msg: message } } };
}

// Returns the answers of a NAS whose S3 server runs, with these ones added or replaced.
function running(changes = {}) {
  return {
    ...KIT,
    "ext/s3/status": ok(STATUS),
    "ext/s3/buckets": ok({ buckets: BUCKETS }),
    "ext/s3/buckets/photos/usage": ok({ objects: 3, bytes: 3135304, complete: true }),
    "ext/s3/buckets/backups/usage": ok({ objects: 1, bytes: 4500000000, complete: true }),
    "ext/s3/buckets/photos/objects?prefix=": ok(ROOT),
    "ext/s3/buckets/photos/objects?prefix=2026%2F": ok(INSIDE),
    ...changes,
  };
}

// Opens the S3 page at an address, on a NAS with these answers, which the browser reached under this name.
// A test that opens the page twice gets a Drive that loaded the override once each time.
async function openS3(at, answers, hostname = "nas.example") {
  restore();
  const server = nas(answers);
  const { state, errors } = load({ nas: server });
  globalThis.location = { hostname };
  const renderer = await open(at, STOCK);
  return { renderer, server, state, errors };
}

// Returns the drawn nodes with this tag.
function tags(renderer, tag) {
  return renderer.root.findAll((node) => node.type === tag);
}

// Returns the text drawn below a node of the tree of the renderer.
function drawnText(instance) {
  const parts = [];
  (function walk(node) {
    for (const child of node.children) {
      if (typeof child === "string") { if (child) parts.push(child); }
      else walk(child);
    }
  })(instance);
  return parts.join(" ");
}

// Returns the text of the page of the kit: everything drawn right of the menu.
function pageText(renderer) {
  return drawnText(renderer.root.findByType("article"));
}

// Returns the drawn node with this tag and this text, or this label.
function one(renderer, tag, name) {
  const found = tags(renderer, tag).filter((node) => drawnText(node) === name || node.props["aria-label"] === name);
  if (found.length !== 1) throw new Error("expected one <" + tag + "> named " + name + ", found " + found.length);
  return found[0];
}

// Presses a drawn node, and waits for what follows.
async function press(node) {
  await TestRenderer.act(async () => { node.props.onClick(); });
  await settle();
}

// Types a text in a drawn field, as the fields of Drive hand it over.
async function type(node, text) {
  await TestRenderer.act(async () => { node.props.onChange(text); });
  await settle();
}

// Returns the rows of the table of an open bucket, each as its text. The stand-in for the menu of a
// row shows its entries at once: they end the text of each row.
function rows(renderer) {
  return renderer.root.findAll((node) => node.type === "div" && node.props.role === "row" && node.props["data-path"] !== undefined).map(drawnText);
}

// Returns the row of the table with this path: "a/" for a folder, "a/b.txt" for an object.
function item(renderer, path) {
  const found = renderer.root.findAll((node) => node.type === "div" && node.props.role === "row" && node.props["data-path"] === path);
  if (found.length !== 1) throw new Error("expected one row at " + path + ", found " + found.length);
  return found[0];
}

// Returns one of the three parts of an open bucket: "column", "content" or "panel".
function side(renderer, name) {
  return renderer.root.find((node) => node.props["data-side"] === name && typeof node.type === "string");
}

// Returns the drawn node with this tag and this text, inside a node.
function within(node, tag, name) {
  const found = node.findAll((child) => child.type === tag && drawnText(child) === name);
  if (found.length !== 1) throw new Error("expected one <" + tag + "> named " + name + ", found " + found.length);
  return found[0];
}

// Checks or unchecks the row with this name.
async function check(renderer, name) {
  await TestRenderer.act(async () => { one(renderer, "input", "Select " + name).props.onChange(); });
  await settle();
}

// Returns the notices the page shows, each as its kind and its text.
function alerts(renderer) {
  return tags(renderer, "p").filter((node) => node.props.role === "alert").map((node) => node.props["data-type"] + ": " + drawnText(node));
}

module.exports = { STATUS, BUCKETS, ROOT, INSIDE, ok, refused, running, openS3, drawnText, pageText, tags, one, press, type, rows, alerts, item, side, within, check };
