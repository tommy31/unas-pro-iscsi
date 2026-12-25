// Piece of the secrets page: the confirmation of a deletion. Its button waits five seconds, then deletes
// each path once, one after the other, and stops at the first that fails.
// Address: /drive/secrets/<folder>/…
// Screen of Drive it follows: the confirmation of the deletions of a shared drive (pages/s3/DeleteSelected.js).
// Draws: a dialog with the question and what it deletes, "Cancel", and "Delete" in red, which counts down.
// Writes: POST delete {path}, once per path. Never a value.
// Used by: pages/secrets/SecretsBrowser.js (the row menu, "Delete Secret", "Delete Selected").
kit.define("pages/secrets/Removal", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/secrets/Paths");
  var api = drive.use("pages/secrets/SecretsApi");
  // How long the button that deletes waits before it can be pressed, in seconds.
  var WAIT = 5;

  // Writes the question of the dialog, for one secret or for several.
  function titleOf(picks) {
    return picks.length === 1 ? "Delete \"" + paths.nameOf(picks[0]) + "\"?" : "Delete the " + picks.length + " secrets checked?";
  }

  // Writes what the dialog warns of: the secrets go with every version they hold.
  function bodyOf(picks) {
    if (picks.length === 1) return "It deletes the secret " + picks[0] + " and all its versions in the vault. This page cannot bring it back.";
    return "It deletes " + picks.length + " secrets and all their versions in the vault. This page cannot bring them back.";
  }

  // Deletes each path once, then tells how it went: a failure names the number of secrets already gone.
  function run(props) {
    var deleted = 0;
    return props.picks.reduce(function (chain, path) {
      return chain.then(function () { return api.send("POST", "delete", { path: path }); }).then(function () { deleted += 1; });
    }, Promise.resolve()).then(function () {
      props.onChanged({ type: "success", text: deleted + (deleted === 1 ? " secret deleted." : " secrets deleted.") });
    }, function (error) {
      props.onChanged({ type: "danger", text: "Not everything is deleted, " + deleted + " done: " + error.message });
    });
  }

  // Draws the confirmation: { picks, onChanged(notice), onClose() }.
  return function Removal(props) {
    var left = React.useState(WAIT);
    var busy = React.useState(false);
    React.useEffect(function () {
      if (!left[0]) return undefined;
      var timer = setTimeout(function () { left[1](left[0] - 1); }, 1000);
      return function () { clearTimeout(timer); };
    }, [left[0]]);
    // Deletes once, then closes the dialog.
    function confirm() {
      busy[1](true);
      run(props).then(props.onClose);
    }
    return create(parts.Modal, {
      isOpen: true, title: titleOf(props.picks), size: "small", onRequestClose: props.onClose,
      actions: [
        { text: "Cancel", variant: "tertiary", onClick: props.onClose },
        { text: left[0] ? "Delete (" + left[0] + ")" : "Delete", variant: "primary", color: "danger", disabled: Boolean(left[0]) || busy[0], onClick: confirm },
      ],
    }, create("div", { "data-unas-kit": drive.id }, create(parts.Text, { variant: "body-secondary" }, bodyOf(props.picks))));
  };
});
