// Piece of the secrets page: the vault laid out as a shared drive of Drive, with its flat list of secrets.
// Address: /drive/secrets.
// Screen of Drive it follows: a shared drive, /drive/shared-drives/<drive> (pages/s3/BucketBrowser.js).
// Draws: on the left the search, "Create Secret" and the block "Vault"; in the middle the title "Secrets", the
// notices, and the table of the secrets (pages/secrets/SecretTable.js); on the right the side panel: the
// panel that creates or edits a secret (name, value field, Cancel and Create or Save), the secret checked
// alone (pages/secrets/SecretDetails.js), the secrets checked together, or the count of the vault
// (pages/secrets/SidePanels.js). When the vault does not run, the same columns stay, with one sentence.
// Reads and writes through pages/secrets/BrowserState.js; the deletion is pages/secrets/Removal.js.
// Used by: pages/secrets/SecretsPage.js.
kit.define("pages/secrets/SecretsBrowser", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var files = drive.use("pages/s3/FilesParts");
  var paths = drive.use("pages/secrets/Paths");
  var states = drive.use("pages/secrets/VaultStates");
  var browser = drive.use("pages/secrets/BrowserState");
  var ValueFrame = drive.use("pages/secrets/ValueFrame");
  var SecretTable = drive.use("pages/secrets/SecretTable");
  var SecretDetails = drive.use("pages/secrets/SecretDetails");
  var VaultPanel = drive.use("pages/secrets/VaultPanel");
  var sides = drive.use("pages/secrets/SidePanels");
  var Removal = drive.use("pages/secrets/Removal");
  var TITLE = "Secrets";
  var TAKEN = "A secret with this name already exists.";
  var HINT = "Use \"/\" to group names, for example k8s/app/token.";

  // Writes the title of the side panel: the panel shown, the secret shown, the rows checked, or the vault.
  function titleOf(m) {
    if (m.panel) return m.panel.mode === "create" ? "Create Secret" : "Edit Secret";
    if (m.picks.length > 1) return m.picks.length + " Rows Checked";
    if (m.picks.length === 1) return m.picks[0];
    return TITLE;
  }

  // Says what is wrong with the name typed for a new secret: its rules, then that no secret has it yet; "" when it is fine.
  function nameProblemOf(m) {
    var problem = paths.problemOf(m.panel.name);
    if (problem) return problem;
    return m.names.indexOf(m.panel.name) !== -1 ? TAKEN : "";
  }

  // Draws the left column: the search, "Create Secret" and the block of the vault.
  function column(m) {
    return create(parts.Scroll, { padding: "full", direction: "vertical", alwaysScrollable: true }, create(parts.Sidebar, null,
      create(parts.Row, null, create(files.Grow, null,
        create(parts.Search, { "aria-label": "Search secrets", placeholder: "Search secrets", value: m.search, onChange: m.setSearch }))),
      // The same button as "Create Bucket" on the S3 page.
      create(parts.Row, null,
        create(parts.Button, { variant: "secondary", Icon: parts.icons.add, disabled: !m.running, onClick: m.actions.openCreate }, "Create Secret")),
      create(VaultPanel, { state: m.status.state, version: m.status.version }),
      create(layout.Origin, null, create(parts.Text, { variant: "body-secondary" }, "Added by unas-pro-kit, not by Ubiquiti."))));
  }

  // Draws the table of the secrets, with the notice of a list cut short.
  function table(m) {
    return create("div", { "data-unas-kit": drive.id },
      create(SecretTable, {
        rows: m.shown, picks: m.picks, onPicks: m.actions.select,
        onView: function (row) { m.actions.view(row.name); },
        onDetails: function (row) { m.actions.details(row.name); },
        onDelete: m.actions.ask,
      }),
      m.listed.value.truncated ? create(files.Notices, null, create(parts.Alert, { type: "warning", text: "Only the first 500 secrets are listed." })) : null);
  }

  // Draws what the middle of the page shows: the vault's sentence, the rows, or why there are none to show.
  function centre(m) {
    if (!m.running) return create(layout.Padded, null, create(parts.Text, { variant: "body-primary" }, states.STATES[m.status.state].text));
    if (m.listed.failed) return create(files.Notices, null, create(parts.Alert, { type: "danger", text: "The secrets are not listed: " + m.listed.failed }));
    if (!m.listed.value) return create(layout.Centered, null, create(parts.Loading, null));
    if (!m.rows.length) return create(layout.Padded, null, create(layout.Notice, { title: "This Vault Is Empty" },
      create(parts.Text, { variant: "body-primary" }, "A secret is created with Create Secret.")));
    if (!m.shown.length) return create(layout.Padded, null, create(layout.Notice, { title: "No Rows Found" },
      create(parts.Text, { variant: "body-primary" }, "No secret passes the search. ", create(parts.Link, { onClick: m.actions.clearSearch }, "Clear search"), ".")));
    return table(m);
  }

  // Draws the panel that creates or edits a secret: the name (read-only when it is edited), the value field
  // inside the same card, and at the bottom Cancel and Create or Save, which stays pale until the form is valid.
  function editor(m) {
    var creating = m.panel.mode === "create";
    var problem = creating ? nameProblemOf(m) : "";
    var fieldShown = m.frame && m.frame.mode === (creating ? "compose" : "edit");
    var typed = Boolean(m.panel.name);
    return create(parts.SidebarCard, { "data-unas-kit": drive.id },
      create(parts.Input, {
        label: "Name*", value: m.panel.name, isDisabled: !creating, disabled: !creating,
        isInvalid: typed && Boolean(problem), helpMessage: typed && problem ? problem : (creating ? HINT : ""),
        onChange: m.actions.setName,
      }),
      fieldShown ? create(ValueFrame, { frame: m.frame, frameRef: m.frameRef }) : create(parts.Loading, null),
      create(layout.Row, { style: { justifyContent: "flex-end", marginTop: "12px" } },
        create(parts.Button, { variant: "tertiary", onClick: m.actions.close }, "Cancel"),
        create(parts.Button, { variant: "primary", disabled: !m.canSave, onClick: m.actions.save },
          m.panel.saving ? create(parts.Loading, null) : (creating ? "Create" : "Save"))));
  }

  // Draws the side panel of what is checked: the editor, the secret, the rows, or the count.
  function panel(m) {
    if (m.panel) return editor(m);
    if (m.picks.length > 1) return create(sides.Selection, { count: m.picks.length, onDelete: function () { m.actions.ask(m.picks); } });
    if (m.picks.length === 1) return create(SecretDetails, {
      key: m.picks[0], name: m.picks[0], version: m.version, viewing: m.viewing, frameRef: m.frameRef,
      onShow: function () { m.actions.showValue(m.picks[0]); },
      onEdit: function () { m.actions.openEdit(m.picks[0]); },
      onRemove: function () { m.actions.ask(m.picks); },
    });
    return create(sides.Count, { secrets: m.summary.secrets });
  }

  // Draws the page: the columns of the vault, and the dialogs the page opens.
  return function SecretsBrowser(props) {
    var m = browser.useBrowserState(props);
    return create("div", { "data-unas-kit": drive.id, style: { height: "100%" } },
      create(parts.Frame, {
        leftSideNav: column(m),
        header: create(React.Fragment, null,
          create(files.Header, null, create(parts.Text, { variant: "heading-small" }, TITLE)),
          create(files.Notices, null, m.notice ? create(parts.Alert, { type: m.notice.type, text: m.notice.text }) : null)),
        sideKey: titleOf(m), sidePanelHeader: titleOf(m),
        showSidePanelOnMobile: m.narrow, closeSidePanelOnMobile: m.actions.closeNarrow,
        sidePanel: panel(m),
      }, create(parts.Scroll, { alwaysScrollable: true }, centre(m))),
      m.removing ? create(Removal, { picks: m.removing, onChanged: m.actions.removed, onClose: m.actions.stopAsking }) : null);
  };
});
