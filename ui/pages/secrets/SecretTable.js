// Piece of the secrets page: the table of the secrets of the vault.
// Address: /drive/secrets.
// Screen of Drive it follows: the table of the LUNs, /drive/iscsi/luns (as pages/s3/BucketList.js does).
// Draws: one row per secret: the key icon where the table of the LUNs has its status ball, the name, the
// version and the last change. A press on a row opens its secret, and the row of the secret open is marked.
// Drawn with: the table of Drive, its text, and the key of the page in the neutral colour of an icon.
// Reads and writes nothing: pages/secrets/SecretsBrowser.js gives the rows and takes the secret to open.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/SecretTable", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var paths = drive.use("pages/secrets/Paths");
  var SecretIcon = drive.use("pages/secrets/SecretIcon");
  // The key of a secret, drawn in the neutral icon colour of Drive.
  var KeyIcon = parts.styled(SecretIcon).withConfig({ displayName: "UnasKitSecretsKeyIcon" })(
    ["color:", ";flex-shrink:0;"], function (props) { return props.theme.designToken("color-text-3"); });
  var COLUMNS = [
    { id: "icon", growthFactor: 0, renderLabel: function () { return ""; }, renderCell: function () { return create(layout.Centered, null, create(KeyIcon, { baseclassname: "", width: 20, height: 20 })); } },
    { id: "name", growthFactor: 4, renderLabel: function () { return "Name"; }, renderCell: function (row) { return create(parts.Text, { isTruncated: true }, row.name); } },
    { id: "version", growthFactor: 1, renderLabel: function () { return "Version"; }, renderCell: function (row) { return String(row.version); } },
    { id: "updated", growthFactor: 2, renderLabel: function () { return "Last Modified"; }, renderCell: function (row) { return paths.formatMoment(row.updated); } },
  ];

  // Draws the table: { rows, selected, onOpen(name) }, where selected is the name of the secret open, or "".
  return function SecretTable(props) {
    return create("div", { "data-unas-kit": drive.id },
      create(parts.Table, {
        idField: "name", disableColumnFilters: true, selectedIds: props.selected ? [props.selected] : [],
        columns: COLUMNS, items: props.rows, onRowClick: function (row) { props.onOpen(row.name); },
      }));
  };
});
