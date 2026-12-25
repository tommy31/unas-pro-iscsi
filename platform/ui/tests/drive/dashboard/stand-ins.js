// Stand-ins for the dashboard of Drive, for the tests of what the kit adds to it about iSCSI: the
// rows of the card of the storage pool and the column of cards as Drive creates them, the chart Drive
// loads with its dashboard, the metrics a NAS answers, and ways to read what is drawn.
// Usage: see tests/stand-ins.js.
"use strict";

const { afterEach } = require("node:test");
const { React, TestRenderer, ORIGINAL, MODULES, settle } = require("../../stand-ins.js");

const host = ORIGINAL.createElement;
const FILES = {
  metrics: "drive/dashboard/IscsiMetrics", hosts: "drive/dashboard/StorageInfo", column: "drive/dashboard/Dashboard",
  graph: "drive/dashboard/MainGraph", space: "drive/dashboard/AllDrivesAndSnapshots", styles: "drive/dashboard/styles",
};
const GIB = 1024 ** 3;
const TIB = 1024 ** 4;
const MESSAGES = { "dashboard.pool.label.status": "Status", "dashboard.pool.label.raidType": "RAID", "dashboard.pool.label.usage": "Usage" };
// What the ext/metrics of a NAS with one host connected of two, and two LUNs, answers for the
// range of a day, which the dashboard asks for first.
const METRICS = {
  hosts: { connected: 1, expected: 2 },
  throughput: {
    range: "1d",
    intervalSeconds: 600,
    points: [
      { at: "2026-12-24T11:40:00Z", readBytesPerSecond: 1048576, writeBytesPerSecond: 0 },
      { at: "2026-12-24T11:50:00Z", readBytesPerSecond: 2097152, writeBytesPerSecond: 524288 },
      { at: "2026-12-24T12:00:00Z", readBytesPerSecond: 3145728, writeBytesPerSecond: 1048576 },
    ],
  },
  space: {
    lunBytes: 300 * GIB, lunUsedBytes: 64 * GIB, snapshotBytes: 4 * GIB, snapshotsMeasuredAt: "2026-12-24T11:58:00Z", volumeBytes: 8 * TIB, freeBytes: 6 * TIB,
    luns: [
      { id: "a1", name: "vm-store", sizeBytes: 200 * GIB, usedBytes: 50 * GIB, snapshotBytes: 3 * GIB },
      { id: "b2", name: "pvc-example", sizeBytes: 100 * GIB, usedBytes: 14 * GIB, snapshotBytes: 1 * GIB },
    ],
  },
};

// Returns the answers of a NAS that gives these metrics for the range of a day.
function withMetrics(metrics = METRICS) {
  return { "ext/metrics?range=1d": { status: 200, body: metrics } };
}

// Returns a stand-in for a styled component of Drive, with the name Drive gives it: it draws a tag
// with what the tests read.
function styledAs(name, tag, pick = () => ({})) {
  const component = React.forwardRef((props, ref) => host(tag, { ref, "data-unas-kit": props["data-unas-kit"], ...pick(props) }, props.children));
  component.displayName = name;
  return component;
}

const Row = styledAs("StorageInfo__Property", "div");
const Label = styledAs("StorageInfo__PropertyLabel", "span");
const Value = styledAs("StorageInfo__PropertyValue", "span");
const RowText = styledAs("StorageInfo__StyledText", "b", (props) => ({ "data-color": props.color, "data-pressed": typeof props.onClick }));
const Column = styledAs("styles__ContentWrapper", "main");
// Drive draws a text as a component that takes the name of a message and no child.
const Message = (props) => MESSAGES[props.id];

// Returns a row of the card of the storage pool as Drive creates it: a label made of a message and
// of what may follow it, and a value.
function poolRow(id, value, valueProps = { color: "tertiary" }) {
  return React.createElement(Row, { key: id },
    React.createElement(Label, null, React.createElement(RowText, { size: "body", color: "secondary" }, React.createElement(React.Fragment, null, React.createElement(Message, { id }), false))),
    React.createElement(Value, null, React.createElement(RowText, { size: "body", ...valueProps }, value)));
}

// Returns the rows of the card of the storage pool as Drive creates them, in one fragment, above
// its row "Throughput".
function storageInfo(rows) {
  const list = rows || [poolRow("dashboard.pool.label.status", "Healthy"), poolRow("dashboard.pool.label.raidType", "RAID 5"),
    poolRow("dashboard.pool.label.usage", "2 TB / 8 TB", { color: "warning", onClick: () => {}, $clickable: true })];
  return host("section", null, React.createElement(React.Fragment, null, list), host("p", null, "Throughput"));
}

// Returns the column of cards of the dashboard as Drive creates it, with these things in it.
function column(things = ["alert", "alert", "banner", "Disk Throughput", "Backups", "Drives & Snapshots"], props = { $isContentExpanded: false }) {
  return React.createElement(Column, props, ...things.map((thing) => host("article", { key: undefined }, thing)));
}

// What a test sets: the width the browser gives what holds a chart.
const page = { width: 600, observed: 0, released: 0 };

// The observer of the browser: it tells the width of what it watches at once.
globalThis.ResizeObserver = class {
  constructor(tell) { this.tell = tell; }
  observe() { page.observed += 1; this.tell([{ contentRect: { width: page.width + 0.4 } }]); }
  disconnect() { page.released += 1; }
};

Object.assign(MODULES, {
  90140: function (module) {
    // The chart of Drive, which it loads with its dashboard: it draws the labels of its two scales,
    // and asks what it holds to draw, with the function that places a point.
    const Chart = (props) => host("svg", { width: props.width, height: props.height }, host("g", { id:"x-grid-lines" }),
      props.xAxis.map((tick) => host("text", { key: "x" + tick.value }, tick.label)),
      props.yAxis.map((tick) => host("text", { key: "y" + tick.value }, tick.label)),
      props.children((x, y) => ({ x: (x - props.xAxis[0].value) / 1000, y: y / 1048576 })));
    module.exports = { A: Chart };
  },
});

const shown = [];

// Draws an element with something behind each reference, waits for what it reads, and returns what is drawn.
async function show(element) {
  let renderer;
  await TestRenderer.act(async () => { renderer = TestRenderer.create(element, { createNodeMock: () => ({}) }); });
  await settle();
  shown.push(renderer);
  return renderer;
}

// What the kit draws reads the NAS again from time to time: each test removes what it drew.
afterEach(() => {
  shown.splice(0).forEach((renderer) => TestRenderer.act(() => renderer.unmount()));
  Object.assign(page, { width: 600, observed: 0, released: 0 });
});

// Returns the text of a drawn node, its parts apart.
function textOf(node) {
  if (node === null) return "";
  if (typeof node === "string") return node;
  return (node.children || []).map(textOf).filter(Boolean).join(" | ");
}

// Returns one text for each thing drawn in the first node, with a mark on those of the kit.
function texts(renderer) {
  return renderer.toJSON().children.map((child) => (child.props && child.props["data-unas-kit"] ? "kit:" : "") + textOf(child));
}

// Returns the drawn node the kit marked with the path of this file.
function markedBy(renderer, file) {
  return renderer.root.findAll((node) => typeof node.type === "string" && node.props["data-unas-kit"] === file)[0];
}

// Returns the failures a load wrote that are those of the dashboard files.
function ofDashboard(errors) {
  return errors.filter((error) => error.includes("drive/dashboard/") && !error.includes("FileServices"));
}

module.exports = { FILES, METRICS, GIB, TIB, withMetrics, styledAs, poolRow, storageInfo, column, page, show, textOf, texts, markedBy, ofDashboard };
