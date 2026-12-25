// Page of the kit: S3. Drive has no such screen.
// Address: /drive/s3 (the buckets) and /drive/s3/<bucket>/<folder>/… (a folder of a bucket).
// Entry in the menu of Drive: "S3", after the entry "Iscsi" of Drive, or after "Home" (the files)
// on a NAS where Drive does not show iSCSI. Placed by drive/layout/SideNav.js.
// Shown by: drive/layout/RootLayout.js, in the place of the page of Drive.
// Draws: the list of the buckets (pages/s3/BucketList.js) or an open bucket (pages/s3/BucketBrowser.js)
// while the S3 server runs. When it does not, the list of the buckets with "Create Bucket" switched off
// and the commands that bring the server up (pages/s3/ServerState.js).
// Reads: ext/s3/status, the state of the S3 server, from the API of the kit.
kit.page("pages/s3/S3Page", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var BucketList = drive.use("pages/s3/BucketList");
  var BucketBrowser = drive.use("pages/s3/BucketBrowser");
  var server = drive.use("pages/s3/ServerState");
  var UNAVAILABLE = "The state of the S3 server is not available.";

  // Reads the state of the S3 server. A NAS whose kit has no S3 API gives the state "absent".
  function readStatus() {
    return drive.api.read(paths.API + "status").then(function (status) {
      if (status === null) return { state: "absent" };
      if (!server.STATES[status.state] || status.state === "absent") throw new Error("unknown state of the S3 server: " + status.state);
      return status;
    });
  }

  // Draws the page with one message, centred in the area Drive gives its pages.
  function message(text) {
    return create("div", { "data-unas-kit": drive.id, style: { display: "flex", height: "100%", alignItems: "center", justifyContent: "center" } },
      create(parts.Empty, { title: "S3", description: text }));
  }

  // Draws the page of the address.
  function S3Page() {
    var pathname = parts.useLocation().pathname;
    var read = drive.useLoad(readStatus, "");
    React.useEffect(function () {
      if (read.failed) drive.report("page not read", new Error(read.failed));
    }, [read.failed]);
    if (read.failed) return message(UNAVAILABLE);
    if (!read.value) return message("");
    var status = read.value;
    var where = status.state === "running" ? paths.where(pathname) : { bucket: "" };
    if (where === null) return message("This address names no bucket.");
    // The list of the buckets lays itself out, as the iSCSI screen of Drive does.
    if (!where.bucket) return create("div", { "data-unas-kit": drive.id, style: { height: "100%" } }, create(BucketList, { status: status, onRefresh: read.again }));
    // An open bucket lays itself out too, as the page of the files of Drive does.
    return create("div", { "data-unas-kit": drive.id, style: { height: "100%" } },
      create(BucketBrowser, { key: where.bucket, status: status, bucket: where.bucket, prefix: where.prefix }));
  }

  return {
    address: paths.HOME,
    entry: { label: "S3", after: ["Iscsi", "Home"], icon: drive.use("pages/s3/BucketIcon") },
    draw: S3Page,
  };
});
