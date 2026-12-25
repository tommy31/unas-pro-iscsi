// Piece of the secrets page: the calls to the API of the vault. It reaches the secrets service through
// its own base (pages/secrets/Paths.js), the way core/api.js reaches the iSCSI API, and it never asks
// for a secret value: no call of this file answers with one.
// Reads: GET status. Writes, with a JSON body and the CSRF token of the session: POST list, describe,
// tickets and delete. A path travels in the body, never in the address of the call.
// Failures: a refusal fails with the message the API gives the person who asked, nothing more.
// Used by: pages/secrets/SecretsPage.js, pages/secrets/SecretsList.js, pages/secrets/SecretDetails.js,
// pages/secrets/FrameSession.js, pages/secrets/Removal.js, pages/secrets/BrowserState.js.
kit.define("pages/secrets/SecretsApi", function (drive) {
  var paths = drive.use("pages/secrets/Paths");
  // UniFi OS gives the CSRF token of the session in a header of each answer, and asks for it on each change.
  var csrfToken = "";

  // Reads the status of the vault. Null means that the NAS does not serve the secrets API at all.
  function readStatus() {
    return fetch(paths.API + "status", { credentials: "same-origin", headers: { Accept: "application/json" } }).then(function (answer) {
      csrfToken = answer.headers.get("X-Csrf-Token") || csrfToken;
      if (answer.status === 404) return null;
      if (!answer.ok) throw new Error("status answers HTTP " + answer.status);
      return answer.json();
    });
  }

  // Makes one call that changes the vault, and returns its answer; a refusal fails with the message of the API.
  function send(method, path, body) {
    var options = {
      method: method, credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
      body: JSON.stringify(body),
    };
    return fetch(paths.API + path, options).then(function (answer) {
      csrfToken = answer.headers.get("X-Csrf-Token") || csrfToken;
      return answer.json().then(function (data) {
        if (!answer.ok) throw new Error((data.err && data.err.msg) || path + " answers HTTP " + answer.status);
        return data;
      });
    });
  }

  return { status: readStatus, send: send };
});
