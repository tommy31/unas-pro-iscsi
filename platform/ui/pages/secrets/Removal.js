// Piece of the secrets page: the deletion of the secret whose panel is open. "Delete Secret" opens a
// confirmation whose button waits five seconds, then deletes the secret once.
// Address: /drive/secrets, in the last card of the panel of a secret.
// Screen of Drive it follows: "Remove LUN" in the panel of a LUN (source file of Drive: EditLunPanel), as
// "Delete Bucket" does (pages/s3/BucketDetails.js).
// Draws: "Delete Secret" in red, and the confirmation it opens: the question, what goes, "Cancel" and "Delete".
// Drawn with: the removal dialog of Drive.
// Writes: POST delete {name}, once. Never a value.
// Used by: pages/secrets/SecretDetails.js.
kit.define("pages/secrets/Removal", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var api = drive.use("pages/secrets/SecretsApi");
  // How long the button that deletes waits before it can be pressed, in seconds.
  var WAIT = 5;

  // Draws the deletion: { name, onDeleted(), onFailed(error) }.
  return function Removal(props) {
    // Deletes the secret once, then tells the page that it is gone, or why it is not.
    function remove() {
      return api.send("POST", "delete", { name: props.name }).then(function () { props.onDeleted(); }, props.onFailed);
    }
    return create("div", { "data-unas-kit": drive.id }, create(parts.Countdown, {
      buttonText: "Delete Secret", buttonColor: "danger", countSeconds: WAIT, title: "Delete the secret \"" + props.name + "\"?",
      body: "It deletes the secret " + props.name + " and all its versions in the vault. This page cannot bring it back.",
      confirmText: "Delete", cancelText: "Cancel", onConfirm: remove, onCancel: function () {},
    }));
  };
});
