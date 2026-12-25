// Piece of the S3 page: the side panel of an open bucket while rows are checked.
// Address: /drive/s3/<bucket>/<folder>/…, at the right of the table.
// Screen of Drive it follows: the side panel of a file or of a folder checked in a shared drive.
// Draws: for one row, a card with its key (and a copy button), its type, its size and its date, or
// for a folder what it holds once measured, then its actions, one link per line ("Download" and
// "Copy Key", or "Open") and "Delete" in red; for several rows, their number and "Delete Selected".
// S3 cannot rename: the name is the title of the panel, never a field.
// Drawn with: the card of the side panel, the property list and the action link of Drive.
// Reads: the size of a checked folder (pages/s3/Usage.js). Deletes through pages/s3/DeleteSelected.js.
kit.define("pages/s3/ItemDetails", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var usage = drive.use("pages/s3/Usage");
  var files = drive.use("pages/s3/FilesParts");
  var removal = drive.use("pages/s3/DeleteSelected");
  var CopyButton = drive.use("pages/s3/CopyButton");

  // Gives a text to the clipboard, and reports a browser that refuses.
  function copy(text) {
    navigator.clipboard.writeText(text).catch(function (error) { drive.report("text not copied", error); });
  }

  // Returns the first line of a row: its key, which can be copied.
  function keyLine(row) {
    return { label: "Key", value: create(files.Value, null, row.path, create(CopyButton, { what: "Key", text: row.path })) };
  }

  // Draws the card of a checked folder: { bucket, row, version, onOpen(row), onChanged(notice) }.
  function Folder(props) {
    var row = props.row;
    var measured = drive.useLoad(function () { return usage.measure(props.bucket, row.path); }, props.bucket + "|" + row.path + "|" + props.version);
    // Writes one part of the measure, or where it stands.
    function part(which) {
      if (measured.failed) return "Not measured";
      return measured.value ? usage.write(measured.value, which) : "Calculating\u2026";
    }
    return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Properties, { valueColor: "secondary", properties: [
        keyLine(row), { label: "Type", value: "Folder" },
        { label: "Content", value: part("objects") + (measured.value ? (measured.value.objects === 1 ? " Object" : " Objects") : "") },
        { label: "Size", value: part("bytes") },
      ] }),
      create(parts.Actions, null,
        create(parts.ActionLink, { onClick: function () { props.onOpen(row); } }, "Open"),
        create(removal.Link, { bucket: props.bucket, picks: [row.path], text: "Delete", onChanged: props.onChanged })));
  }

  // Draws the card of a checked object: { bucket, row, onChanged(notice) }.
  function ObjectCard(props) {
    var row = props.row;
    return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Properties, { valueColor: "secondary", properties: [
        keyLine(row), { label: "Type", value: "File" }, { label: "Size", value: paths.formatBytes(row.size) },
        { label: "Last Modified", value: paths.formatMoment(row.modified) },
      ] }),
      create(parts.Actions, null,
        create(parts.ActionLink, { onClick: function () { paths.download(props.bucket, row.path); } }, "Download"),
        create(parts.ActionLink, { onClick: function () { copy(row.path); } }, "Copy Key"),
        create(removal.Link, { bucket: props.bucket, picks: [row.path], text: "Delete", onChanged: props.onChanged })));
  }

  // Draws the panel: { bucket, rows, version, onOpen(row), onChanged(notice) }. rows are the rows checked, one at least.
  return function ItemDetails(props) {
    var rows = props.rows;
    if (rows.length === 1) {
      return create(rows[0].kind === "folder" ? Folder : ObjectCard, {
        key: rows[0].path, bucket: props.bucket, row: rows[0], version: props.version, onOpen: props.onOpen, onChanged: props.onChanged,
      });
    }
    var folders = rows.filter(function (row) { return row.kind === "folder"; }).length;
    return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Properties, { valueColor: "secondary", properties: [
        { label: "Folders", value: String(folders) }, { label: "Objects", value: String(rows.length - folders) },
      ] }),
      create(parts.Actions, null,
        create(removal.Link, { bucket: props.bucket, picks: rows.map(function (row) { return row.path; }), text: "Delete Selected", onChanged: props.onChanged })));
  };
});
