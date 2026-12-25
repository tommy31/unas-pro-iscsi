// Piece of the secrets page: the side panel of one secret, while it is the only row checked.
// Address: /drive/secrets/<folder>/…, at the right of the table.
// Screen of Drive it follows: the side panel of a file checked in a shared drive (pages/s3/ItemDetails.js).
// Draws: a card with the path (and its copy button), the version, the creation and the last change, and
// the names of its keys; the values, in their frame, or the button "Show values"; "Edit" and "Delete Secret"
// in red; a card "Versions" with each version and its date.
// Reads: POST describe {path}: the keys and the versions, never a value.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/SecretDetails", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var files = drive.use("pages/s3/FilesParts");
  var paths = drive.use("pages/secrets/Paths");
  var api = drive.use("pages/secrets/SecretsApi");
  var ValueFrame = drive.use("pages/secrets/ValueFrame");
  var CopyButton = drive.use("pages/s3/CopyButton");

  // Writes the lines of the secret: its path, which can be copied, its version, its dates and its key names.
  function linesOf(path, info) {
    return [
      { label: "Path", value: create(files.Value, null, path, create(CopyButton, { what: "Path", text: path })) },
      { label: "Version", value: String(info.version) },
      { label: "Created", value: paths.formatMoment(info.created) },
      { label: "Updated", value: paths.formatMoment(info.updated) },
      { label: "Keys", value: info.keys.length ? info.keys.join(", ") : "No key" },
    ];
  }

  // Writes one line for each version of the secret, with its date and what became of it.
  function versionLines(info) {
    return info.versions.map(function (version) {
      var state = version.destroyed ? " destroyed" : (version.deleted ? " deleted" : "");
      return { label: "Version " + version.version, value: paths.formatMoment(version.created) + state };
    });
  }

  // Draws the values: the frame of the view when it is on the page, or the button that asks for one.
  function valuesOf(props) {
    if (props.viewing) return create(ValueFrame, { frame: props.viewing, frameRef: props.frameRef });
    return create(parts.Button, { variant: "secondary", size: "small", onClick: props.onShow }, "Show values");
  }

  // Draws the panel of the secret: { path, version, viewing, frameRef, onShow(), onEdit(), onRemove() }.
  // version changes when the vault changed, so the panel reads the secret again.
  return function SecretDetails(props) {
    var read = drive.useLoad(function () { return api.send("POST", "describe", { path: props.path }); }, props.path + "|" + props.version);
    React.useEffect(function () {
      if (read.failed) drive.report("secret not read", new Error(read.failed));
    }, [read.failed]);
    if (read.failed) return create(parts.SidebarCard, { "data-unas-kit": drive.id }, create(parts.Alert, { type: "warning", text: "The secret is not read: " + read.failed }));
    if (!read.value) return create(parts.SidebarCard, { "data-unas-kit": drive.id }, create(parts.Loading, null));
    var info = read.value;
    return create(React.Fragment, null,
      create(parts.SidebarCard, { "data-unas-kit": drive.id },
        create(parts.Properties, { valueColor: "secondary", properties: linesOf(props.path, info) }),
        valuesOf(props),
        create(parts.Actions, null,
          create(parts.ActionLink, { onClick: props.onEdit }, "Edit"),
          create(parts.ActionLink, { variant: "destructive", onClick: props.onRemove }, "Delete Secret"))),
      create(parts.SidebarCard, { header: "Versions", isCollapsible: true, defaultIsOpen: true },
        create(parts.Properties, { valueColor: "secondary", properties: versionLines(info) })));
  };
});
