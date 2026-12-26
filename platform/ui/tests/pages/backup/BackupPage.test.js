// Tests of pages/backup/: the page of the backup tasks of the LUNs, its table and its filters, the side
// panel of a task with its copies, the editor that creates or edits a task, and the restore of a copy.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer, KIT, STOCK, nas, load, open, menu, marks, restore } = require("../../stand-ins.js");
const { ok, refused, drawnText, pageText, tags, one, press, type, alerts, within } = require("../s3/s3-stand-ins.js");

const TASKS = "ext/backup-tasks";
const COPIES = "ext/backup-copies?share=Sauvegarde&folder=lun-backups";
const moment = (date) => new Date(date).toLocaleString();
const NIGHTLY = {
  id: "aaaaaaaaaaaaaaaa", name: "Nightly db", lunId: "lun-1", lunName: "db", share: "Sauvegarde", folder: "lun-backups",
  enabled: true, frequency: "daily", weekday: 0, hour: 2, minute: 30, keep: 7, since: "2026-12-20T10:00:00Z", next: "2026-12-27T02:30:00Z",
  last: { at: "2026-12-26T02:30:05Z", state: "successful", error: "", copy: "20261226T013000Z.img", slot: "2026-12-26T02:30:00Z" },
};
const MANUAL = {
  id: "bbbbbbbbbbbbbbbb", name: "Web by hand", lunId: "lun-2", lunName: "web", share: "Sauvegarde", folder: "lun-backups",
  enabled: false, frequency: "daily", weekday: 0, hour: 2, minute: 0, keep: 2, since: "2026-12-21T10:00:00Z",
};
const FOUND = { copies: [
  { lun: "db", copy: "20261225T013000Z.img", takenAt: "2026-12-25T01:30:00Z", sizeBytes: 1073741824, usedBytes: 52428800 },
  { lun: "db", copy: "20261226T013000Z.img", takenAt: "2026-12-26T01:30:00Z", sizeBytes: 1073741824, usedBytes: 53477376 },
  { lun: "web", copy: "20261224T013000Z.img", takenAt: "2026-12-24T01:30:00Z", sizeBytes: 1073741824, usedBytes: 1024 },
] };

// Returns the answers of a NAS with two backup tasks, with these ones added or replaced.
function answers(changes = {}) {
  return {
    ...KIT,
    luns: ok({ luns: [{ id: "lun-1", name: "db" }, { id: "lun-2", name: "web" }] }),
    "ext/backup-destinations": ok({ shares: ["Sauvegarde", "Photos"] }),
    [TASKS]: ok({ tasks: [NIGHTLY, MANUAL] }),
    [COPIES]: ok(FOUND),
    ...changes,
  };
}

// Opens the backup page on a NAS with these answers.
async function openBackup(given = answers()) {
  restore();
  const server = nas(given);
  const { state, errors } = load({ nas: server });
  const renderer = await open("/lun-backups", STOCK);
  return { renderer, server, state, errors };
}

// Returns the lines of the table of the tasks.
function lines(renderer) {
  return tags(renderer, "tr").map(drawnText);
}

// Returns the side panel that is in.
function panel(renderer) {
  const found = tags(renderer, "aside").filter((node) => node.props["data-side"] === "panel");
  assert.equal(found.length, 1, "one side panel is in");
  return found[0];
}

// Returns the field of the side panel with this label.
function field(renderer, label) {
  const found = panel(renderer).findAll((node) => node.type === "label" && drawnText(node).startsWith(label) && node.findAllByType("input").some((input) => input.props.type !== "radio"));
  assert.equal(found.length, 1, "one field named " + label);
  return found[0].findByType("input");
}

// Returns the radio of the page with this identifier.
function radio(renderer, id) {
  return renderer.root.find((node) => node.type === "input" && node.props.id === "unas-kit-backup-" + id);
}

// Returns the changes the page asked for, as "METHOD path".
function changes(server) {
  return server.sent.map((call) => call.method + " " + call.path);
}

