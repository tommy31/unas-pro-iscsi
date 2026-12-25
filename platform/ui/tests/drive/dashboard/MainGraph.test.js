// Tests of drive/dashboard/MainGraph.js: the card "iSCSI Throughput" of the dashboard.
// Usage: see tests/stand-ins.js.
"use strict";

// The labels of the time are written in the time of the browser: the tests read them in UTC.
process.env.TZ = "UTC";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer, nas, load, without, settle } = require("../../stand-ins.js");
const { FILES, METRICS, withMetrics, column, page, show, textOf, markedBy, ofDashboard } = require("./stand-ins.js");

const FILE = FILES.graph;
const ADDRESS = "/proxy/drive/api/v2/iscsi/ext/metrics?range=";
// Returns the card as it is drawn in the column of the dashboard.
const cardOf = async () => markedBy(await show(column()), FILE);
// Returns the text of the card, with the spaces a browser puts in a time as plain spaces.
const cardText = (drawn) => textOf(drawn.toJSON().children[4]).replace(/\u202f/g, " ");
// Returns the metrics with these points of throughput.
const withPoints = (points) => withMetrics({ ...METRICS, throughput: { ...METRICS.throughput, points } });
// Returns the metrics a NAS answers for this range: one point at noon, and the time one point covers.
const ofRange = (range, intervalSeconds) => ({ status: 200, body: { ...METRICS, throughput: { range, intervalSeconds, points: [METRICS.throughput.points[2]] } } });
// Returns the answers of a NAS for each range.
const ranges = () => ({ ...withMetrics(), "ext/metrics?range=1h": ofRange("1h", 30), "ext/metrics?range=1w": ofRange("1w", 3600) });
// Presses the choice of a range on a drawn card, and waits for what it reads.
const choose = async (drawn, label) => {
  const button = drawn.root.findAll((node) => node.type === "button" && node.children[0] === label)[0];
  await TestRenderer.act(async () => { button.props.onClick(); });
  await settle();
};
// Returns the ranges of the choice of a drawn card, the one shown between brackets.
const choice = (drawn) => drawn.root.findAllByType("button").map((button) => (button.props["aria-pressed"] ? "[" + button.children[0] + "]" : button.children[0])).join(" ");

test("the card gives the last throughput, the choice of Drive on the last day, and the chart of Drive its two scales", async () => {
  const { errors } = load({ nas: nas(withMetrics()) });
  const drawn = await show(column());
  assert.equal(cardText(drawn), "iSCSI Throughput | Read 3 MB/s | Write 1 MB/s | 1H | 1D | 1W | 12:00 PM | 4:00 PM | 8:00 PM | 12:00 AM | 4:00 AM | 8:00 AM | Now | 4 MB/s | 3 MB/s | 2 MB/s | 1 MB/s | 0 B/s");
  assert.equal(choice(drawn), "1H [1D] 1W");
  assert.deepEqual(ofDashboard(errors), []);
});

test("another range is read at once, and gives its own labels of the time", async () => {
  const server = nas(ranges());
  load({ nas: server });
  const drawn = await show(column());
  await choose(drawn, "1H");
  assert.deepEqual(server.asked, [ADDRESS + "1d", ADDRESS + "1h"]);
  assert.equal(choice(drawn), "[1H] 1D 1W");
  assert.equal(cardText(drawn).split(" | ").slice(6, 10).join(" | "), "11:00 AM | 11:20 AM | 11:40 AM | Now");
  await choose(drawn, "1W");
  assert.equal(choice(drawn), "1H 1D [1W]");
  assert.equal(cardText(drawn).split(" | ").slice(6, 14).join(" | "), "Thu | Fri | Sat | Sun | Mon | Tue | Wed | Now");
  await choose(drawn, "1W");
  assert.deepEqual(server.asked, [ADDRESS + "1d", ADDRESS + "1h", ADDRESS + "1w"]);
});

test("each range is read again at its own pace: 5 seconds for an hour, a minute for a week", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const server = nas(ranges());
    load({ nas: server });
    const drawn = await show(column());
    const read = (range) => server.asked.filter((address) => address === ADDRESS + range).length;
    await choose(drawn, "1H");
    mock.timers.tick(30000);
    await settle();
    assert.deepEqual([read("1d"), read("1h")], [1, 7]);
    await choose(drawn, "1W");
    mock.timers.tick(59000);
    await settle();
    assert.equal(read("1w"), 1);
    mock.timers.tick(1000);
    await settle();
    assert.deepEqual([read("1d"), read("1h"), read("1w")], [1, 7, 2]);
  } finally {
    mock.timers.reset();
  }
});

