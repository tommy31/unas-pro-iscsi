// Piece of the S3 page: the button that uploads files to the folder shown.
// Address: /drive/s3/<bucket>/<folder>/…, in the column on the left, beside "New".
// Draws: "Upload", and the dialog that asks before an object of the same name is replaced.
// Drawn with: the button of the column of the files of Drive (pages/s3/FilesParts.js) and the dialog of Drive.
// Reads: ext/s3/buckets/<bucket>/exists. Writes: PUT ext/s3/buckets/<bucket>/object, one file after
// the other; it stops at the first file that fails.
kit.define("pages/s3/UploadButton", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var files = drive.use("pages/s3/FilesParts");

  // Sends one file as an object. UniFi OS asks for the CSRF token of the session on each change and
  // gives it in a header of each answer: the token is read first.
  function put(bucket, key, file) {
    return fetch(paths.browserAddress(paths.API + "status"), { credentials: "same-origin", headers: { Accept: "application/json" } }).then(function (answer) {
      return fetch(paths.browserAddress(paths.bucketPath(bucket, "object", { key: key })), {
        method: "PUT", credentials: "same-origin", headers: { Accept: "application/json", "X-CSRF-Token": answer.headers.get("X-Csrf-Token") || "" }, body: file,
      });
    }).then(function (answer) {
      return answer.json().then(function (data) {
        if (!answer.ok) throw new Error((data.err && data.err.msg) || "HTTP " + answer.status);
      });
    });
  }

  // Draws the button: { status, bucket, prefix, onChanged(notice), onNotice(notice) }.
  return function UploadButton(props) {
    var input = React.useRef(null);
    var busy = React.useState(false);
    var asking = React.useState(null);

    // Asks before an object is replaced: the promise fails when the user keeps the object.
    function ask(file) {
      return new Promise(function (resolve, reject) {
        asking[1]({
          name: file.name,
          replace: function () { asking[1](null); resolve(); },
          keep: function () { asking[1](null); reject(new Error("the object that has this name was kept")); },
        });
      });
    }

    // Uploads the files from this one on, and tells how it went.
    function send(files, index) {
      if (index === files.length) {
        busy[1](false);
        props.onChanged({ type: "success", text: paths.countObjects(files.length) + " uploaded." });
        return;
      }
      var file = files[index];
      var key = props.prefix + file.name;
      // Ends the uploads at this file.
      function stop(why) {
        busy[1](false);
        props.onChanged({ type: "danger", text: "Upload stopped at " + file.name + ": " + why });
      }
      if (file.size > props.status.maxUploadBytes) {
        stop("it is larger than " + paths.formatBytes(props.status.maxUploadBytes) + ", the most this page sends. Use an S3 client.");
        return;
      }
      props.onNotice({ type: "info", text: "Uploading " + file.name + " (" + (index + 1) + " of " + files.length + ")\u2026" });
      drive.api.read(paths.bucketPath(props.bucket, "exists", { key: key })).then(function (answer) {
        if (answer === null) throw new Error("the NAS does not tell whether the object exists");
        return answer.exists ? ask(file) : undefined;
      }).then(function () {
        return put(props.bucket, key, file);
      }).then(function () {
        send(files, index + 1);
      }, function (error) {
        stop(error.message);
      });
    }

    // Starts the upload of the files chosen. The field is emptied so that the same files can be chosen again.
    function chosen(event) {
      var files = Array.prototype.slice.call(event.target.files);
      event.target.value = "";
      if (!files.length) return;
      busy[1](true);
      send(files, 0);
    }

    return create(files.Grow, { "data-unas-kit": drive.id },
      create(files.ColumnButton, { variant: "secondary", size: "small", full: true, Icon: parts.icons.file, disabled: busy[0], onClick: function () { input.current.click(); } }, "Upload"),
      create("input", { ref: input, type: "file", multiple: true, "aria-label": "Files to upload", style: { display: "none" }, onChange: chosen }),
      asking[0] ? create(parts.Modal, {
        isOpen: true, title: "Replace \"" + asking[0].name + "\"?", size: "small", onRequestClose: asking[0].keep,
        actions: [{ text: "Keep", variant: "tertiary", onClick: asking[0].keep }, { text: "Replace", variant: "primary", color: "danger", onClick: asking[0].replace }],
      }, create(parts.Text, { variant: "body-secondary" },
        "An object has this name in " + props.bucket + "/" + props.prefix + ". This page cannot bring the replaced object back.")) : null);
  };
});
