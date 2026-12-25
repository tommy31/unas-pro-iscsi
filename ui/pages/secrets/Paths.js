// Piece of the secrets page: the addresses of the page and of the API of the vault, and the rules a
// secret path keeps before the page asks the API for it.
// Addresses of the page: /drive/secrets (the root), /drive/secrets/<folder>/… (a folder of the vault).
// A secret path has 1 to 8 parts joined by "/"; a folder is a path followed by "/"; "" is the root.
// Used by: every file of pages/secrets/ that reads an address, calls the API or checks a name.
kit.define("pages/secrets/Paths", function () {
  var HOME = "/secrets";
  // The base of the API of the vault, as the browser reaches it through nginx.
  var API = "/proxy/drive/api/v2/secrets/";
  var PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
  var MAX_PARTS = 8;
  var PROBLEM = "Use 1 to 8 parts joined by /. Each part starts with a letter or a digit, then holds letters, digits, \".\", \"_\" or \"-\", up to 63 characters.";

  // Returns the parts of a path, or null when the path breaks the rules the API checks.
  function partsOf(path) {
    var parts = path.split("/");
    var valid = parts.length <= MAX_PARTS && parts.every(function (part) { return PART.test(part); });
    return valid ? parts : null;
  }

  // Says what is wrong with a secret path, or nothing when the API accepts it.
  function problemOf(path) {
    return partsOf(path) ? "" : PROBLEM;
  }

  // Returns the folder an address of the page names ("" for the root, "a/b/" below it), or null when it names none.
  function where(pathname) {
    var parts;
    try {
      parts = pathname.slice(HOME.length + 1).split("/").filter(Boolean).map(decodeURIComponent);
    } catch (malformed) {
      return null;
    }
    if (parts.length && !partsOf(parts.join("/"))) return null;
    return { folder: parts.length ? parts.join("/") + "/" : "" };
  }

  // Returns the address of a folder of the vault: the root is HOME, a folder ends with "/".
  function addressOf(folder) {
    if (!folder) return HOME;
    return HOME + "/" + folder.split("/").filter(Boolean).map(encodeURIComponent).join("/") + "/";
  }

  // Returns the last name of a path: "k8s/demo" gives "demo", "k8s/apps/" gives "apps".
  function nameOf(path) {
    var names = path.split("/").filter(Boolean);
    return names.length ? names[names.length - 1] : "";
  }

  // Writes the moment of a date the API gives, or nothing when it gives none.
  function formatMoment(date) {
    if (!date) return "";
    return new Date(date).toLocaleString();
  }

  return {
    HOME: HOME, API: API, problemOf: problemOf, where: where, addressOf: addressOf, nameOf: nameOf, formatMoment: formatMoment,
  };
});
