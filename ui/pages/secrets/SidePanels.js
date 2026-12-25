// Piece of the secrets page: the side panels of the vault when nothing is checked, and of several secrets checked together.
// Address: /drive/secrets, at the right of the table.
// Screen of Drive it follows: the side panel of a shared drive (pages/s3/ItemDetails.js).
// Draws: "Count": the number of secrets of the vault; "Selection": the number of secrets checked and
// "Delete Selected" in red.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/SidePanels", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");

  // Draws the count of the vault: { secrets }, the number as text, or the word for what is not read yet.
  function Count(props) {
    return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Properties, { valueColor: "secondary", properties: [{ label: "Secrets", value: props.secrets }] }));
  }

  // Draws the rows checked together: { count, onDelete() }.
  function Selection(props) {
    return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Properties, { valueColor: "secondary", properties: [{ label: "Secrets", value: String(props.count) }] }),
      create(parts.Actions, null,
        create(parts.ActionLink, { variant: "destructive", onClick: props.onDelete }, "Delete Selected")));
  }

  return { Count: Count, Selection: Selection };
});
