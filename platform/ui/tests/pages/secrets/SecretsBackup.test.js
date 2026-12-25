// Tests of the backup of the vault on the secrets page: "Download Backup" of pages/secrets/VaultPanel.js,
// the locked vault of pages/secrets/VaultRestore.js, and what pages/secrets/BrowserState.js and
// pages/secrets/FrameSession.js do for both: the tickets asked, the address handed to the browser, the file
// sent by the frame alone, and the state read again until the NAS has opened the vault.
// Usage: see tests/stand-ins.js.
"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer } = require("../../stand-ins.js");
const { ok, refused, running, openSecrets, flush, message, one, find, text, link, press, names, frames, STATUS, TICKET, BASE } = require("./secrets-stand-ins.js");

const LOCKED = "The key of the secrets vault is missing on this NAS, so the vault cannot open. Restore the backup file of this vault to bring its key back.";
const CHECKING = "The NAS checks the backup, then opens the vault. This takes up to a minute.";

// Returns the text drawn right of the menu.
function pageText(renderer) {
  return text(renderer.root.findByType("article"));
}

// Returns the calls the page made to change the vault, as "METHOD path body".
function changes(server) {
  return server.sent.map((call) => call.method + " " + call.path + " " + JSON.stringify(call.body));
}

// Returns the message a frame gives the page, from the frame of this page, which says unas-secrets.
function fromFrame(frameWindow, data) {
  return { source: frameWindow, data: { source: "unas-secrets", ...data } };
}

// Returns the answers of a vault whose key is missing. The object can be changed while the page is open.
function locked() {
  return running({ "GET status": ok({ state: "locked", version: "" }) });
}

// Returns the button "Restore" of the locked vault. While it sends, its text is the loading indicator.
function restoreButton(renderer) {
  const found = renderer.root.findAll((node) => node.type === "button" && node.props["data-variant"] === "primary");
  if (found.length !== 1) throw new Error("expected one primary button, found " + found.length);
  return found[0];
}

// Records the addresses the page hands to the browser to open.
function recordAssign() {
  const assigned = [];
  globalThis.location.assign = (address) => assigned.push(address);
  return assigned;
}

// Opens the page on a locked vault, chooses a file in the frame, presses Restore and has the frame say "saved".
async function sendBackup(answers) {
  const opened = await openSecrets("/secrets", answers);
  await message(fromFrame(opened.frameWindow, { event: "filled", filled: true }));
  await press(restoreButton(opened.renderer));
  await message(fromFrame(opened.frameWindow, { event: "saved" }));
  return opened;
}

// Lets the time of one read of the state pass, and waits for what follows.
async function nextRead() {
  await TestRenderer.act(async () => { mock.timers.tick(3000); });
  await flush();
}

test("Download Backup asks for a backup ticket that names nothing, and hands the browser an address with the ticket alone", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  const assigned = recordAssign();
  await press(link(renderer, "Download Backup"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"backup\"}"]);
  assert.deepEqual(assigned, [BASE + "backup?ticket=" + TICKET]);
  assert.equal(server.asked.some((address) => address.includes("backup")), false, "the page itself never reads the backup");
  assert.ok(pageText(renderer).includes("keep the file off the NAS"), pageText(renderer));
});

test("a backup the service refuses says why, and the browser is handed nothing", async () => {
  const { renderer } = await openSecrets("/secrets", running({ "POST tickets": refused(404, "this service is not set up for backups") }));
  const assigned = recordAssign();
  await press(link(renderer, "Download Backup"));
  assert.deepEqual(assigned, []);
  assert.ok(pageText(renderer).includes("Not done: this service is not set up for backups"), pageText(renderer));
});

test("Download Backup is offered only while the vault runs", async () => {
  for (const state of ["sealed", "stopped", "locked"]) {
    const { renderer } = await openSecrets("/secrets", running({ "GET status": ok({ state, version: "" }) }));
    assert.equal(find(renderer, "a", "Download Backup").length, 0, state);
  }
});

