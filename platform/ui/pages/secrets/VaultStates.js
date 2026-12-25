// Piece of the secrets page: what the page says of each state of the vault.
// Address: /drive/secrets. Draws nothing: it gives the name of each state, the colour of its status
// ball, and the one sentence that tells why no secret is shown.
// "locked" is the state of a vault whose key is not on the NAS: the page then asks for its backup file.
// Used by: pages/secrets/VaultPanel.js (the block of the column), pages/secrets/SecretsBrowser.js (the centre).
kit.define("pages/secrets/VaultStates", function () {
  // The states the API gives the vault, as the page tells them. "running" has no sentence: its secrets are shown.
  var STATES = {
    running: { ball: "success", name: "Running", text: "" },
    sealed: { ball: "warning", name: "Sealed", text: "The secrets vault is sealed, so it serves no secret until it is unsealed on the NAS." },
    locked: { ball: "warning", name: "Locked", text: "The key of the secrets vault is missing on this NAS, so the vault cannot open. Restore the backup file of this vault to bring its key back." },
    stopped: { ball: "danger", name: "Stopped", text: "The secrets vault is stopped, so it serves no secret until it is started on the NAS." },
    not_installed: { ball: "neutral", name: "Not Installed", text: "The secrets vault is not installed on this NAS." },
  };

  return { STATES: STATES };
});
