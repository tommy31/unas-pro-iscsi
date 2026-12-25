// Tests of drive/dashboard/Dashboard.js: the two cards the kit adds to the column of cards of the dashboard.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { nas, load, marks } = require("../../stand-ins.js");
const { FILES, withMetrics, column, show, texts, ofDashboard } = require("./stand-ins.js");

const FILE = FILES.column;
// Returns the first text of each thing drawn in the column.
const heads = (renderer) => texts(renderer).map((text) => text.split(" | ")[0]);

test("the throughput comes after \"Disk Throughput\", the LUNs after \"Drives & Snapshots\"", async () => {
  const server = nas(withMetrics());
  const { state, errors } = load({ nas: server });
  const drawn = await show(column());
  assert.deepEqual(heads(drawn), ["alert", "alert", "banner", "Disk Throughput", "kit:iSCSI Throughput", "Backups", "Drives & Snapshots", "kit:LUNs & Snapshots"]);
  assert.deepEqual(marks(drawn), [FILES.graph, FILES.space]);
  assert.deepEqual(server.asked, ["/proxy/drive/api/v2/iscsi/ext/metrics?range=1d"]);
  assert.deepEqual({ seen: state.files[FILE].seen, hits: state.files[FILE].hits }, { seen: 1, hits: 1 });
  assert.deepEqual(ofDashboard(errors), []);
});

test("a NAS without the kit keeps the column of Drive", async () => {
  load({ nas: nas({}) });
  assert.deepEqual(heads(await show(column())), ["alert", "alert", "banner", "Disk Throughput", "Backups", "Drives & Snapshots"]);
});

test("a column that does not hold six things is left as it is, and the state tells it once", async () => {
  const { state, errors } = load({ nas: nas(withMetrics()) });
  assert.deepEqual(heads(await show(column(["Disk Throughput", "Drives & Snapshots"]))), ["Disk Throughput", "Drives & Snapshots"]);
  await show(column(["Disk Throughput"]));
  assert.deepEqual({ on: state.files[FILE].on, hits: state.files[FILE].hits, error: state.files[FILE].error },
    { on: true, hits: 0, error: "cards not added: the column of the dashboard holds 2 things, not 6" });
  assert.equal(ofDashboard(errors).length, 1);
});

test("the wrapper of another screen, which does not tell whether it is expanded, is not looked at", async () => {
  const { state } = load({ nas: nas(withMetrics()) });
  assert.equal(heads(await show(column(undefined, null))).length, 6);
  assert.equal(heads(await show(column(undefined, { className: "other" }))).length, 6);
  assert.equal(state.files[FILE].seen, 0);
});
