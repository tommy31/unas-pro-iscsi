// Piece of the secrets page: the vault laid out as the iSCSI screen of Drive, with its flat list of secrets.
// Address: /drive/secrets.
// Screen of Drive it follows: iSCSI, /drive/iscsi/luns (pages/s3/Layout.js), as the list of the buckets does.
// Draws: on the left the search, "Create Secret", the group "Vault" and "Clear Filters"; beside them the
// notices and the table of the secrets (pages/secrets/SecretTable.js). A row opens the side panel of Drive,
// which slides in from the right as the panel of a LUN does: the secret (pages/secrets/SecretDetails.js),
// or the editor that creates or edits one (pages/secrets/SecretEditor.js). When the vault does not run,
// the same column stays, with one sentence in the place of the table; when it is locked, the sentence comes
// with the field that takes its backup file (pages/secrets/VaultRestore.js).
// Reads and writes through pages/secrets/BrowserState.js.
// Used by: pages/secrets/SecretsPage.js.
kit.define("pages/secrets/SecretsBrowser", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var states = drive.use("pages/secrets/VaultStates");
  var browser = drive.use("pages/secrets/BrowserState");
  var SecretTable = drive.use("pages/secrets/SecretTable");
  var SecretDetails = drive.use("pages/secrets/SecretDetails");
  var SecretEditor = drive.use("pages/secrets/SecretEditor");
  var VaultPanel = drive.use("pages/secrets/VaultPanel");
  var VaultRestore = drive.use("pages/secrets/VaultRestore");
  var TITLES = { create: "Create Secret", edit: "Edit Secret" };

  // Writes the title of the side panel: the editor shown, or the secret open.
  function titleOf(m) {
    return m.panel ? TITLES[m.panel.mode] : m.selected;
  }

  // Draws the column: the search, "Create Secret", the group of the vault and "Clear Filters".
  function column(m) {
    return [
      create("div", { key: "search" },
        create(parts.Search, { "aria-label": "Search secrets", placeholder: "Search", value: m.search, onChange: m.setSearch })),
      create(parts.Button, { key: "create", variant: "secondary", Icon: parts.icons.add, disabled: !m.running, onClick: m.actions.openCreate }, "Create Secret"),
      create(layout.Groups, { key: "groups" },
        create(VaultPanel, { state: m.status.state, version: m.status.version, onRefresh: m.actions.refresh, onBackup: m.running ? m.actions.backup : null })),
      create(layout.Padded, { key: "clear" },
        create(parts.Link, { isDisabled: !m.search, fontSize: "medium", onClick: m.actions.clearSearch }, "Clear Filters")),
      create(layout.Origin, { key: "origin" }, create(parts.Text, { variant: "body-secondary" }, "Added by unas-pro-kit, not by Ubiquiti.")),
    ];
  }

  // Draws what the content shows: the sentence of the vault, the table, or why there is no row to show.
  function content(m) {
    var known = states.STATES[m.status.state];
    if (m.locked) return create(VaultRestore, { text: known.text, restore: m.restore, frameRef: m.frameRef, onRestore: m.actions.restore });
    if (!m.running) return create(layout.Notice, { title: "Vault " + known.name }, create(parts.Text, { variant: "body-primary" }, known.text));
    if (m.listed.failed) return create(parts.Alert, { type: "danger", text: "The secrets are not listed: " + m.listed.failed });
    if (!m.listed.value) return create(parts.Loading, null);
    if (!m.rows.length) return create(layout.Notice, { title: "No Secrets Created" },
      create(parts.Text, { variant: "body-primary" }, "A secret is a name and a value kept in the vault. ",
        create(parts.Link, { onClick: m.actions.openCreate }, "Create a secret"), " to store one."));
    if (!m.shown.length) return create(layout.Notice, { title: "No Secrets Found" },
      create(parts.Text, { variant: "body-primary" }, "No secret has \"" + m.search.trim() + "\" in its name. ",
        create(parts.Link, { onClick: m.actions.clearSearch }, "Clear the filters"), "."));
    return create(SecretTable, { rows: m.shown, selected: m.selected, onOpen: m.actions.open });
  }

  // Draws what the side panel holds: the editor, the secret open, or nothing while the panel is away.
  function side(m) {
    if (m.panel) return create(SecretEditor, {
      panel: m.panel, names: m.names, frame: m.frame, frameRef: m.frameRef, canSave: m.canSave,
      onName: m.actions.setName, onSave: m.actions.save, onCancel: m.actions.cancel,
    });
    if (m.selected) return create(SecretDetails, {
      key: m.selected, name: m.selected, version: m.version, viewing: m.viewing, frameRef: m.frameRef,
      onShow: function () { m.actions.showValue(m.selected); },
      onEdit: function () { m.actions.openEdit(m.selected); },
      onDeleted: function () { m.actions.removed(m.selected); },
      onFailed: m.actions.fail,
    });
    return null;
  }

  // Draws the page: { status, onRefresh() }. The side panel stays in the page, as Drive keeps the panel of a LUN: it is only in or out.
  return function SecretsBrowser(props) {
    var m = browser.useBrowserState(props);
    return create(layout.Layout, { file: drive.id, left: column(m), right: [
      create(parts.SidePanel, { key: "panel", in: Boolean(m.panel) || Boolean(m.selected), onClose: m.actions.close, header: titleOf(m) }, side(m)),
      m.notice ? create(parts.Alert, { key: "notice", type: m.notice.type, text: m.notice.text }) : null,
      m.listed.value && m.listed.value.truncated ? create(parts.Alert, { key: "truncated", type: "warning", text: "Only the first 500 secrets are listed." }) : null,
      create(React.Fragment, { key: "content" }, content(m)),
    ] });
  };
});
