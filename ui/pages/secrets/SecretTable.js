// Piece of the secrets page: the table of the secrets of the vault.
// Address: /drive/secrets.
// Screen of Drive it follows: the table of a shared drive (pages/s3/ObjectTable.js, pages/s3/FilesParts.js).
// Draws: the head with the box that checks every secret, then one row per secret: the box, the key icon
// and the name, the version, the last change, and the button that opens its menu: "Details" on a narrow
// window, "View", "Copy Name", and "Delete" in red. A press on a row checks it alone.
// Drawn with: the lines of the table of Drive, its row menu and the entries of its menus, its text and its icon.
// Reads and writes nothing: pages/secrets/SecretsBrowser.js gives the rows and takes what is asked.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/SecretTable", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var files = drive.use("pages/s3/FilesParts");
  var paths = drive.use("pages/secrets/Paths");
  var SecretIcon = drive.use("pages/secrets/SecretIcon");
  var styled = parts.styled;
  var COLUMNS = [
    { id: "name", label: "Name", width: "50%" },
    { id: "version", label: "Version", width: "16%" },
    { id: "updated", label: "Last Modified", width: "26%" },
  ];

  // Returns the rule that reads a colour of the theme of Drive.
  function token(name) {
    return function (props) { return props.theme.designToken(name); };
  }
  // The key of a secret, drawn in the neutral icon colour of Drive, like the file icons of its table.
  var KeyIcon = styled(SecretIcon).withConfig({ displayName: "UnasKitSecretsKeyIcon" })(["color:", ";flex-shrink:0;"], token("color-text-3"));
  // The line of a name: the key and its name, centred on one line.
  var NameLine = styled.div.withConfig({ displayName: "UnasKitSecretsNameLine" })(["display:flex;align-items:center;min-width:0;"]);

  // Writes what a row shows in a column other than its name.
  function valueOf(row, column) {
    return column === "version" ? String(row.version) : paths.formatMoment(row.updated);
  }

  // Gives a name to the clipboard, and reports a browser that refuses.
  function copy(text) {
    navigator.clipboard.writeText(text).catch(function (error) { drive.report("text not copied", error); });
  }

  // Draws the menu of a row. A press on an entry closes it; a press on the menu itself does not reach the row.
  function menuOf(props, row, close) {
    return create(files.Menu, {
      role: "menu", "aria-label": "Actions on " + row.name,
      onMouseDown: function (event) { event.stopPropagation(); }, onClick: function (event) { event.stopPropagation(); close(); },
    },
    create(files.OnNarrow, null,
      create(parts.MenuItem, { onClick: function () { props.onDetails(row); } }, "Details"),
      create(files.Divider, null)),
    create(parts.MenuItem, { onClick: function () { props.onView(row); } }, "View"),
    create(parts.MenuItem, { onClick: function () { copy(row.name); } }, "Copy Name"),
    create(files.Divider, null),
    create(parts.MenuItem, { color: "danger", onClick: function () { props.onDelete([row.name]); } }, "Delete"));
  }

  // Draws the box of a row, which checks or unchecks it.
  function boxOf(props, row, picked) {
    return create(files.Check, {
      id: "unas-kit-secret-check-" + row.name, label: "Select " + row.name, checked: picked,
      onChange: function () {
        props.onPicks(picked ? props.picks.filter(function (pick) { return pick !== row.name; }) : props.picks.concat(row.name));
      },
    });
  }

  // Draws the name of a row: its key icon and its name.
  function nameOf(row) {
    return create(files.Cell, { key: "name", $width: COLUMNS[0].width, title: row.name },
      create(KeyIcon, { baseclassname: "", width: 20, height: 20 }),
      create(NameLine, null, create(parts.Text, { isTruncated: true }, row.name)));
  }

  // Draws one row: a press on it checks the secret alone.
  function lineOf(props, row) {
    var picked = props.picks.indexOf(row.name) !== -1;
    return create(files.Line, {
      key: row.name, role: "row", "aria-selected": picked, "data-name": row.name, className: picked ? "selected" : "",
      onClick: function () { props.onPicks([row.name]); },
    },
    boxOf(props, row, picked),
    create(files.Content, null, nameOf(row), COLUMNS.slice(1).map(function (column) {
      return create(files.Cell, { key: column.id, $width: column.width }, create(parts.Text, { isTruncated: true }, valueOf(row, column.id)));
    })),
    create(files.MenuPlace, { onClick: function (event) { event.stopPropagation(); } },
      create(parts.RowMenu, {
        item: row, renderRowPopoverContent: function (close, item) { return menuOf(props, item, close); },
        onClickRow: function () { props.onPicks([row.name]); },
      })));
  }

  // Tells whether a secret is among the names checked.
  function checkedIn(picks) {
    return function (row) { return picks.indexOf(row.name) !== -1; };
  }

  // Draws the table: { rows, picks, onPicks(names), onView(row), onDetails(row), onDelete(names) }.
  return function SecretTable(props) {
    var all = props.rows.length > 0 && props.rows.every(checkedIn(props.picks));
    return create("div", { "data-unas-kit": drive.id, role: "table", "aria-label": "Secrets" },
      create(files.HeadRow, { role: "row" },
        create(files.Check, {
          id: "unas-kit-secret-check-all", label: "Select all", checked: all, mixed: props.picks.length > 0 && !all,
          onChange: function () { props.onPicks(all ? [] : props.rows.map(function (row) { return row.name; })); },
        }),
        create(files.Content, null, COLUMNS.map(function (column) {
          return create(files.Cell, { key: column.id, $width: column.width, role: "columnheader" }, create(parts.Text, { weight: "bold", isTruncated: true }, column.label));
        }))),
      props.rows.map(function (row) { return lineOf(props, row); }));
  };
});
