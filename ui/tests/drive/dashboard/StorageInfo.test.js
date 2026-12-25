// Tests of drive/dashboard/StorageInfo.js and drive/dashboard/IscsiMetrics.js: the row "iSCSI Hosts"
// the kit adds to the card of the storage pool, and the metrics it reads for the whole dashboard.
// Usage: see tests/stand-ins.js.
"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const { React, jsxRuntime, nas, load, marks, settle } = require("../../stand-ins.js");
const { FILES, METRICS, withMetrics, poolRow, storageInfo, show, texts, markedBy, ofDashboard } = require("./stand-ins.js");

const FILE = FILES.hosts;
const ADDRESS = "/proxy/drive/api/v2/iscsi/ext/metrics?range=1d";

test("the row comes after the row \"Usage\" and before the throughput: the hosts connected, of those expected", async () => {
  const { state, errors } = load({ nas: nas(withMetrics()) });
  const drawn = await show(storageInfo());
  assert.deepEqual(texts(drawn), ["Status | Healthy", "RAID | RAID 5", "Usage | 2 TB / 8 TB", "kit:iSCSI Hosts | 1 / 2 Connected", "Throughput"]);
  assert.deepEqual(marks(drawn), [FILE]);
  assert.equal(state.files[FILE].hits, 1);
  assert.deepEqual(ofDashboard(errors), []);
});

test("the row is a copy of the row of Drive, without its colour of a warning and without its press", async () => {
  load({ nas: nas(withMetrics()) });
  const row = markedBy(await show(storageInfo()), FILE);
  const [label, value] = row.findAll((node) => node.type === "b").map((node) => node.props);
  assert.deepEqual([label["data-color"], value["data-color"], value["data-pressed"]], ["secondary", "tertiary", "undefined"]);
});

test("rows created by the jsx functions get the row too", async () => {
  load({ nas: nas(withMetrics({ ...METRICS, hosts: { connected: 0, expected: 0 } })) });
  const rows = jsxRuntime.jsx(React.Fragment, { children: [poolRow("dashboard.pool.label.usage", "2 TB / 8 TB"), poolRow("dashboard.pool.label.status", "Healthy")] });
  assert.deepEqual(texts(await show(jsxRuntime.jsx("section", { children: rows }))), ["Usage | 2 TB / 8 TB", "kit:iSCSI Hosts | 0 / 0 Connected", "Status | Healthy"]);
});

test("a NAS without the kit gets no row, and is not asked again", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const server = nas({});
    load({ nas: server });
    const drawn = await show(storageInfo());
    mock.timers.tick(90000);
    await settle();
    assert.deepEqual(texts(drawn), ["Status | Healthy", "RAID | RAID 5", "Usage | 2 TB / 8 TB", "Throughput"]);
    assert.deepEqual(server.asked.filter((address) => address === ADDRESS), [ADDRESS]);
  } finally {
    mock.timers.reset();
  }
});

test("the metrics are read once for all that is drawn, and again every 30 seconds while it is drawn, for the range of a day", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const server = nas(withMetrics());
    load({ nas: server });
    const read = () => server.asked.filter((address) => address === ADDRESS).length;
    const first = await show(storageInfo());
    const second = await show(storageInfo());
    assert.equal(read(), 1);
    assert.equal(texts(second)[3], "kit:iSCSI Hosts | 1 / 2 Connected");
    globalThis.fetch = nas(withMetrics({ ...METRICS, hosts: { connected: 2, expected: 2 } })).fetch;
    mock.timers.tick(29000);
    await settle();
    assert.equal(texts(first)[3], "kit:iSCSI Hosts | 1 / 2 Connected");
    mock.timers.tick(1000);
    await settle();
    assert.deepEqual([texts(first)[3], texts(second)[3]], ["kit:iSCSI Hosts | 2 / 2 Connected", "kit:iSCSI Hosts | 2 / 2 Connected"]);
  } finally {
    mock.timers.reset();
  }
});

test("metrics the NAS fails to give show on the row, in the state of the file that reads them and in the console", async () => {
  const { state, errors } = load({ nas: nas({ "ext/metrics?range=1d": { status: 500 } }) });
  assert.equal(texts(await show(storageInfo()))[3], "kit:iSCSI Hosts | Unavailable");
  assert.equal(state.files[FILES.metrics].error, "metrics not read: ext/metrics?range=1d answers HTTP 500");
  assert.deepEqual(ofDashboard(errors), ["unas-pro-kit: drive/dashboard/IscsiMetrics: metrics not read: ext/metrics?range=1d answers HTTP 500"]);
});

test("rows without the row \"Usage\", a row made another way, and other fragments stay as Drive created them", async () => {
  const { state } = load({ nas: nas(withMetrics()) });
  assert.deepEqual(texts(await show(storageInfo([poolRow("dashboard.pool.label.status", "Healthy")]))), ["Status | Healthy", "Throughput"]);
  const odd = React.cloneElement(poolRow("dashboard.pool.label.usage", "2 TB"), undefined, "Usage", "2 TB");
  const bare = React.cloneElement(poolRow("dashboard.pool.label.usage", "2 TB"), undefined, React.createElement("i", null, React.createElement("u", { id: "dashboard.pool.label.usage" })), React.createElement("i", null, "2 TB"));
  assert.deepEqual(texts(await show(storageInfo([odd]))), ["Usage | 2 TB", "Throughput"]);
  assert.deepEqual(texts(await show(storageInfo([bare]))), ["2 TB", "Throughput"]);
  assert.deepEqual(texts(await show(React.createElement("section", null, React.createElement(React.Fragment), React.createElement(React.Fragment, null, "text")))), ["text"]);
  assert.equal(state.files[FILE].hits, 0);
  assert.equal(state.files[FILE].on, true);
});

test("a row that fails to draw is dropped alone: the card keeps the rows of Drive", async () => {
  const { state } = load({ nas: nas(withMetrics()) });
  const element = storageInfo();
  React.cloneElement = () => { throw new Error("no copy"); };
  assert.deepEqual(texts(await show(element)), ["Status | Healthy", "RAID | RAID 5", "Usage | 2 TB / 8 TB", "Throughput"]);
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: true, error: "row not drawn: no copy" });
});
