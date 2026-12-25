// Piece of the secrets page: the table of what a folder of the vault holds.
// Address: /drive/secrets/<folder>/…
// Screen of Drive it follows: the table of a shared drive (pages/s3/ObjectTable.js, pages/s3/FilesParts.js).
// Draws: the head with the box that checks every secret, then one row per folder and per secret: the
// box (a secret only), the icon and the name (with the label of the Kubernetes folder), the version,
// the last change, and the button that opens its menu. A press on a folder enters it; a press on a
// secret checks it alone. The menu of a secret: "Details" on a narrow window, "View", "Copy Path", and
// "Delete" in red; a folder: "Open" and "Copy Path".
// Drawn with: the lines of the table of Drive, its row menu and the entries of its menus, its text and its icons.
// Reads and writes nothing: pages/secrets/SecretsBrowser.js gives the rows and takes what is asked.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/SecretTable", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var files = drive.use("pages/s3/FilesParts");
  var paths = drive.use("pages/secrets/Paths");
  var SecretIcon = drive.use("pages/secrets/SecretIcon");
  var styled = parts.styled;
  // Returns the rule that reads a colour of the theme of Drive.
  function token(name) {
    return function (props) { return props.theme.designToken(name); };
  }
  // The key of a secret, drawn in the neutral icon colour of Drive, like its file icon.
  var KeyIcon = styled(SecretIcon).withConfig({ displayName: "UnasKitSecretsKeyIcon" })(["color:", ";flex-shrink:0;"], token("color-text-3"));
  // The line of a name: its text and, for the Kubernetes folder, its tag, centred on the same line.
  var NameLine = styled.div.withConfig({ displayName: "UnasKitSecretsNameLine" })(["display:flex;align-items:center;min-width:0;margin-left:var(--spacing-small,8px);"]);
  // The tag Drive draws beside a name: a small pill of the neutral grey of the theme.
  var Tag = styled.span.withConfig({ displayName: "UnasKitSecretsTag" })(
    ["flex-shrink:0;margin-left:8px;padding:2px 6px;border-radius:4px;font-size:11px;line-height:14px;white-space:nowrap;background:", ";color:", ";"],
    token("color-neutral-02"), token("color-text-2"));
  var COLUMNS = [
    { id: "name", label: "Name", width: "50%" },
    { id: "version", label: "Version", width: "16%" },
    { id: "updated", label: "Last Modified", width: "26%" },
  ];

  // Writes what a row shows in a column other than its name: a folder has no version and no date.
  function valueOf(row, column) {
    if (row.kind === "folder") return "-";
    return column === "version" ? String(row.version) : paths.formatMoment(row.updated);
  }

  // Gives a path to the clipboard, and reports a browser that refuses.
  function copy(text) {
    navigator.clipboard.writeText(text).catch(function (error) { drive.report("text not copied", error); });
  }

  // Draws the menu of a row. A press on an entry closes it; a press on the menu itself does not reach the row.
  function menuOf(props, row, close) {
    var folder = row.kind === "folder";
    return create(files.Menu, {
      role: "menu", "aria-label": "Actions on " + row.name,
      onMouseDown: function (event) { event.stopPropagation(); }, onClick: function (event) { event.stopPropagation(); close(); },
    },
    folder ? null : create(files.OnNarrow, null,
      create(parts.MenuItem, { onClick: function () { props.onDetails(row); } }, "Details"),
      create(files.Divider, null)),
    folder
      ? create(parts.MenuItem, { onClick: function () { props.onOpen(row); } }, "Open")
      : create(parts.MenuItem, { onClick: function () { props.onView(row); } }, "View"),
    create(parts.MenuItem, { onClick: function () { copy(row.path); } }, "Copy Path"),
    folder ? null : create(files.Divider, null),
    folder ? null : create(parts.MenuItem, { color: "danger", onClick: function () { props.onDelete([row.path]); } }, "Delete"));
  }

  // Draws the box of a secret, which checks or unchecks it; a folder has no box, only the space of one.
  function boxOf(props, row, picked) {
    if (row.kind === "folder") return create("div", { style: { width: "32px", flexShrink: 0 } });
    return create(files.Check, {
      id: "unas-kit-secret-check-" + row.path, label: "Select " + row.name, checked: picked,
      onChange: function () {
        props.onPicks(picked ? props.picks.filter(function (pick) { return pick !== row.path; }) : props.picks.concat(row.path));
      },
    });
  }

  // Draws the name of a row: its icon, its name, and the label of the folder Kubernetes reads.
  function nameOf(row) {
    var folder = row.kind === "folder";
    return create(files.Cell, { key: "name", $width: COLUMNS[0].width, title: row.name },
      folder ? create(files.FolderIcon, { variant: "fill", size: 20 }) : create(KeyIcon, { baseclassname: "", width: 20, height: 20 }),
      create(NameLine, null, create(parts.Text, { isTruncated: true }, row.name), row.note ? create(Tag, null, row.note) : null));
  }

  // Draws one row: a press on a folder enters it, a press on a secret checks it alone.
  function lineOf(props, row) {
    var folder = row.kind === "folder";
    var picked = props.picks.indexOf(row.path) !== -1;
    return create(files.Line, {
      key: row.path, role: "row", "aria-selected": picked, "data-path": row.path, className: (picked ? "selected" : "") + (folder ? " opens" : ""),
      onClick: function () { if (folder) props.onOpen(row); else props.onPicks([row.path]); },
    },
    boxOf(props, row, picked),
    create(files.Content, null, nameOf(row), COLUMNS.slice(1).map(function (column) {
      return create(files.Cell, { key: column.id, $width: column.width }, create(parts.Text, { isTruncated: true }, valueOf(row, column.id)));
    })),
    create(files.MenuPlace, { onClick: function (event) { event.stopPropagation(); } },
      create(parts.RowMenu, {
        item: row, renderRowPopoverContent: function (close, item) { return menuOf(props, item, close); },
        onClickRow: function () { props.onPicks([row.path]); },
      })));
  }

  // Tells whether a secret is among the paths checked.
  function checkedIn(picks) {
    return function (row) { return picks.indexOf(row.path) !== -1; };
  }

  // Draws the table: { rows, picks, onPicks(paths), onOpen(row), onView(row), onDetails(row), onDelete(paths) }.
  return function SecretTable(props) {
    var secrets = props.rows.filter(function (row) { return row.kind === "secret"; });
    var all = secrets.length > 0 && secrets.every(checkedIn(props.picks));
    return create("div", { "data-unas-kit": drive.id, role: "table", "aria-label": "Secrets" },
      create(files.HeadRow, { role: "row" },
        secrets.length
          ? create(files.Check, {
            id: "unas-kit-secret-check-all", label: "Select all", checked: all, mixed: props.picks.length > 0 && !all,
            onChange: function () { props.onPicks(all ? [] : secrets.map(function (row) { return row.path; })); },
          })
          : create("div", { style: { width: "32px", flexShrink: 0 } }),
        create(files.Content, null, COLUMNS.map(function (column) {
          return create(files.Cell, { key: column.id, $width: column.width, role: "columnheader" }, create(parts.Text, { weight: "bold", isTruncated: true }, column.label));
        }))),
      props.rows.map(function (row) { return lineOf(props, row); }));
  };
});
