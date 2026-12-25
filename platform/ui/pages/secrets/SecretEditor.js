// Piece of the secrets page: what the side panel shows to create a secret, or to edit the value of one.
// Address: /drive/secrets, in the panel that slides in from the right.
// Screen of Drive it follows: the panel "Create LUN", /drive/iscsi/luns (source file of Drive: CreateLunPanel).
// Draws: one card with the name (read-only when the secret is edited) and, under it, the value field, which
// the secrets service draws in its frame at the same width; and, in the footer of the panel, "Cancel" and
// "Create" or "Save", which stays pale until the name is valid and the field holds a value.
// Drawn with: the panel card, the text field, the buttons and the footer of the side panel of Drive.
// Reads and writes nothing: pages/secrets/BrowserState.js holds the name typed and saves.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/SecretEditor", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/secrets/Paths");
  var ValueFrame = drive.use("pages/secrets/ValueFrame");
  var TAKEN = "A secret with this name already exists.";
  var HINT = "Use \"/\" to group names, for example k8s/app/token.";
  // The fields of the card, one under the other, as "Create LUN" spaces its own.
  var FIELDS = { display: "flex", flexDirection: "column", gap: "16px" };
  // The buttons of the footer, at its right, as those of "Create LUN".
  var BUTTONS = { display: "flex", justifyContent: "flex-end", gap: "8px" };

  // Says what is wrong with the name typed for a new secret: its rules, then that no secret has it yet; "" when it is fine.
  function nameProblemOf(props) {
    var problem = paths.problemOf(props.panel.name);
    if (problem) return problem;
    return props.names.indexOf(props.panel.name) !== -1 ? TAKEN : "";
  }

  // Draws the editor: { panel: { mode, name, saving }, names, frame, frameRef, canSave, onName(name), onSave(), onCancel() }.
  // names are the secrets of the vault, which a new one must not be named after.
  return function SecretEditor(props) {
    var creating = props.panel.mode === "create";
    var typed = Boolean(props.panel.name);
    var problem = creating ? nameProblemOf(props) : "";
    var fieldShown = props.frame && props.frame.mode === (creating ? "compose" : "edit");
    return create("div", { "data-unas-kit": drive.id },
      create(parts.Card, null, create("div", { style: FIELDS },
        create(parts.Input, {
          label: "Name*", value: props.panel.name, isDisabled: !creating, disabled: !creating,
          isInvalid: typed && Boolean(problem), helpMessage: typed && problem ? problem : (creating ? HINT : ""),
          onChange: props.onName,
        }),
        fieldShown ? create(ValueFrame, { frame: props.frame, frameRef: props.frameRef }) : create(parts.Loading, null))),
      create(parts.SidePanel.Footer, null, create("footer", { style: BUTTONS },
        create(parts.Button, { variant: "tertiary", disabled: props.panel.saving, onClick: props.onCancel }, "Cancel"),
        create(parts.Button, { variant: "primary", disabled: !props.canSave, onClick: props.onSave },
          props.panel.saving ? create(parts.Loading, null) : (creating ? "Create" : "Save")))));
  };
});
