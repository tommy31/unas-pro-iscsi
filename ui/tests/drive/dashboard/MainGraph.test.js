// Tests of drive/dashboard/MainGraph.js: the card "iSCSI Throughput" of the dashboard.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { nas, load, without } = require("../../stand-ins.js");
const { FILES, METRICS, withMetrics, column, page, show, textOf, markedBy, ofDashboard } = require("./stand-ins.js");

const FILE = FILES.graph;
// Returns the card as it is drawn in the column of the dashboard.
const cardOf = async () => markedBy(await show(column()), FILE);
// Returns the metrics with these points of throughput.
const withPoints = (points) => withMetrics({ ...METRICS, throughput: { intervalSeconds: 5, points } });

test("the card gives the last throughput, and the chart of Drive its two scales", async () => {
  const { errors } = load({ nas: nas(withMetrics()) });
  const drawn = (await show(column())).toJSON().children[4];
  assert.equal(textOf(drawn), "iSCSI Throughput | Read 3 MB/s | Write 1 MB/s | -10 min | -8 min | -6 min | -4 min | -2 min | Now | 4 MB/s | 3 MB/s | 2 MB/s | 1 MB/s | 0 B/s");
  assert.deepEqual(ofDashboard(errors), []);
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
  assert.deepEqual(lines, ["M590.0 1.0 L595.0 2.0 L600.0 3.0", "M590.0 0.0 L595.0 0.5 L600.0 1.0"]);
});

test("no point, or one, draws the scales without a line", async () => {
  load({ nas: nas(withPoints([])) });
  const drawn = await show(column());
  assert.equal(markedBy(drawn, FILE).findAllByType("path").length, 0);
  assert.equal(textOf(drawn.toJSON().children[4]).startsWith("iSCSI Throughput | Read 0 B/s | Write 0 B/s | -10 min"), true);
  load({ nas: nas(withPoints([METRICS.throughput.points[0]])) });
  assert.equal((await cardOf()).findAllByType("path").length, 0);
});

test("the scale has a least top, and grows to hold the most", async () => {
  load({ nas: nas(withPoints([])) });
  const labels = (card) => card.findByType("svg").findAllByType("text").map((label) => label.children[0]).slice(6);
  assert.deepEqual(labels(await cardOf()), ["1 KB/s", "768 B/s", "512 B/s", "256 B/s", "0 B/s"]);
});

test("what holds the chart without a width yet draws no chart", async () => {
  load({ nas: nas(withMetrics()) });
  page.width = 0;
  assert.equal((await cardOf()).findAllByType("svg").length, 0);
});

test("metrics the NAS fails to give show on the card", async () => {
  load({ nas: nas({ "ext/metrics": { status: 500 } }) });
  const drawn = (await show(column())).toJSON().children[4];
  assert.equal(textOf(drawn), "iSCSI Throughput | The NAS does not give the iSCSI throughput: ext/metrics answers HTTP 500");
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
