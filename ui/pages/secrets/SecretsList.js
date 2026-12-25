// Piece of the secrets page: the rows of one folder of the vault, read with POST list.
// Address: /drive/secrets/<folder>/…
// Reads: POST list {folder}, through pages/secrets/SecretsApi.js. The folders come first, then the secrets,
// each as a row of the table. The root folder that Kubernetes reads carries the label of its row.
// Used by: pages/secrets/BrowserState.js.
kit.define("pages/secrets/SecretsList", function (drive) {
  var api = drive.use("pages/secrets/SecretsApi");
  var KUBERNETES_LABEL = "Readable by Kubernetes";

  // Returns the row of a folder: its path ends with "/", and the root folder Kubernetes reads is labelled.
  function folderRow(folder, name, kubernetesFolder) {
    var labelled = folder === "" && name === kubernetesFolder;
    return { path: folder + name + "/", name: name, kind: "folder", version: 0, updated: "", note: labelled ? KUBERNETES_LABEL : "" };
  }

  // Returns the row of a secret: its path is the folder and its name, with its version and its last change.
  function secretRow(folder, entry) {
    return { path: folder + entry.name, name: entry.name, kind: "secret", version: entry.version, updated: entry.updated, note: "" };
  }

  // Reads one folder, and tells whether the API cut the list short.
  function read(folder, kubernetesFolder) {
    return api.send("POST", "list", { folder: folder }).then(function (answer) {
      var folders = (answer.folders || []).map(function (entry) { return folderRow(folder, entry.name, kubernetesFolder); });
      var secrets = (answer.secrets || []).map(function (entry) { return secretRow(folder, entry); });
      return { rows: folders.concat(secrets), truncated: Boolean(answer.truncated) };
    });
  }

  return { read: read };
});
