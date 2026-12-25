// Piece of the S3 page: the table of what a folder of an open bucket holds.
// Address: /drive/s3/<bucket>/<folder>/…
// Screen of Drive it follows: the table of a shared drive, /drive/shared-drives/<drive> (pages/s3/FilesParts.js).
// Draws: the head with the checkbox that checks every row, then one row per folder and per object:
// its checkbox, its icon and its name, its date, its type, its size, and the button that opens its
// menu ("Details" on a narrow window, "Open" or "Download", "Copy Key", "Delete"). A press on a
// folder enters it, a press on an object checks it alone. Below the rows, "Load More" when the
// server has more.
// Drawn with: the lines of the table of Drive, its row menu and the entries of its menus, its text and its button.
// Reads and writes nothing: pages/s3/BucketBrowser.js gives the rows and takes what is asked.
kit.define("pages/s3/ObjectTable", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var files = drive.use("pages/s3/FilesParts");
  var COLUMNS = [
    { id: "name", label: "Name", width: "46%" },
    { id: "modified", label: "Last Modified", width: "24%" },
    { id: "type", label: "Type", width: "15%" },
    { id: "size", label: "Size", width: "15%" },
  ];

  // Writes what a row shows in a column other than its name.
  function valueOf(row, column) {
    if (column === "type") return row.kind === "folder" ? "Folder" : "File";
    if (row.kind === "folder") return "-";
    return column === "size" ? paths.formatBytes(row.size) : paths.formatMoment(row.modified);
  }

  // Gives the key of a row to the clipboard, and reports a browser that refuses.
  function copyKey(row) {
    navigator.clipboard.writeText(row.path).catch(function (error) { drive.report("text not copied", error); });
  }

  // Draws the table: { bucket, rows, picks, onPicks(paths), onOpen(row), onDelete(row), onDetails(row), more, pending, onMore }.
  // A row is { path, name, kind: "folder" | "object", size, modified }; picks are the paths of the rows checked.
  return function ObjectTable(props) {
    var picks = props.picks;
    var all = props.rows.length > 0 && props.rows.every(function (row) { return picks.indexOf(row.path) !== -1; });

    // Checks or unchecks one row.
    function toggle(row) {
      props.onPicks(picks.indexOf(row.path) === -1 ? picks.concat(row.path) : picks.filter(function (pick) { return pick !== row.path; }));
    }

    // Draws the menu of a row. A press on an entry closes it.
    function menu(close, row) {
      var folder = row.kind === "folder";
      return create(files.Menu, {
        role: "menu", "aria-label": "Actions on " + row.name,
        onMouseDown: function (event) { event.stopPropagation(); }, onClick: function (event) { event.stopPropagation(); close(); },
      },
      create(files.OnNarrow, null,
        create(parts.MenuItem, { onClick: function () { props.onDetails(row); } }, "Details"),
        create(files.Divider, null)),
      folder
        ? create(parts.MenuItem, { onClick: function () { props.onOpen(row); } }, "Open")
        : create(parts.MenuItem, { onClick: function () { paths.download(props.bucket, row.path); } }, "Download"),
      create(parts.MenuItem, { onClick: function () { copyKey(row); } }, "Copy Key"),
      create(files.Divider, null),
      create(parts.MenuItem, { color: "danger", onClick: function () { props.onDelete(row); } }, "Delete"));
    }

    // Draws one row.
    function line(row) {
      var folder = row.kind === "folder";
      var picked = picks.indexOf(row.path) !== -1;
      return create(files.Line, {
        key: row.path, role: "row", "aria-selected": picked, "data-path": row.path, className: (picked ? "selected" : "") + (folder ? " opens" : ""),
        onClick: function () { if (folder) props.onOpen(row); else props.onPicks([row.path]); },
      },
      create(files.Check, { id: "unas-kit-s3-check-" + row.path, label: "Select " + row.name, checked: picked, onChange: function () { toggle(row); } }),
      create(files.Content, null, COLUMNS.map(function (column) {
        if (column.id !== "name") return create(files.Cell, { key: column.id, $width: column.width }, create(parts.Text, { isTruncated: true }, valueOf(row, column.id)));
        return create(files.Cell, { key: column.id, $width: column.width, title: row.name },
          folder ? create(files.FolderIcon, { variant: "fill", size: 20 }) : create(files.FileIcon, { size: 20 }),
          create(files.NameText, null, create(parts.Text, { isTruncated: true }, row.name)));
      })),
      create(files.MenuPlace, { onClick: function (event) { event.stopPropagation(); } },
        create(parts.RowMenu, { item: row, renderRowPopoverContent: menu, onClickRow: function () { props.onPicks([row.path]); } })));
    }

    return create("div", { "data-unas-kit": drive.id, role: "table", "aria-label": props.bucket },
      create(files.HeadRow, { role: "row" },
        create(files.Check, {
          id: "unas-kit-s3-check-all", label: "Select all", checked: all, mixed: picks.length > 0 && !all,
          onChange: function () { props.onPicks(all ? [] : props.rows.map(function (row) { return row.path; })); },
        }),
        create(files.Content, null, COLUMNS.map(function (column) {
          return create(files.Cell, { key: column.id, $width: column.width, role: "columnheader" }, create(parts.Text, { weight: "bold", isTruncated: true }, column.label));
        }))),
      props.rows.map(line),
      props.more ? create(files.Header, null,
        create(parts.Button, { variant: "tertiary", size: "small", disabled: props.pending, onClick: props.onMore }, "Load More")) : null);
  };
});
