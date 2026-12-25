// Page of the kit: the secrets of the vault (OpenBao, key/value). Drive has no such screen.
// Address: /drive/secrets (the root) and /drive/secrets/<folder>/… (a folder of the vault).
// Entry in the menu of Drive: "Secrets", after "Iscsi", or after "Home" (the files) on a NAS where Drive
// shows no iSCSI; placed by drive/layout/SideNav.js, as the entry of the S3 page.
// Shown by: drive/layout/RootLayout.js, in the place of the page of Drive.
// Draws: the three columns of a shared drive (pages/secrets/SecretsBrowser.js) while the vault runs; when it
// does not, the same columns with "New Secret" switched off, and one sentence (pages/secrets/VaultStates.js).
// Reads: GET status, the state and the version of the vault, from the API of the vault (pages/secrets/SecretsApi.js).
kit.page("pages/secrets/SecretsPage", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/secrets/Paths");
  var api = drive.use("pages/secrets/SecretsApi");
  var states = drive.use("pages/secrets/VaultStates");
  var SecretIcon = drive.use("pages/secrets/SecretIcon");
  var SecretsBrowser = drive.use("pages/secrets/SecretsBrowser");
  var UNAVAILABLE = "The state of the secrets vault is not available.";

  // Reads the status of the vault. A NAS without the secrets API has no vault: its state is "not_installed".
  function readStatus() {
    return api.status().then(function (status) {
      if (status === null) return { state: "not_installed", version: "", kubernetesFolder: "" };
      if (!states.STATES[status.state]) throw new Error("unknown state of the secrets vault: " + status.state);
      return status;
    });
  }

  // Draws the page with one message, centred in the area Drive gives its pages.
  function message(text) {
    return create("div", { "data-unas-kit": drive.id, style: { display: "flex", height: "100%", alignItems: "center", justifyContent: "center" } },
      create(parts.Empty, { title: "Secrets", description: text }));
  }

  // Draws the page of the address: the columns of the folder, or a message when the address names none.
  function SecretsPage() {
    var pathname = parts.useLocation().pathname;
    var read = drive.useLoad(readStatus, "");
    React.useEffect(function () {
      if (read.failed) drive.report("page not read", new Error(read.failed));
    }, [read.failed]);
    if (read.failed) return message(UNAVAILABLE);
    if (!read.value) return message("");
    var where = paths.where(pathname);
    if (where === null) return message("This address names no folder of the vault.");
    return create("div", { "data-unas-kit": drive.id, style: { height: "100%" } },
      create(SecretsBrowser, { status: read.value, folder: where.folder }));
  }

  return {
    address: paths.HOME,
    entry: { label: "Secrets", after: ["Iscsi", "Home"], icon: SecretIcon },
    draw: SecretsPage,
  };
});
