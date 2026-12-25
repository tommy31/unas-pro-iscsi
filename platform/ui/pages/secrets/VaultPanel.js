// Piece of the secrets page: the group "Vault" of the left column, with the state of the vault and its version.
// Address: /drive/secrets, at the left of the page.
// Screen of Drive it follows: the groups of the column of the iSCSI screen (pages/s3/Layout.js).
// Draws: a group that folds, the status ball and the name of the state, the version when the API gives
// one, "Refresh", as the group "S3 Server" of the list of the buckets, and "Download Backup" while the vault runs.
// Drawn with: the group of the column, the status ball, the text and the link of Drive.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/VaultPanel", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var states = drive.use("pages/secrets/VaultStates");

  // Draws the group of the vault: { state, version, onRefresh(), onBackup() }; onBackup is null when no backup can be made.
  return function VaultPanel(props) {
    var known = states.STATES[props.state];
    return create(layout.Group, { header: "Vault" },
      create(layout.Row, null,
        create(parts.StatusBall, { variant: known.ball }),
        create(parts.Text, { size: "medium", isTruncated: true }, known.name)),
      props.version ? create(parts.Text, { variant: "body-secondary" }, "Version " + props.version) : null,
      create(layout.Links, null,
        create(parts.Link, { fontSize: "medium", onClick: props.onRefresh }, "Refresh"),
        props.onBackup ? create(parts.Link, { fontSize: "medium", onClick: props.onBackup }, "Download Backup") : null));
  };
});
