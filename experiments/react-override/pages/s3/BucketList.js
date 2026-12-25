// Piece of the S3 page: the list of the buckets.
// Address: /drive/s3.
// Screen of Drive it follows: iSCSI, /drive/iscsi/luns (pages/s3/Layout.js).
// Draws: on the left a search field, "Create Bucket", the groups "Bucket" (a radio that opens each)
// and "S3 Server" (its state, "Connection Details", "Refresh"), and "Clear Filters"; beside them the
// table of the buckets with their objects, usage, date and folder in Drive. A row opens its bucket. While the server does not run: "Create Bucket"
// switched off, and the steps that bring the server up (pages/s3/ServerState.js) in the place of the table.
// Drawn with: the table, the search field, the button, the link, the radio, the progress bar, the status ball and the group card of Drive.
// Reads: ext/s3/buckets, and the size of each bucket (pages/s3/Usage.js). Writes: POST ext/s3/buckets.
kit.define("pages/s3/BucketList", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var usage = drive.use("pages/s3/Usage");
  var NameDialog = drive.use("pages/s3/NameDialog");
  var server = drive.use("pages/s3/ServerState");
  var layout = drive.use("pages/s3/Layout");
  var ConnectionDetails = drive.use("pages/s3/ConnectionDetails");
  var BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

  // Reads the buckets of the server.
  function readBuckets() {
    return drive.api.read(paths.API + "buckets").then(function (answer) {
      if (answer === null) throw new Error("the NAS does not list the buckets");
      return answer.buckets;
    });
  }

  // Says what is wrong with the name of a bucket, or nothing.
  function nameProblem(name) {
    return BUCKET_NAME.test(name) ? "" : "3 to 63 lower-case letters, digits or dashes; a letter or a digit first and last";
  }

  // Measures the buckets, and returns what is measured so far: by name, a measure or { failed }.
  function useMeasures(names) {
    var measured = React.useState({});
    React.useEffect(function () {
      var shown = true;
      names.forEach(function (name) {
        usage.ofBucket(name).then(function (measure) { return measure; }, function (error) { return { failed: error.message }; }).then(function (result) {
          if (shown) measured[1](function (all) { var next = Object.assign({}, all); next[name] = result; return next; });
        });
      });
      return function () { shown = false; };
    }, [names.join("/")]);
    return measured[0];
  }

  // Writes one part of the measure of a bucket, "objects" or "bytes", or that there is none yet.
  function part(measure, which) {
    if (!measure) return "\u2026";
    return measure.failed ? "Not measured" : usage.write(measure, which);
  }

  // Returns the columns of the table, those of the table of the LUNs: the state, the name, then the
  // figures. The bar of a bucket is its share of the space all the measured buckets use.
  function columnsFor(measures, folder) {
    var total = Object.keys(measures).reduce(function (sum, name) { return sum + (measures[name].bytes || 0); }, 0);
    return [
      { id: "state", growthFactor: 0, renderLabel: function () { return ""; }, renderCell: function () { return create(layout.Centered, null, create(parts.StatusBall, { variant: "success" })); } },
      { id: "name", growthFactor: 3, renderLabel: function () { return "Bucket"; }, renderCell: function (bucket) { return create(parts.Text, { isTruncated: true }, bucket.name); } },
      { id: "objects", growthFactor: 1, renderLabel: function () { return "Objects"; }, renderCell: function (bucket) { return part(measures[bucket.name], "objects"); } },
      {
        id: "usage", growthFactor: 2, renderLabel: function () { return "Usage"; },
        renderCell: function (bucket) {
          var measure = measures[bucket.name];
          var share = measure && measure.bytes && total ? measure.bytes / total : 0;
          return create(layout.Usage, { share: share, text: part(measure, "bytes") });
        },
      },
      { id: "created", growthFactor: 2, renderLabel: function () { return "Created"; }, renderCell: function (bucket) { return paths.formatMoment(bucket.created); } },
      { id: "folder", growthFactor: 3, renderLabel: function () { return "Folder in Drive"; }, renderCell: function (bucket) { return create(parts.Text, { isTruncated: true }, folder + "/" + bucket.name); } },
    ];
  }

  // Draws the list: { status }, the state of the S3 server as the API gives it, and { onRefresh }, which reads it again.
  return function BucketList(props) {
    var navigate = parts.useNavigate();
    var running = props.status.state === "running";
    // A server that does not run has no bucket to read.
    var buckets = drive.useLoad(function () { return running ? readBuckets() : Promise.resolve([]); }, props.status.state);
    var search = React.useState("");
    var creating = React.useState(false);
    var details = React.useState(false);
    var folder = running ? props.status.share + "/" + props.status.folder : "";
    var known = server.STATES[props.status.state];
    var wanted = search[0].trim().toLowerCase();
    var shown = (buckets.value || []).filter(function (bucket) { return bucket.name.indexOf(wanted) !== -1; });

    // Creates the bucket, then opens it.
    function createBucket(name) {
      return drive.api.send("POST", paths.API + "buckets", { name: name }).then(function () {
        navigate(paths.addressOf(name, ""));
      });
    }

    var measures = useMeasures((buckets.value || []).map(function (bucket) { return bucket.name; }));
    // Opens a bucket.
    function open(bucket) {
      navigate(paths.addressOf(bucket.name, ""));
    }

    // Reads the state of the server and its buckets again.
    function refresh() {
      props.onRefresh();
      buckets.again();
    }

    var content = create(parts.Loading, null);
    if (!running) content = create(server.Steps, { state: props.status.state, detail: props.status.detail });
    else if (buckets.failed) content = create(parts.Alert, { type: "danger", text: "The buckets are not listed: " + buckets.failed });
    else if (buckets.value && !buckets.value.length) {
      content = create(layout.Notice, { title: "No Buckets Created" },
        create(parts.Text, { variant: "body-primary" }, "A bucket is a folder of \"" + folder + "\" in Drive. ",
          create(parts.Link, { onClick: function () { creating[1](true); } }, "Create a bucket"), " to store objects."));
    } else if (buckets.value && !shown.length) {
      content = create(layout.Notice, { title: "No Buckets Found" },
        create(parts.Text, { variant: "body-primary" }, "No bucket has \"" + search[0].trim() + "\" in its name. ",
          create(parts.Link, { onClick: function () { search[1](""); } }, "Clear the filters"), "."));
    } else if (buckets.value) {
      content = create(parts.Table, { idField: "name", disableColumnFilters: true, columns: columnsFor(measures, folder), items: shown, onRowClick: open });
    }

    var left = [
      create("div", { key: "search" },
        create(parts.Search, { "aria-label": "Search the buckets", placeholder: "Search", value: search[0], onChange: search[1] })),
      create(parts.Button, { key: "create", variant: "secondary", Icon: parts.icons.add, disabled: !running, onClick: function () { creating[1](true); } }, "Create Bucket"),
      create(layout.Groups, { key: "groups" },
        shown.length ? create(layout.Group, { header: "Bucket" }, shown.map(function (bucket) {
          return create(layout.Choice, { key: bucket.name, id: "unas-kit-bucket-" + bucket.name, checked: false, onClick: function () { open(bucket); } },
            create(parts.StatusBall, { variant: "success" }),
            create(parts.Text, { size: "medium", isTruncated: true }, bucket.name));
        })) : null,
        create(layout.Group, { header: "S3 Server" },
          create(layout.Row, null,
            create(parts.StatusBall, { variant: known.ball }),
            create(parts.Text, { size: "medium", isTruncated: true }, known.name)),
          create(layout.Links, null,
            create(parts.Link, { fontSize: "medium", onClick: function () { details[1](true); } }, "Connection Details"),
            create(parts.Link, { fontSize: "medium", onClick: refresh }, "Refresh")))),
      create(layout.Padded, { key: "clear" },
        create(parts.Link, { isDisabled: !search[0], fontSize: "medium", onClick: function () { search[1](""); } }, "Clear Filters")),
      create(layout.Origin, { key: "origin" }, create(parts.Text, { variant: "body-secondary" }, "Added by unas-pro-kit, not by Ubiquiti.")),
    ];

    return create(layout.Layout, { file: drive.id, left: left, right: [
      create(React.Fragment, { key: "content" }, content),
      details[0] ? create(ConnectionDetails, { key: "details", status: props.status, onClose: function () { details[1](false); } }) : null,
      creating[0] ? create(NameDialog, {
        key: "create",
        title: "Create Bucket", question: "A bucket is a new folder in \"" + folder + "\" of Drive.", label: "Bucket Name", action: "Create",
        check: nameProblem, onName: createBucket, onClose: function () { creating[1](false); },
      }) : null,
    ] });
  };
});
