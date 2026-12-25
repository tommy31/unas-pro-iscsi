// Piece of the secrets page: what the content shows while the vault is locked, that is while its key is
// missing on the NAS: why, and the way to bring the key back from the backup file.
// Address: /drive/secrets, in the place of the table.
// Draws: the sentence of the locked vault, a card with the file field, which the secrets service draws in
// its frame (the page never reads the file), and "Restore", pale until a file is chosen. Once the file is
// sent, the card says that the NAS checks it.
// Drawn with: the notice of the content, the panel card, the button, the loader and the text of Drive.
// Reads and writes nothing: pages/secrets/BrowserState.js asks for the frame and sends the file.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/VaultRestore", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var ValueFrame = drive.use("pages/secrets/ValueFrame");
  var CHECKING = "The NAS checks the backup, then opens the vault. This takes up to a minute.";
  // The field and its button, one under the other, as the fields of a panel of Drive.
  var FIELDS = { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "16px", marginTop: "12px" };

  // Draws what the card holds: the wait after a file was sent, or the file field and its button.
  function body(props) {
    if (props.restore.waiting) return [
      create(parts.Loading, { key: "loading" }),
      create(parts.Text, { key: "text", variant: "body-secondary" }, CHECKING),
    ];
    return [
      props.restore.frame ? create(ValueFrame, { key: "field", frame: props.restore.frame, frameRef: props.frameRef }) : create(parts.Loading, { key: "loading" }),
      create(parts.Button, { key: "restore", variant: "primary", disabled: !props.restore.canSend, onClick: props.onRestore },
        props.restore.sending ? create(parts.Loading, null) : "Restore"),
    ];
  }

  // Draws the locked vault: { text, restore: { frame, canSend, sending, waiting }, frameRef, onRestore() }.
  return function VaultRestore(props) {
    return create(layout.Notice, { file: drive.id, title: "Vault Locked" },
      create(parts.Text, { variant: "body-primary" }, props.text),
      create(parts.Card, null, create("div", { style: FIELDS }, body(props))));
  };
});
