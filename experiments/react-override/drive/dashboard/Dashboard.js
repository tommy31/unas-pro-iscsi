// Screen of Drive: the dashboard (/drive/dashboard), the column of cards on the right.
// Source file of Drive: Dashboard (it draws "styles__ContentWrapper" around six things: two
// alerts, the banner, the card "Disk Throughput", the card of the backups, the card "Drives & Snapshots").
// Place: the children of that column. Drive does not name its cards there: they are told by their
// rank, and the column is left as it is when it does not hold six things.
// Adds: the card "iSCSI Throughput" after "Disk Throughput" (drive/dashboard/MainGraph.js), and the
// card "LUNs & Snapshots" after "Drives & Snapshots" (drive/dashboard/AllDrivesAndSnapshots.js).
kit.override("drive/dashboard/Dashboard", function (drive) {
  var create = drive.create;
  var graph = drive.use("drive/dashboard/MainGraph");
  var space = drive.use("drive/dashboard/AllDrivesAndSnapshots");
  var COLUMN = "styles__ContentWrapper";
  // How many things Drive puts in the column, and the ranks of its two cards.
  var COUNT = 6;
  var DISK_THROUGHPUT = 3;
  var DRIVES_AND_SNAPSHOTS = 5;
  var told = false;

  return {
    // Other screens of Drive name a wrapper the same way: only the dashboard tells its own whether it is expanded.
    applies: function (type, props) { return type.displayName === COLUMN && Boolean(props) && "$isContentExpanded" in props; },
    change: function (props, children) {
      var list = drive.listOf(children);
      if (list.length !== COUNT) {
        if (!told) drive.report("cards not added", new Error("the column of the dashboard holds " + list.length + " things, not " + COUNT));
        told = true;
        return null;
      }
      var next = list.slice();
      next.splice(DRIVES_AND_SNAPSHOTS + 1, 0, drive.fence("card of the LUNs not drawn", create(space.Card), "unas-kit-lun-space"));
      next.splice(DISK_THROUGHPUT + 1, 0, drive.fence("card of the throughput not drawn", create(graph.Card), "unas-kit-iscsi-throughput"));
      return { children: next };
    },
  };
});
