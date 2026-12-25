// unas-pro-kit: appended by nginx to the main script of UniFi Drive. This line is expendable: it joins the last line of that script when that line has no end.
// Each statement starts with ";" and catches its own errors: it stays valid whatever ends the script
// of Drive, and it can never stop Drive from starting.

// Runs before Drive starts. Drive follows every change of the address and leaves an address it does
// not know for its dashboard: this keeps the changes to the addresses of the S3 page (/drive/s3...)
// from Drive, and tells them to the S3 page with the event "unas-s3-history".
;(function () {
  try {
    var page = "/drive/s3";
    var guard = function (event) {
      var path = window.location.pathname;
      if (path === page || path.indexOf(page + "/") === 0) {
        event.stopImmediatePropagation();
        window.dispatchEvent(new Event("unas-s3-history"));
      }
    };
    ["popstate", "pushstate", "replacestate"].forEach(function (name) {
      window.addEventListener(name, guard);
    });
    window.unasS3Guard = true;
  } catch (error) {
    console.error("unas-iscsi S3 guard not set", error);
  }
})();

// Asks unas-iscsid for the extension script, through the route of the iSCSI screens.
;(function () {
  try {
    var script = document.createElement("script");
    script.src = "/proxy/drive/api/v2/iscsi/ext/drive.js";
    script.async = true;
    document.head.appendChild(script);
  } catch (error) {
    console.error("unas-iscsi extension not loaded", error);
  }
})();