test("a locked vault says so, asks no list, and shows the file field of a restore ticket that names nothing", async () => {
  const { renderer, server } = await openSecrets("/secrets", locked());
  assert.ok(pageText(renderer).includes("Vault Locked"), pageText(renderer));
  assert.ok(pageText(renderer).includes(LOCKED));
  assert.equal(one(renderer, "button", "Create Secret").props.disabled, true);
  assert.deepEqual(changes(server), ["POST tickets {\"action\":\"restore\"}"]);
  assert.equal(frames(renderer).length, 1);
  assert.equal(frames(renderer)[0]["data-mode"], "restore");
  assert.equal(frames(renderer)[0].src, BASE + "frame?ticket=" + TICKET + "&theme=light");
  assert.equal(frames(renderer)[0].sandbox, "allow-scripts allow-forms");
  assert.deepEqual(names(renderer), []);
});

test("Restore is pale until the frame says it holds a file, then sends a restore ticket to the frame alone", async () => {
  const { renderer, server, frameWindow, posted } = await openSecrets("/secrets", locked());
  assert.equal(restoreButton(renderer).props.disabled, true);
  await message({ source: { name: "another window" }, data: { source: "unas-secrets", event: "filled", filled: true } });
  assert.equal(restoreButton(renderer).props.disabled, true, "a message from another window counts for nothing");
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  assert.equal(restoreButton(renderer).props.disabled, false);
  await press(restoreButton(renderer));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"restore\"}"]);
  assert.deepEqual(posted, [{ message: { source: "unas-secrets-page", event: "save", ticket: TICKET }, target: "*" }]);
  assert.equal(restoreButton(renderer).props.disabled, true, "Restore is off while the file is sent");
  assert.equal(restoreButton(renderer).findAll((node) => node.type === "progress").length, 1);
});

test("a file the service refuses enables Restore again, and the field stays", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets", locked());
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  await press(restoreButton(renderer));
  await message(fromFrame(frameWindow, { event: "refused" }));
  assert.equal(restoreButton(renderer).props.disabled, false);
  assert.equal(frames(renderer).length, 1);
  assert.equal(pageText(renderer).includes(CHECKING), false);
});

test("a file that is sent drops the field, and the state is read every 3 seconds until the vault runs and lists its secrets", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const answers = locked();
    const { renderer, server } = await sendBackup(answers);
    assert.equal(frames(renderer).length, 0);
    assert.ok(pageText(renderer).includes(CHECKING), pageText(renderer));
    assert.ok(pageText(renderer).includes("The backup file is sent."));
    const statusReads = () => server.asked.filter((address) => address === BASE + "status").length;
    const before = statusReads();
    await nextRead();
    assert.equal(statusReads(), before + 1);
    assert.ok(pageText(renderer).includes(CHECKING), "still locked: the page waits");
    answers["GET status"] = ok(STATUS);
    await nextRead();
    assert.ok(pageText(renderer).includes("The vault is restored from the backup."), pageText(renderer));
    assert.deepEqual(names(renderer), ["db", "demo", "web"]);
    assert.equal(find(renderer, "a", "Download Backup").length, 1);
    await nextRead();
    assert.equal(statusReads(), before + 2, "the state is not read any more once the vault runs");
  } finally {
    mock.timers.reset();
  }
});

test("a vault that stays locked after 30 reads says that the file was not accepted, and shows the field of a new ticket", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer, server } = await sendBackup(locked());
    for (let read = 0; read < 30; read++) await nextRead();
    assert.ok(pageText(renderer).includes("The vault is still locked: the NAS did not accept this file."), pageText(renderer));
    assert.equal(pageText(renderer).includes(CHECKING), false);
    assert.equal(frames(renderer).length, 1);
    assert.equal(changes(server).filter((change) => change === "POST tickets {\"action\":\"restore\"}").length, 3, "the first field, the file sent, the new field");
  } finally {
    mock.timers.reset();
  }
});

test("the locked vault carries the path of its file", async () => {
  const { renderer } = await openSecrets("/secrets", locked());
  const marks = new Set(renderer.root.findAll((node) => typeof node.type === "string" && node.props["data-unas-kit"]).map((node) => node.props["data-unas-kit"]));
  assert.ok(marks.has("pages/secrets/VaultRestore"), [...marks].join(" "));
});
