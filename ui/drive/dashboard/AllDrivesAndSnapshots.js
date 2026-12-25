// Screen of Drive: the dashboard (/drive/dashboard), card "Drives & Snapshots".
// Source files of Drive: AllDrivesAndSnapshots (a card, its title, the usage of the pool and the
// table of the drives), BtrfsPoolUsageBar and UsageLegend (the bar of the pool and its legend).
// Gives: the card "LUNs & Snapshots", which drive/dashboard/Dashboard.js puts after "Drives & Snapshots":
// the space the LUNs and their snapshots take on their volume, beside its other data and its free
// space, then one line for each LUN.
// Drawn with: the card of the dashboard and the table of Drive; the bar and its legend follow those of Drive.
// Reads: the metrics of drive/dashboard/IscsiMetrics.js. The NAS measures the snapshots from time to
// time: until it has, the card says so.
kit.define("drive/dashboard/AllDrivesAndSnapshots", function (drive) {
  var create = drive.create;
  var data = drive.use("drive/dashboard/IscsiMetrics");
  var ui = drive.use("drive/dashboard/styles");
  // The colours of the parts of the bar, among those of the bar of the pool of Drive.
  var COLOURS = { luns: "color-aqua-06", snapshots: "color-purple-06", other: "color-navy-04", free: "" };

  // Writes the space of snapshots: a size, or why there is none.
  function snapshotText(space, bytes) {
    if (bytes !== undefined) return data.bytes(bytes);
    return space.snapshotsError ? "Not Measured" : "Measuring…";
  }

  // Returns the parts of the bar: the LUNs, their snapshots, the other data of the volume and its
  // free space, each with its share of the volume.
  function partsOf(space) {
    var snapshots = space.snapshotBytes || 0;
    var other = Math.max(0, space.volumeBytes - space.freeBytes - space.lunUsedBytes - snapshots);
    return [
      { id: "luns", label: "LUNs", bytes: space.lunUsedBytes, text: data.bytes(space.lunUsedBytes) },
      { id: "snapshots", label: "Snapshots", bytes: snapshots, text: snapshotText(space, space.snapshotBytes) },
      { id: "other", label: "Other Data", bytes: other, text: data.bytes(other) },
      { id: "free", label: "Free", bytes: space.freeBytes, text: data.bytes(space.freeBytes) },
    ].map(function (part) {
      return Object.assign(part, { share: space.volumeBytes ? Math.min(100, 100 * part.bytes / space.volumeBytes) : 0 });
    });
  }

  // Returns the columns of the table of the LUNs.
  function columnsFor(space) {
    var text = function (write) { return function (lun) { return create(ui.Text, { isTruncated: true }, write(lun)); }; };
    var column = function (id, label, growth, write) { return { id: id, growthFactor: growth, renderLabel: function () { return label; }, renderCell: text(write) }; };
    return [
      column("name", "LUN", 3, function (lun) { return lun.name; }),
      column("size", "Size", 1, function (lun) { return data.bytes(lun.sizeBytes); }),
      column("used", "Used", 1, function (lun) { return data.bytes(lun.usedBytes); }),
      column("snapshots", "Snapshots", 1, function (lun) { return snapshotText(space, lun.snapshotBytes); }),
    ];
  }

  // Draws the usage of the volume: the bar, then its legend.
  function Usage(props) {
    var parts = partsOf(props.space);
    return create(drive.React.Fragment, null,
      create(ui.Bar, null, parts.map(function (part) { return create(ui.Part, { key: part.id, $color: COLOURS[part.id], style: { width: part.share + "%" } }); })),
      create(ui.Spread, null, parts.map(function (part) {
        return create(ui.Row, { key: part.id },
          COLOURS[part.id] ? create(ui.Dot, { $color: COLOURS[part.id] }) : null,
          create(ui.Text, { variant: "body-secondary", color: "text-3" }, part.label),
          create(ui.Text, { variant: "body-secondary", color: "text-3", weight: "bold" }, part.text));
      })));
  }

  // Draws the card. A NAS without the kit gets no card.
  function Card() {
    var metrics = data.useMetrics();
    if (!metrics || (!metrics.value && !metrics.failed)) return null;
    var title = create(ui.Title, null, create(ui.Text, { variant: "heading-medium" }, "LUNs & Snapshots"));
    if (!metrics.value) {
      return create(ui.Card, { "data-unas-kit": drive.id }, create(ui.Header, null, title),
        create(ui.Text, { variant: "body-primary", color: "text-3" }, "The NAS does not give the space of the LUNs: " + metrics.failed));
    }
    var space = metrics.value.space;
    if (space.luns.length === 0) {
      return create(ui.Card, { "data-unas-kit": drive.id }, create(ui.Header, null, title),
        create(ui.Text, { variant: "body-primary", color: "text-3" }, "No LUN on this NAS."));
    }
    return create(ui.Card, { "data-unas-kit": drive.id },
      create(ui.Header, null, title,
        create(ui.Row, null,
          create(ui.Text, { variant: "body-secondary", color: "text-3" }, "Volume Usage"),
          create(ui.Text, { variant: "body-secondary", color: "text-3", weight: "bold" }, data.bytes(space.volumeBytes - space.freeBytes) + " / " + data.bytes(space.volumeBytes)))),
      create(Usage, { space: space }),
      create(ui.Table, { idField: "id", disableColumnFilters: true, virtualize: false, autoHeight: true, hideCellOverflow: true, columns: columnsFor(space), items: space.luns }));
  }

  return { Card: Card };
});
