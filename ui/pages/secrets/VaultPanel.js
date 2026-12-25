// Piece of the secrets page: the block "Vault" of the left column, with the state of the vault and its version.
// Address: /drive/secrets, at the left of the page.
// Screen of Drive it follows: the groups of the column of a shared drive (pages/s3/Layout.js).
// Draws: a card that folds, the status ball and the name of the state, then the version when the API gives one.
// Drawn with: the group card, the status ball and the text of Drive.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/VaultPanel", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var states = drive.use("pages/secrets/VaultStates");

  // Draws the block of the vault: { state, version }.
  return function VaultPanel(props) {
    var known = states.STATES[props.state];
    return create(parts.GroupCard, { header: "Vault", defaultIsOpen: true },
      create(layout.Row, null, create(parts.StatusBall, { variant: known.ball, size: "small" }), create(parts.Text, { variant: "body-primary" }, known.name)),
      props.version ? create(parts.Text, { variant: "body-secondary" }, "Version " + props.version) : null);
  };
});
