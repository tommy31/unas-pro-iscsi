// Piece of the secrets page: the secrets of the vault, read with POST list {}.
// Address: /drive/secrets. The vault is flat: one name is one secret, and the list holds only the secrets
// at its root; the API leaves out what is a folder in OpenBao.
// Reads: POST list {}, through pages/secrets/SecretsApi.js. Each secret is a row: its name, version and last change.
// Used by: pages/secrets/BrowserState.js.
kit.define("pages/secrets/SecretsList", function (drive) {
  var api = drive.use("pages/secrets/SecretsApi");

  // Returns the row of a secret: its name, its version and its last change.
  function rowOf(entry) {
    return { name: entry.name, version: entry.version, updated: entry.updated };
  }

  // Reads the list of the vault, and tells whether the API cut it short.
  function read() {
    return api.send("POST", "list", {}).then(function (answer) {
      return { rows: (answer.secrets || []).map(rowOf), truncated: Boolean(answer.truncated) };
    });
  }

  return { read: read };
});
