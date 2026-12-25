// Piece of the secrets page: the address of the page and of the API of the vault, the rule a secret
// name keeps before the page asks the API for it, and how the page writes a date.
// Address of the page: /drive/secrets, and any address under it (the same list).
// A secret name is 1 to 8 parts joined by "/", each part letters, digits, ".", "_" or "-", starting with a letter or
// a digit, up to 63 characters; the whole name is 255 characters at most.
// Used by: every file of pages/secrets/ that reads the address, calls the API or checks a name.
kit.define("pages/secrets/Paths", function () {
  var HOME = "/secrets";
  // The base of the API of the vault, as the browser reaches it through nginx.
  var API = "/proxy/drive/api/v2/secrets/";
  var PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
  var MAX_PARTS = 8;
  var MAX_LENGTH = 255;
  var PROBLEM = "Use 1 to 8 parts joined by /, each of letters, digits, \".\", \"_\" or \"-\", starting with a letter or a digit, up to 63 characters; 255 characters at most.";

  // Tells whether a name keeps the rules of the API: its parts, their number and its length.
  function validName(name) {
    if (name.length > MAX_LENGTH) return false;
    var parts = name.split("/");
    return parts.length <= MAX_PARTS && parts.every(function (part) { return PART.test(part); });
  }

  // Says what is wrong with a secret name, or nothing when the API accepts it.
  function problemOf(name) {
    return validName(name) ? "" : PROBLEM;
  }

  // Writes the moment of a date the API gives, or nothing when it gives none.
  function formatMoment(date) {
    if (!date) return "";
    return new Date(date).toLocaleString();
  }

  return { HOME: HOME, API: API, problemOf: problemOf, formatMoment: formatMoment };
});
