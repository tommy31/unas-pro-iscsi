// Piece of the secrets page: what the side panel shows of one secret, while its row is open.
// Address: /drive/secrets, in the panel that slides in from the right.
// Screen of Drive it follows: the panel of a LUN, /drive/iscsi/luns/<id> (source file of Drive: EditLunPanel).
// Draws: a card with the name (and its copy button), the version, the creation and the last change, the
// value (a link "Show", then the frame of the secrets service) and the link "Edit"; a card "Versions" with
// each version and its date; and a card with "Delete Secret" in red (pages/secrets/Removal.js).
// Drawn with: the panel card, the property list and the link of Drive.
// Reads: POST describe {name}: the versions, never a value.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/SecretDetails", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var files = drive.use("pages/s3/FilesParts");
  var paths = drive.use("pages/secrets/Paths");
  var api = drive.use("pages/secrets/SecretsApi");
  var ValueFrame = drive.use("pages/secrets/ValueFrame");
  var Removal = drive.use("pages/secrets/Removal");
  var CopyButton = drive.use("pages/s3/CopyButton");
  // The cards of the panel, one under the other, as the panel of a LUN spaces its own.
  var STACK = { display: "flex", flexDirection: "column", gap: "16px" };
  // The place of the line the frame draws, as far under the last line as the lines are from each other.
  var VALUE = { marginTop: "8px" };
  // The place of a link under the lines of a card, as "Create Host Group" in the panel of a LUN.
  var ACTION = { marginTop: "6px" };

  // Writes the lines of the secret: its name, which can be copied, its version and its dates; and the
  // line of its value with the link that asks for it, until the frame of the service shows that line itself.
  function linesOf(props, info) {
    var lines = [
      { label: "Name", value: create(files.Value, null, props.name, create(CopyButton, { what: "Name", text: props.name })) },
      { label: "Version", value: String(info.version) },
      { label: "Created", value: paths.formatMoment(info.created) },
      { label: "Updated", value: paths.formatMoment(info.updated) },
    ];
    if (!props.viewing) lines.push({ label: "Value", value: create(parts.Link, { onClick: props.onShow }, "Show") });
    return lines;
  }

  // Writes one line for each version of the secret, with its date and what became of it.
  function versionLines(info) {
    return info.versions.map(function (version) {
      var state = version.destroyed ? " destroyed" : (version.deleted ? " deleted" : "");
      return { label: "Version " + version.version, value: paths.formatMoment(version.created) + state };
    });
  }

  // Draws the panel of the secret: { name, version, viewing, frameRef, onShow(), onEdit(), onDeleted(), onFailed(error) }.
  // version changes when the vault changed, so the panel reads the secret again.
  return function SecretDetails(props) {
    var read = drive.useLoad(function () { return api.send("POST", "describe", { name: props.name }); }, props.name + "|" + props.version);
    React.useEffect(function () {
      if (read.failed) drive.report("secret not read", new Error(read.failed));
    }, [read.failed]);
    if (read.failed) return create("div", { "data-unas-kit": drive.id }, create(parts.Alert, { type: "warning", text: "The secret is not read: " + read.failed }));
    if (!read.value) return create("div", { "data-unas-kit": drive.id }, create(parts.Loading, null));
    var info = read.value;
    return create("div", { "data-unas-kit": drive.id, style: STACK },
      create(parts.Card, null,
        create(parts.Properties, { valueColor: "secondary", properties: linesOf(props, info) }),
        props.viewing ? create("div", { style: VALUE }, create(ValueFrame, { frame: props.viewing, frameRef: props.frameRef })) : null,
        create("div", { style: ACTION }, create(parts.Link, { fontSize: "medium", onClick: props.onEdit }, "Edit"))),
      create(parts.Card, { header: "Versions", isCollapsible: true, defaultIsOpen: true },
        create(parts.Properties, { valueColor: "secondary", properties: versionLines(info) })),
      create(parts.Card, null, create(Removal, { name: props.name, onDeleted: props.onDeleted, onFailed: props.onFailed })));
  };
});