test("the menu holds LUN Backup after the Backup of Drive, and its address lists the tasks as the Backup page of Drive does", async () => {
  const { renderer, state, errors } = await openBackup();
  assert.deepEqual(menu(renderer), ["Dashboard", "Home", "S3", "Secrets", "BackupTasks", "[LUN Backup]", "UserMgmt", "Settings"]);
  assert.deepEqual(lines(renderer), [
    "Name LUN Destination Status Next Backup",
    "Nightly db db Sauvegarde/lun-backups Successful (" + moment("2026-12-26T02:30:05Z") + ") " + moment("2026-12-27T02:30:00Z"),
    "Web by hand web Sauvegarde/lun-backups Never Run -",
  ]);
  assert.match(pageText(renderer), /^Create Backup Task Status All Successful Failed Running Never Run Clear Filters Added by unas-pro-kit, not by Ubiquiti\./);
  assert.deepEqual([...new Set(marks(renderer))].filter((mark) => mark.startsWith("pages/backup/")).sort(), ["pages/backup/BackupBrowser", "pages/backup/BackupIcon", "pages/backup/BackupPage"]);
  assert.equal(state.files["pages/backup/BackupPage"].on, true);
  assert.deepEqual(errors, []);
});

test("a NAS without a task says what a task is, and one that does not list them says why", async () => {
  const empty = await openBackup(answers({ [TASKS]: ok({ tasks: [] }) }));
  assert.match(pageText(empty.renderer), /No Backup Tasks Created A backup task copies a LUN to a folder of a shared drive/);
  const failing = await openBackup(answers({ [TASKS]: { status: 500, body: {} } }));
  assert.deepEqual(alerts(failing.renderer), ["danger: The backup tasks are not listed: ext/backup-tasks answers HTTP 500"]);
  const absent = await openBackup(answers({ [TASKS]: undefined }));
  assert.deepEqual(alerts(absent.renderer), ["danger: The backup tasks are not listed: the kit on this NAS has no backup task"]);
  const blind = await openBackup(answers({ "ext/backup-destinations": { status: 500, body: {} } }));
  assert.deepEqual(alerts(blind.renderer), ["warning: A task cannot be created: ext/backup-destinations answers HTTP 500"]);
  assert.equal(one(blind.renderer, "button", "Create Backup Task").props.disabled, true);
});

test("the search and the group Status keep the tasks that match, and Clear Filters shows them all again", async () => {
  const { renderer } = await openBackup();
  await type(one(renderer, "input", "Search the backup tasks"), "WEB");
  assert.deepEqual(lines(renderer).slice(1).map((line) => line.split(" ")[0]), ["Web"]);
  await press(radio(renderer, "status-successful"));
  assert.match(pageText(renderer), /No Backup Tasks Found No task matches the filters\./);
  await press(one(renderer, "a", "Clear Filters"));
  assert.equal(lines(renderer).length, 3);
  await press(radio(renderer, "status-never"));
  assert.deepEqual(lines(renderer).slice(1).map((line) => line.split(" ")[0]), ["Web"]);
});

test("a row opens the panel of its task: its lines, the copies of its LUN, and the run it asks for", async () => {
  const { renderer, server } = await openBackup(answers({ ["POST " + TASKS + "/" + NIGHTLY.id + "/run"]: ok(NIGHTLY) }));
  await press(tags(renderer, "tr")[1]);
  const text = drawnText(panel(renderer));
  assert.match(text, /^Nightly db LUN db Destination Sauvegarde\/lun-backups\/db Schedule Every day at 02:30 Copies Kept 7 Status Successful /);
  assert.match(text, /Run Now Edit Copies .* 50\.0 MB Restore .* 51\.0 MB Restore Delete Task$/);
  assert.equal(text.split("Restore").length - 1, 2, "the copy of another LUN in the folder is not shown");
  await press(within(panel(renderer), "a", "Run Now"));
  assert.deepEqual(changes(server), ["POST " + TASKS + "/" + NIGHTLY.id + "/run"]);
  assert.equal(server.sent[0].token, "token-of-the-session");
});

test("a run the NAS refuses shows its message, and a task that copies tells how far it is and can be cancelled", async () => {
  const refusing = await openBackup(answers({ ["POST " + TASKS + "/" + MANUAL.id + "/run"]: refused(409, "not enough free space in the shared drive") }));
  await press(tags(refusing.renderer, "tr")[2]);
  await press(within(panel(refusing.renderer), "a", "Run Now"));
  assert.deepEqual(alerts(refusing.renderer), ["danger: not enough free space in the shared drive"]);

  const copying = { ...MANUAL, running: { startedAt: "2026-12-26T10:00:00Z", copiedBytes: 1048576, totalBytes: 52428800 } };
  const { renderer, server } = await openBackup(answers({ [TASKS]: ok({ tasks: [NIGHTLY, copying] }), ["POST " + TASKS + "/" + MANUAL.id + "/cancel"]: ok(copying) }));
  assert.match(lines(renderer)[2], /Running \(1\.0 MB of 50\.0 MB\)/);
  await press(tags(renderer, "tr")[1]);
  assert.equal(within(panel(renderer), "a", "Run Now").props["aria-disabled"], true, "the NAS takes one copy at a time");
  await press(tags(renderer, "tr")[2]);
  await press(within(panel(renderer), "a", "Cancel Backup"));
  assert.deepEqual(changes(server), ["POST " + TASKS + "/" + MANUAL.id + "/cancel"]);
  await TestRenderer.act(async () => { renderer.unmount(); });
});

