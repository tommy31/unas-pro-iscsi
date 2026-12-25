// Tests of drive/dashboard/AllDrivesAndSnapshots.js: the card "LUNs & Snapshots" of the dashboard.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { nas, load } = require("../../stand-ins.js");
const { FILES, METRICS, GIB, withMetrics, column, show, textOf, markedBy } = require("./stand-ins.js");

const FILE = FILES.space;
// Returns the text of the card as it is drawn in the column of the dashboard.
const cardText = async () => textOf((await show(column())).toJSON().children[7]);
// Returns the metrics with this space.
const withSpace = (space) => withMetrics({ ...METRICS, space: { ...METRICS.space, ...space } });

test("the card gives the usage of the volume, its parts, then one line for each LUN", async () => {
  load({ nas: nas(withMetrics()) });
  assert.equal(await cardText(), "LUNs & Snapshots | Volume Usage | 2 TB / 8 TB | LUNs | 64 GB | Snapshots | 4 GB | Other Data | 1.93 TB | Free | 6 TB"
    + " | LUN | Size | Used | Snapshots | vm-store | 200 GB | 50 GB | 3 GB | pvc-example | 100 GB | 14 GB | 1 GB");
});

test("each part of the bar has its share of the volume", async () => {
  load({ nas: nas(withMetrics()) });
  const card = markedBy(await show(column()), FILE);
  const widths = card.findAll((node) => node.type === "div" && node.props.style).map((node) => node.props.style.width);
  assert.deepEqual(widths, ["0.78125%", "0.048828125%", "24.169921875%", "75%"]);
});

test("snapshots the NAS has not measured yet, or could not measure, are told so", async () => {
  const unmeasured = { snapshotBytes: undefined, snapshotsMeasuredAt: undefined, luns: METRICS.space.luns.map((lun) => ({ ...lun, snapshotBytes: undefined })) };
  load({ nas: nas(withSpace(unmeasured)) });
  assert.match(await cardText(), /Snapshots \| Measuring… \| Other Data \| 1\.94 TB .* vm-store \| 200 GB \| 50 GB \| Measuring… /);
  load({ nas: nas(withSpace({ ...unmeasured, snapshotsError: "no btrfs here" })) });
  assert.match(await cardText(), /Snapshots \| Not Measured \| /);
});

test("a volume that holds less than its parts say gives the other data no share", async () => {
  load({ nas: nas(withSpace({ lunUsedBytes: 4096 * GIB, volumeBytes: 0, freeBytes: 0 })) });
  const card = markedBy(await show(column()), FILE);
  assert.deepEqual(card.findAll((node) => node.type === "div" && node.props.style).map((node) => node.props.style.width), ["0%", "0%", "0%", "0%"]);
});

test("a NAS without a LUN says so", async () => {
  load({ nas: nas(withSpace({ luns: [] })) });
  assert.equal(await cardText(), "LUNs & Snapshots | No LUN on this NAS.");
});

test("metrics the NAS fails to give show on the card", async () => {
  load({ nas: nas({ "ext/metrics?range=1d": { status: 500 } }) });
  assert.equal(await cardText(), "LUNs & Snapshots | The NAS does not give the space of the LUNs: ext/metrics?range=1d answers HTTP 500");
});
