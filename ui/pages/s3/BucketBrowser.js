// Piece of the S3 page: an open bucket, laid out as Drive lays out the files of a shared drive.
// Address: /drive/s3/<bucket>/<folder>/…
// Screen of Drive it follows: a shared drive, /drive/shared-drives/<drive>. Source files of Drive:
// SharedDrive (the page), TwoColumnLayout (the frame), the sections of the search column.
// Draws: on the left a search field, "New" (a folder) and "Upload", the group "File Type" that
// filters the rows, and "Clear All"; in the middle the path, the notices and the table of the folder
// shown (pages/s3/ObjectTable.js); on the right the side panel of the bucket
// (pages/s3/BucketDetails.js) or of the rows checked (pages/s3/ItemDetails.js).
// Drawn with: the frame, the scroll area, the column, the group that folds, the filter option, the
// search field, the buttons and the alert of Drive.
// Reads: ext/s3/buckets/<bucket>/objects, one page of the folder at a time.
kit.define("pages/s3/BucketBrowser", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var usage = drive.use("pages/s3/Usage");
  var layout = drive.use("pages/s3/Layout");
  var files = drive.use("pages/s3/FilesParts");
  var ObjectTable = drive.use("pages/s3/ObjectTable");
  var BucketDetails = drive.use("pages/s3/BucketDetails");
  var ItemDetails = drive.use("pages/s3/ItemDetails");
  var removal = drive.use("pages/s3/DeleteSelected");
  var UploadButton = drive.use("pages/s3/UploadButton");
  var NameDialog = drive.use("pages/s3/NameDialog");
  var TYPES = [{ kind: "folder", name: "Folder" }, { kind: "object", name: "File" }];

  // Reads one page of what a folder holds, as the rows of the table and the token of the next page.
  function readPage(bucket, prefix, token) {
    var query = token ? { prefix: prefix, token: token } : { prefix: prefix };
    return drive.api.read(paths.bucketPath(bucket, "objects", query)).then(function (listing) {
      if (listing === null) throw new Error("the NAS does not list " + bucket + "/" + prefix);
      var folders = listing.folders.map(function (path) { return { path: path, name: paths.nameOf(path), kind: "folder" }; });
      var objects = listing.objects.map(function (object) {
        return { path: object.key, name: paths.nameOf(object.key), kind: "object", size: object.size, modified: object.modified };
      });
      return { rows: folders.concat(objects), next: listing.next };
    });
  }

  // Says what is wrong with the name of a folder, or nothing.
  function folderProblem(name) {
    var good = name.length > 0 && name.length <= 255 && !/[\/\\]/.test(name) && name !== "." && name !== "..";
    return good ? "" : "1 to 255 characters, without / or \\, and not . or ..";
  }

  // Draws the bucket: { status, bucket, prefix }.
  return function BucketBrowser(props) {
    var navigate = parts.useNavigate();
    var bucket = props.bucket;
    var prefix = props.prefix;
    var version = React.useState(0);
    var list = React.useState({ rows: null, next: "", failed: "", pending: false });
    var notice = React.useState(null);
    var search = React.useState("");
    var types = React.useState([]);
    var picks = React.useState([]);
    var naming = React.useState(false);
    var removing = React.useState(null);
    var narrow = React.useState(false);
    // The folder the page shows: a page read for another one is dropped.
    var shown = React.useRef("");
    shown.current = prefix + "|" + version[0];

    // Reads the first page of the folder, each time the folder or what it holds changes.
    React.useEffect(function () {
      var asked = shown.current;
      list[1]({ rows: null, next: "", failed: "", pending: false });
      picks[1]([]);
      readPage(bucket, prefix, "").then(function (page) {
        if (shown.current === asked) list[1]({ rows: page.rows, next: page.next, failed: "", pending: false });
      }, function (error) {
        if (shown.current === asked) list[1]({ rows: null, next: "", failed: error.message, pending: false });
      });
    }, [prefix, version[0]]);

    // The notice of a folder leaves with it.
    React.useEffect(function () { notice[1](null); }, [prefix]);

    // Reads the next page of the folder and adds it to the rows.
    function more() {
      var asked = shown.current;
      var have = list[0];
      list[1](Object.assign({}, have, { pending: true }));
      readPage(bucket, prefix, have.next).then(function (page) {
        if (shown.current === asked) list[1]({ rows: have.rows.concat(page.rows), next: page.next, failed: "", pending: false });
      }, function (error) {
        if (shown.current !== asked) return;
        list[1](Object.assign({}, have, { pending: false }));
        notice[1]({ type: "danger", text: "The next rows are not listed: " + error.message });
      });
    }

    // Reads the folder again after a change, and tells how the change went.
    function changed(outcome) {
      usage.forget(bucket);
      version[1](function (now) { return now + 1; });
      notice[1](outcome);
    }

    // Shows a folder of the bucket at its own address.
    function open(path) {
      navigate(paths.addressOf(bucket, path));
    }

    // Checks or unchecks a type of the filter.
    function toggleType(kind) {
      types[1](types[0].indexOf(kind) === -1 ? types[0].concat(kind) : types[0].filter(function (one) { return one !== kind; }));
    }

    // Empties the search field and the filter.
    function clear() {
      search[1]("");
      types[1]([]);
    }

    var rows = list[0].rows || [];
    var wanted = search[0].trim().toLowerCase();
    var named = rows.filter(function (row) { return row.name.toLowerCase().indexOf(wanted) !== -1; });
    var listed = named.filter(function (row) { return !types[0].length || types[0].indexOf(row.kind) !== -1; });
    var picked = listed.filter(function (row) { return picks[0].indexOf(row.path) !== -1; });
    var filtered = Boolean(wanted) || types[0].length > 0;
    var folders = prefix.split("/").filter(Boolean);
    var here = folders.length ? folders[folders.length - 1] : bucket;

    var steps = [{ name: "Buckets", onClick: function () { navigate(paths.HOME); } }, { name: bucket, onClick: function () { open(""); } }]
      .concat(folders.map(function (name, index) {
        return { name: name, onClick: function () { open(folders.slice(0, index + 1).join("/") + "/"); } };
      }));

    var content = create(layout.Centered, null, create(parts.Loading, null));
    if (list[0].failed) content = create(files.Notices, null, create(parts.Alert, { type: "danger", text: "This folder is not listed: " + list[0].failed }));
    else if (list[0].rows && !rows.length) {
      content = create(layout.Padded, null, create(layout.Notice, { title: prefix ? "This Folder Is Empty" : "This Bucket Is Empty" },
        create(parts.Text, { variant: "body-primary" }, prefix
          ? "In S3 a folder exists only while it holds an object: upload one to create it."
          : "Upload a file, or create a folder and upload a file to it.")));
    } else if (list[0].rows && !listed.length) {
      content = create(layout.Padded, null, create(layout.Notice, { title: "No Rows Found" },
        create(parts.Text, { variant: "body-primary" }, "No row of this folder passes the search and the filter. ",
          create(parts.Link, { onClick: clear }, "Clear all"), ".")));
    } else if (list[0].rows) {
      content = create(ObjectTable, {
        bucket: bucket, rows: listed, picks: picked.map(function (row) { return row.path; }), onPicks: picks[1],
        onOpen: function (row) { open(row.path); }, onDelete: removing[1],
        onDetails: function (row) { picks[1]([row.path]); narrow[1](true); },
        more: Boolean(list[0].next), pending: list[0].pending, onMore: more,
      });
    }

    var left = create(parts.Scroll, { padding: "full", direction: "vertical", alwaysScrollable: true }, create(parts.Sidebar, null,
      create(parts.Row, null, create(files.Grow, null,
        create(parts.Search, { "aria-label": "Search in " + here, placeholder: "Search in " + here, value: search[0], onChange: search[1] }))),
      create(parts.Row, null,
        create(files.Grow, null, create(files.ColumnButton, { variant: "primary", size: "small", full: true, Icon: parts.icons.folder, onClick: function () { naming[1](true); } }, "New")),
        create(UploadButton, { status: props.status, bucket: bucket, prefix: prefix, onChanged: changed, onNotice: notice[1] })),
      create("div", null, create(parts.Disclosure, { label: "File Type", defaultExpanded: true }, TYPES.map(function (type) {
        var count = named.filter(function (row) { return row.kind === type.kind; }).length;
        return create(parts.FilterOption, {
          key: type.kind, id: "unas-kit-s3-type-" + type.kind, width: "full", isSelected: types[0].indexOf(type.kind) !== -1,
          onChange: function () { toggleType(type.kind); }, label: type.name + " (" + count + ")",
        });
      }))),
      create(parts.Row, null, create(parts.Button, { variant: "inline", disabled: !filtered, onClick: clear }, "Clear All")),
      create(layout.Origin, null, create(parts.Text, { variant: "body-secondary" }, "Added by unas-pro-kit, not by Ubiquiti."))));

    var title = bucket;
    if (picked.length === 1) title = picked[0].name;
    else if (picked.length > 1) title = picked.length + " Rows Checked";

    return create("div", { "data-unas-kit": drive.id, style: { height: "100%" } },
      create(parts.Frame, {
        leftSideNav: left,
        header: create(React.Fragment, null,
          create(files.Header, null, create(files.Breadcrumb, { steps: steps })),
          create(files.Notices, null, notice[0] ? create(parts.Alert, { type: notice[0].type, text: notice[0].text }) : null)),
        sideKey: title, sidePanelHeader: title, showSidePanelOnMobile: narrow[0], closeSidePanelOnMobile: function () { narrow[1](false); },
        sidePanel: picked.length
          ? create(ItemDetails, { bucket: bucket, rows: picked, version: version[0], onOpen: function (row) { open(row.path); }, onChanged: changed })
          : create(BucketDetails, { status: props.status, bucket: bucket, version: version[0], onDeleted: function () { navigate(paths.HOME); }, onNotice: notice[1] }),
      }, create(parts.Scroll, { alwaysScrollable: true }, content)),
      removing[0] ? create(removal.Dialog, { bucket: bucket, picks: [removing[0].path], onChanged: changed, onClose: function () { removing[1](null); } }) : null,
      naming[0] ? create(NameDialog, {
        title: "New Folder", question: "The folder is created by the first object uploaded to it.", label: "Folder Name", action: "Open",
        check: folderProblem,
        onName: function (name) { naming[1](false); open(prefix + name + "/"); return Promise.resolve(); },
        onClose: function () { naming[1](false); },
      }) : null);
  };
});