test("Create Backup Task opens the editor, which creates the task once every field is valid", async () => {
  const created = { ...MANUAL, id: "cccccccccccccccc", name: "Hourly web" };
  const { renderer, server } = await openBackup(answers({ ["POST " + TASKS]: ok(created) }));
  await press(one(renderer, "button", "Create Backup Task"));
  assert.match(drawnText(panel(renderer)), /^Create Backup Task Name\* LUN\* db web Shared Drive\* Sauvegarde Photos Folder\* .* Schedule Frequency Off Every Hour Every Day Every Week Copies to Keep/);
  const create = () => within(panel(renderer), "button", "Create");
  assert.equal(create().props.disabled, true);
  await type(field(renderer, "Name*"), "Hourly web");
  await press(radio(renderer, "lun-lun-2"));
  assert.equal(create().props.disabled, false);
  await type(field(renderer, "Folder*"), "../etc");
  assert.equal(create().props.disabled, true);
  await type(field(renderer, "Folder*"), "luns/hourly");
  await press(radio(renderer, "frequency-hourly"));
  await type(field(renderer, "Minute of the Hour"), "75");
  assert.equal(create().props.disabled, true);
  await type(field(renderer, "Minute of the Hour"), "15");
  await type(field(renderer, "Copies to Keep"), "24");
  await press(create());
  assert.deepEqual(server.sent, [{
    method: "POST", path: TASKS, token: "token-of-the-session",
    body: { name: "Hourly web", lunId: "lun-2", share: "Sauvegarde", folder: "luns/hourly", keep: 24, enabled: true, frequency: "hourly", weekday: 0, hour: 0, minute: 15 },
  }]);
});

test("Edit opens the editor on the task, saves it whole, and shows a refusal of the NAS", async () => {
  const saved = { ...NIGHTLY, frequency: "weekly", weekday: 3 };
  const { renderer, server } = await openBackup(answers({ ["PATCH " + TASKS + "/" + NIGHTLY.id]: (body) => (body.keep === 1 ? refused(400, "the LUN is gone") : ok(saved)) }));
  await press(tags(renderer, "tr")[1]);
  await press(within(panel(renderer), "a", "Edit"));
  assert.match(drawnText(panel(renderer)), /^Edit Backup Task /);
  assert.equal(field(renderer, "Name*").props.value, "Nightly db");
  assert.equal(field(renderer, "Time on the Clock").props.value, "02:30");
  await press(radio(renderer, "frequency-weekly"));
  await press(radio(renderer, "weekday-3"));
  await type(field(renderer, "Time on the Clock"), "25:00");
  assert.equal(within(panel(renderer), "button", "Save").props.disabled, true);
  await type(field(renderer, "Time on the Clock"), "04:05");
  await type(field(renderer, "Copies to Keep"), "1");
  await press(within(panel(renderer), "button", "Save"));
  assert.match(drawnText(panel(renderer)), /the LUN is gone/);
  await type(field(renderer, "Copies to Keep"), "3");
  await press(within(panel(renderer), "button", "Save"));
  assert.deepEqual(server.sent[1].body, { name: "Nightly db", lunId: "lun-1", share: "Sauvegarde", folder: "lun-backups", keep: 3, enabled: true, frequency: "weekly", weekday: 3, hour: 4, minute: 5 });
  await press(tags(renderer, "tr")[1]);
  await press(within(panel(renderer), "a", "Edit"));
  await press(radio(renderer, "frequency-off"));
  await press(within(panel(renderer), "button", "Save"));
  assert.deepEqual(server.sent[2].body, { name: "Nightly db", lunId: "lun-1", share: "Sauvegarde", folder: "lun-backups", keep: 7, enabled: false, frequency: "daily", weekday: 0, hour: 2, minute: 30 });
  await press(within(panel(renderer), "a", "Edit"));
  await press(within(panel(renderer), "button", "Cancel"));
  assert.equal(tags(renderer, "aside").filter((node) => node.props["data-side"] === "panel").length, 0);
});

