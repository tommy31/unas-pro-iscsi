// Piece of the S3 page: the addresses of the page and of the API of the kit, and how the page
// writes a size, a number of objects and a date.
// Addresses of the page: /drive/s3 (the buckets), /drive/s3/<bucket>/<folder>/… (a folder of a bucket).
// Used by: every file of pages/s3/ that reads the address, calls the API or shows a size.
kit.define("pages/s3/Paths", function () {
  var HOME = "/s3";
  // The S3 part of the API of the kit, as drive.api takes its paths.
  var API = "ext/s3/";
  // Where the browser reaches the API of the kit, for what drive.api does not do: a download and an upload.
  var ORIGIN = "/proxy/drive/api/v2/iscsi/";
  var UNITS = ["B", "kB", "MB", "GB", "TB", "PB"];

  // Returns what an address of the page names: the bucket and the folder, both empty for the list
  // of the buckets. Null when the address cannot be read.
  function where(pathname) {
    var parts;
    try {
      parts = pathname.slice(HOME.length + 1).split("/").filter(Boolean).map(decodeURIComponent);
    } catch (malformed) {
      return null;
    }
    return { bucket: parts[0] || "", prefix: parts.length > 1 ? parts.slice(1).join("/") + "/" : "" };
  }

  // Returns the address of a folder of a bucket, or of the list of the buckets without a bucket.
  function addressOf(bucket, prefix) {
    if (!bucket) return HOME;
    var folders = prefix.split("/").filter(Boolean).map(encodeURIComponent);
    return HOME + "/" + encodeURIComponent(bucket) + "/" + folders.join("/") + (folders.length ? "/" : "");
  }

  // Returns the path of the calls about one bucket, with this end and these query values.
  function bucketPath(bucket, end, query) {
    var pairs = Object.keys(query || {}).map(function (name) { return name + "=" + encodeURIComponent(query[name]); });
    return API + "buckets/" + encodeURIComponent(bucket) + (end ? "/" + end : "") + (pairs.length ? "?" + pairs.join("&") : "");
  }

  // Returns the address the browser reaches a path of the API at.
  function browserAddress(path) {
    return ORIGIN + path;
  }

  // Makes the browser download an object of a bucket under its own name.
  function download(bucket, key) {
    var link = document.createElement("a");
    link.href = browserAddress(bucketPath(bucket, "object", { key: key }));
    link.download = nameOf(key);
    link.click();
  }

  // Returns the last name of a key or of a folder: "a/b/" gives "b", "a/c.txt" gives "c.txt".
  function nameOf(path) {
    var names = path.split("/").filter(Boolean);
    return names[names.length - 1] || "";
  }

  // Writes a size in bytes with its unit.
  function formatBytes(bytes) {
    var rank = 0;
    var value = bytes;
    while (value >= 1000 && rank < UNITS.length - 1) {
      value /= 1000;
      rank += 1;
    }
    return (rank ? value.toFixed(2) : String(value)) + " " + UNITS[rank];
  }

  // Writes a number of objects.
  function countObjects(count) {
    return count.toLocaleString("en-US") + (count === 1 ? " object" : " objects");
  }

  // Writes the day of a date the API gives, or nothing when the API gives none.
  function formatDay(date) {
    if (!date) return "";
    return new Date(date).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  }

  // Writes a date and its time, as the browser of the reader does.
  function formatMoment(date) {
    if (!date) return "";
    return new Date(date).toLocaleString();
  }

  return {
    formatMoment: formatMoment, download: download,
    HOME: HOME, API: API, where: where, addressOf: addressOf, bucketPath: bucketPath, browserAddress: browserAddress,
    nameOf: nameOf, formatBytes: formatBytes, countObjects: countObjects, formatDay: formatDay,
  };
});
