// Piece of the secrets page: the side panels of a folder, and of several secrets checked together.
// Address: /drive/secrets/<folder>/…, at the right of the table.
// Screen of Drive it follows: the side panel of a shared drive (pages/s3/ItemDetails.js).
// Draws: "Folder": the number of secrets and of folders it holds; "Selection": the number of secrets
// checked and "Delete Selected" in red.
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/SidePanels", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");

  // Draws the folder: { secrets, folders } as the texts the browser gives, a count or a word for what is not read yet.
  function Folder(props) {
    return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Properties, { valueColor: "secondary", properties: [
        { label: "Secrets", value: props.secrets }, { label: "Folders", value: props.folders },
      ] }));
  }

  // Draws the rows checked together: { count, onDelete() }.
  function Selection(props) {
    return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Properties, { valueColor: "secondary", properties: [{ label: "Secrets", value: String(props.count) }] }),
      create(parts.Actions, null,
        create(parts.ActionLink, { variant: "destructive", onClick: props.onDelete }, "Delete Selected")));
  }

  return { Folder: Folder, Selection: Selection };
});