test("Restore asks the name of the new LUN, then the NAS for a LUN made of the copy", async () => {
  const { renderer, server } = await openBackup(answers({ "POST ext/backup-copies/restore": (body) => (body.name === "db" ? refused(409, "a LUN named \"db\" already exists") : ok({})) }));
  await press(tags(renderer, "tr")[1]);
  await press(panel(renderer).findAll((node) => node.type === "a" && drawnText(node) === "Restore")[1]);
  const dialog = () => renderer.root.findByType("dialog");
  assert.match(drawnText(dialog()), /^Restore as a New LUN The copy of .* becomes a new LUN, mapped to no Host Group\. db is not touched\./);
  await type(dialog().findByType("input"), "bad name");
  assert.equal(within(dialog(), "button", "Restore").props.disabled, true);
  await type(dialog().findByType("input"), "db");
  await press(within(dialog(), "button", "Restore"));
  assert.match(drawnText(dialog()), /a LUN named "db" already exists/);
  await type(dialog().findByType("input"), "db-restored");
  await press(within(dialog(), "button", "Restore"));
  assert.deepEqual(server.sent[1], {
    method: "POST", path: "ext/backup-copies/restore", token: "token-of-the-session",
    body: { share: "Sauvegarde", folder: "lun-backups", lun: "db", copy: "20261226T013000Z.img", name: "db-restored", hostGroupIds: [] },
  });
  assert.equal(renderer.root.findAllByType("dialog").length, 0);
});

test("a restore tells how far it is and can be cancelled, then how it ended", async () => {
  const going = { name: "db-restored", copy: "db/20261226T013000Z.img", state: "running", error: "", startedAt: "2026-12-26T10:00:00Z", copiedBytes: 1048576, totalBytes: 52428800 };
  const { renderer, server } = await openBackup(answers({ [TASKS]: ok({ tasks: [NIGHTLY], restore: going }), "POST ext/backup-copies/restore/cancel": ok(going) }));
  assert.deepEqual(alerts(renderer), ["info: Restore of db/20261226T013000Z.img as the LUN db-restored: 1.0 MB of 50.0 MB copied."]);
  await press(one(renderer, "a", "Cancel Restore"));
  assert.deepEqual(changes(server), ["POST ext/backup-copies/restore/cancel"]);
  await TestRenderer.act(async () => { renderer.unmount(); });
  const done = await openBackup(answers({ [TASKS]: ok({ tasks: [NIGHTLY], restore: { ...going, state: "successful", at: "2026-12-26T10:01:00Z" } }) }));
  assert.deepEqual(alerts(done.renderer), ["success: Restore of db/20261226T013000Z.img as the LUN db-restored: done on " + moment("2026-12-26T10:01:00Z") + ". Map it to a Host Group in iSCSI."]);
  const failed = await openBackup(answers({ [TASKS]: ok({ tasks: [NIGHTLY], restore: { ...going, state: "failed", error: "disk gone" } }) }));
  assert.deepEqual(alerts(failed.renderer), ["danger: Restore of db/20261226T013000Z.img as the LUN db-restored: disk gone."]);
});

test("Delete Task asks for a confirmation whose button waits 5 seconds, deletes the task and keeps its copies", async () => {
  let tasks = [NIGHTLY, MANUAL];
  const { renderer, server } = await openBackup(answers({
    [TASKS]: () => ok({ tasks }),
    [COPIES]: ok({ copies: [] }),
    ["DELETE " + TASKS + "/" + MANUAL.id]: () => { tasks = [NIGHTLY]; return ok({}); },
  }));
  await press(tags(renderer, "tr")[2]);
  assert.match(drawnText(panel(renderer)), /Copies Copies None Delete Task$/);
  const button = within(panel(renderer), "button", "Delete Task");
  assert.equal(button.props["data-seconds"], 5);
  assert.equal(button.props["data-body"], "The task no longer runs. The copies it made stay in the shared drive Sauvegarde.");
  await press(button);
  assert.deepEqual(changes(server), ["DELETE " + TASKS + "/" + MANUAL.id]);
  assert.equal(lines(renderer).length, 2);
  assert.equal(tags(renderer, "aside").filter((node) => node.props["data-side"] === "panel").length, 0);
});

test("copies that are not listed say why, in the panel of the task", async () => {
  const { renderer } = await openBackup(answers({ [COPIES]: { status: 500, body: {} } }));
  await press(tags(renderer, "tr")[1]);
  assert.match(drawnText(panel(renderer)), /Copies Copies Not listed: ext\/backup-copies\?share=Sauvegarde&folder=lun-backups answers HTTP 500/);
});
