// Piece of the secrets page: an open folder of the vault, laid out as a shared drive of Drive.
// Address: /drive/secrets/<folder>/…
// Screen of Drive it follows: a shared drive, /drive/shared-drives/<drive> (pages/s3/BucketBrowser.js).
// Draws: on the left the search, "New Secret" and the block "Vault"; in the middle the path, the notices,
// the line about the Kubernetes folder, and the table of the folder (pages/secrets/SecretTable.js); on the
// right the side panel: the editor of a secret, the secret checked alone (pages/secrets/SecretDetails.js),
// the secrets checked together or the folder (pages/secrets/SidePanels.js). When the vault does not run,
// the same columns stay, with one sentence in the middle.
// Reads and writes through pages/secrets/BrowserState.js; the dialogs are pages/s3/NameDialog.js and
// pages/secrets/Removal.js.
// Used by: pages/secrets/SecretsPage.js.
kit.define("pages/secrets/SecretsBrowser", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var files = drive.use("pages/s3/FilesParts");
  var NameDialog = drive.use("pages/s3/NameDialog");
  var paths = drive.use("pages/secrets/Paths");
  var states = drive.use("pages/secrets/VaultStates");
  var browser = drive.use("pages/secrets/BrowserState");
  var ValueFrame = drive.use("pages/secrets/ValueFrame");
  var SecretTable = drive.use("pages/secrets/SecretTable");
  var SecretDetails = drive.use("pages/secrets/SecretDetails");
  var VaultPanel = drive.use("pages/secrets/VaultPanel");
  var sides = drive.use("pages/secrets/SidePanels");
  var Removal = drive.use("pages/secrets/Removal");
  var KUBERNETES_NOTE = "External Secrets in the cluster can read every secret of this folder.";

  // Tells whether a folder is the Kubernetes folder or one inside it.
  function insideKubernetes(folder, kubernetesFolder) {
    return Boolean(kubernetesFolder) && folder.indexOf(kubernetesFolder + "/") === 0;
  }

  // Writes the title of the side panel: the secret or the folder shown, or the number of rows checked.
  function titleOf(m) {
    if (m.editing) return paths.nameOf(m.editing);
    if (m.picks.length > 1) return m.picks.length + " Rows Checked";
    if (m.picks.length === 1) return paths.nameOf(m.picks[0]);
    return m.here;
  }

  // Draws the path above the table: the root, then each folder of the address, the last one in bold.
  function stepsOf(m) {
    var names = m.folder.split("/").filter(Boolean);
    return [{ name: "Secrets", onClick: function () { m.actions.openFolder(""); } }].concat(names.map(function (name, index) {
      return { name: name, onClick: function () { m.actions.openFolder(names.slice(0, index + 1).join("/") + "/"); } };
    }));
  }

  // Draws the left column: the search, "New Secret" and the block of the vault.
  function column(m) {
    return create(parts.Scroll, { padding: "full", direction: "vertical", alwaysScrollable: true }, create(parts.Sidebar, null,
      create(parts.Row, null, create(files.Grow, null,
        create(parts.Search, { "aria-label": "Search in " + m.here, placeholder: "Search in " + m.here, value: m.search, onChange: m.setSearch }))),
      create(parts.Row, null, create(files.Grow, null,
        create(files.ColumnButton, { variant: "primary", size: "small", full: true, disabled: !m.running, onClick: m.actions.askName }, "New Secret"))),
      create(VaultPanel, { state: m.status.state, version: m.status.version }),
      create(layout.Origin, null, create(parts.Text, { variant: "body-secondary" }, "Added by unas-pro-kit, not by Ubiquiti."))));
  }

  // Draws the table of the folder, with the line about the Kubernetes folder above it.
  function table(m) {
    return create("div", { "data-unas-kit": drive.id },
      insideKubernetes(m.folder, m.status.kubernetesFolder) ? create(parts.Text, { variant: "body-secondary" }, KUBERNETES_NOTE) : null,
      create(SecretTable, {
        rows: m.shown, picks: m.picks, onPicks: m.actions.select,
        onOpen: function (row) { m.actions.openFolder(row.path); },
        onView: function (row) { m.actions.view(row.path); },
        onDetails: function (row) { m.actions.details(row.path); },
        onDelete: m.actions.ask,
      }),
      m.listed.value.truncated ? create(files.Notices, null, create(parts.Alert, { type: "warning", text: "Only the first 500 entries of this folder are listed." })) : null);
  }

  // Draws what the middle of the page shows: the vault's sentence, the rows, or why there are none to show.
  function centre(m) {
    if (!m.running) return create(layout.Padded, null, create(parts.Text, { variant: "body-primary" }, states.STATES[m.status.state].text));
    if (m.listed.failed) return create(files.Notices, null, create(parts.Alert, { type: "danger", text: "The secrets are not listed: " + m.listed.failed }));
    if (!m.listed.value) return create(layout.Centered, null, create(parts.Loading, null));
    if (!m.rows.length) return create(layout.Padded, null, create(layout.Notice, { title: "This Folder Is Empty" },
      create(parts.Text, { variant: "body-primary" }, "A secret is created with New Secret.")));
    if (!m.shown.length) return create(layout.Padded, null, create(layout.Notice, { title: "No Rows Found" },
      create(parts.Text, { variant: "body-primary" }, "No row of this folder passes the search. ", create(parts.Link, { onClick: m.actions.clearSearch }, "Clear search"), ".")));
    return table(m);
  }

  // Draws the editor of a secret, or the side panel of what is checked: the secret, the rows, or the folder.
  function panel(m) {
    if (m.editing) return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Text, { variant: "body-secondary" }, "Editing " + m.editing),
      m.frame && m.frame.mode === "edit" ? create(ValueFrame, { frame: m.frame, frameRef: m.frameRef }) : create(parts.Loading, null));
    if (m.picks.length > 1) return create(sides.Selection, { count: m.picks.length, onDelete: function () { m.actions.ask(m.picks); } });
    if (m.picks.length === 1) return create(SecretDetails, {
      key: m.picks[0], path: m.picks[0], version: m.version, viewing: m.viewing, frameRef: m.frameRef,
      onShow: function () { m.actions.showValues(m.picks[0]); },
      onEdit: function () { m.actions.edit(m.picks[0]); },
      onRemove: function () { m.actions.ask(m.picks); },
    });
    return create(sides.Folder, { secrets: m.summary.secrets, folders: m.summary.folders });
  }

  // Draws the page of a folder: the columns of a shared drive, and the dialogs the page opens.
  return function SecretsBrowser(props) {
    var m = browser.useBrowserState(props);
    return create("div", { "data-unas-kit": drive.id, style: { height: "100%" } },
      create(parts.Frame, {
        leftSideNav: column(m),
        header: create(React.Fragment, null,
          create(files.Header, null, create(files.Breadcrumb, { steps: stepsOf(m) })),
          create(files.Notices, null, m.notice ? create(parts.Alert, { type: m.notice.type, text: m.notice.text }) : null)),
        sideKey: titleOf(m), sidePanelHeader: titleOf(m),
        showSidePanelOnMobile: m.narrow, closeSidePanelOnMobile: m.actions.closeNarrow,
        sidePanel: panel(m),
      }, create(parts.Scroll, { alwaysScrollable: true }, centre(m))),
      m.removing ? create(Removal, { picks: m.removing, onChanged: m.actions.removed, onClose: m.actions.stopAsking }) : null,
      m.naming ? create(NameDialog, {
        title: "New Secret", question: "Type the path of the secret below " + (m.folder || "the root of the vault") + ".", label: "Secret Path", action: "Create",
        check: function (name) { return paths.problemOf(m.folder + name); },
        onName: m.actions.newSecret, onClose: m.actions.stopNaming,
      }) : null);
  };
});