test("an answer for the range shown before, or its failure, is left: the card draws the range chosen last", async () => {
  const late = [];
  const answers = ranges();
  const server = nas(answers);
  const fetch = server.fetch;
  // The NAS holds its answers for an hour and for a week until the test lets them go.
  server.fetch = (address, options) => (address.endsWith("=1d") ? fetch(address, options) : new Promise((answer) => late.push(() => answer(fetch(address, options)))));
  const { state } = load({ nas: server });
  const drawn = await show(column());
  await choose(drawn, "1H");
  await choose(drawn, "1W");
  await choose(drawn, "1D");
  answers["ext/metrics?range=1w"] = { status: 500 };
  await TestRenderer.act(async () => { late.forEach((answer) => answer()); });
  await settle();
  assert.equal(choice(drawn), "1H [1D] 1W");
  assert.equal(cardText(drawn).split(" | ")[6], "12:00 PM");
  assert.equal(state.files[FILES.metrics].error, "");
});

test("the chart gets the width of what holds it, and the time up to the last point", async () => {
  load({ nas: nas(withMetrics()) });
  page.width = 812;
  const chart = (await cardOf()).findByType("svg");
  assert.deepEqual([chart.props.width, chart.props.height], [812, 180]);
  assert.equal(page.observed, 1);
});

test("the two lines go through each point, in the colours Drive gives what is read and what is written", async () => {
  load({ nas: nas(withMetrics()) });
  const lines = (await cardOf()).findAllByType("path").map((line) => line.props.d);
  assert.deepEqual(lines, ["M85200.0 1.0 L85800.0 2.0 L86400.0 3.0", "M85200.0 0.0 L85800.0 0.5 L86400.0 1.0"]);
});

test("no point, or one, draws the scales without a line", async () => {
  load({ nas: nas(withPoints([])) });
  const drawn = await show(column());
  assert.equal(markedBy(drawn, FILE).findAllByType("path").length, 0);
  assert.equal(cardText(drawn).startsWith("iSCSI Throughput | Read 0 B/s | Write 0 B/s | 1H | 1D | 1W | "), true);
  assert.equal(cardText(drawn).split(" | ")[12], "Now");
  load({ nas: nas(withPoints([METRICS.throughput.points[0]])) });
  assert.equal((await cardOf()).findAllByType("path").length, 0);
});

test("the scale has a least top, and grows to hold the most", async () => {
  load({ nas: nas(withPoints([])) });
  const labels = (card) => card.findByType("svg").findAllByType("text").map((label) => label.children[0]).slice(7);
  assert.deepEqual(labels(await cardOf()), ["1 KB/s", "768 B/s", "512 B/s", "256 B/s", "0 B/s"]);
});

test("what holds the chart without a width yet draws no chart", async () => {
  load({ nas: nas(withMetrics()) });
  page.width = 0;
  assert.equal((await cardOf()).findAllByType("svg").length, 0);
});

test("metrics the NAS fails to give show on the card, without the choice of a range", async () => {
  load({ nas: nas({ "ext/metrics?range=1d": { status: 500 } }) });
  const drawn = (await show(column())).toJSON().children[4];
  assert.equal(textOf(drawn), "iSCSI Throughput | The NAS does not give the iSCSI throughput: ext/metrics?range=1d answers HTTP 500");
});

test("a range the card does not know drops this card alone, and the state tells why", async () => {
  const { state } = load({ nas: nas(withMetrics({ ...METRICS, throughput: { ...METRICS.throughput, range: "1m" } })) });
  const drawn = await show(column());
  assert.equal(markedBy(drawn, FILE), undefined);
  assert.notEqual(markedBy(drawn, FILES.space), undefined);
  assert.equal(state.files[FILES.column].error, "card of the throughput not drawn: unknown range of the throughput: 1m");
});

test("a Drive without its chart drops this card alone, and the state tells why", async () => {
  const { state } = load({ nas: nas(withMetrics()), modules: without(90140) });
  const drawn = await show(column());
  assert.equal(markedBy(drawn, FILE), undefined);
  assert.notEqual(markedBy(drawn, FILES.space), undefined);
  // The file that places the card keeps the failure: it is the one that left the card out.
  assert.equal(state.files[FILES.column].error, "card of the throughput not drawn: expected one export for the chart of Drive, found 0");
  assert.equal(state.files[FILES.column].on, true);
});

test("a Drive without its choice of a range drops the cards of the kit, and the state tells why", async () => {
  const { state } = load({ nas: nas(withMetrics()), modules: without(90152) });
  assert.equal(state.files[FILES.styles].on, false);
  assert.match(state.files[FILES.styles].error, /expected one export for the component "QuickFilter_Default", found 0/);
});
