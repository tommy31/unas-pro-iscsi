// Piece of the S3 page: the side panel of an open bucket while no row is checked.
// Address: /drive/s3/<bucket>/<folder>/…, at the right of the table.
// Screen of Drive it follows: the side panel of a shared drive, /drive/shared-drives/<drive>.
// Draws: a card with the usage of the bucket, its objects, its folder in Drive and its date, then
// "Delete Bucket" in red; and a card "Connection" with what an S3 client needs, each with a copy button.
// Drawn with: the card of the side panel, the property list, the alert and the removal dialog of Drive.
// Reads: the size of the bucket (pages/s3/Usage.js) and ext/s3/buckets for its date. Writes: DELETE
// ext/s3/buckets/<bucket>, with the number of objects shown, which the API checks.
kit.define("pages/s3/BucketDetails", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var usage = drive.use("pages/s3/Usage");
  var files = drive.use("pages/s3/FilesParts");
  var CopyButton = drive.use("pages/s3/CopyButton");
  // How long the button that deletes waits before it can be pressed, in seconds.
  var WAIT = 5;

  // Returns the endpoint of the name the browser reached the NAS with, or the first one.
  function endpointOf(status) {
    var here = status.endpoints.filter(function (endpoint) { return new URL(endpoint).hostname === window.location.hostname; });
    return here[0] || status.endpoints[0];
  }

  // Reads the date of the bucket.
  function readCreated(bucket) {
    return drive.api.read(paths.API + "buckets").then(function (answer) {
      if (answer === null) throw new Error("the NAS does not list the buckets");
      var found = answer.buckets.filter(function (one) { return one.name === bucket; })[0];
      if (!found) throw new Error("the NAS does not list " + bucket);
      return paths.formatMoment(found.created);
    });
  }

  // Writes what a read gives, or where it stands.
  function shown(read, write) {
    if (read.failed) return "Not available";
    return read.value ? write(read.value) : "\u2026";
  }

  // Returns a line whose value can be copied.
  function copied(label, value) {
    return { label: label, value: create(files.Value, null, value, create(CopyButton, { what: label, text: value })) };
  }

  // Draws the panel: { status, bucket, version, onDeleted(), onNotice(notice) }. version changes when the bucket did.
  return function BucketDetails(props) {
    var status = props.status;
    var measured = drive.useLoad(function () { return usage.ofBucket(props.bucket); }, props.bucket + "|" + props.version);
    var created = drive.useLoad(function () { return readCreated(props.bucket); }, props.bucket);
    var refused = measured.value ? usage.tooMany(measured.value) : "";

    // Deletes the bucket with the number of objects the panel shows, then leaves it.
    function remove() {
      return drive.api.send("DELETE", paths.bucketPath(props.bucket, "", { expect: measured.value.objects })).then(function () {
        usage.forget(props.bucket);
        props.onDeleted();
      }, function (error) {
        props.onNotice({ type: "danger", text: "Bucket not deleted: " + error.message });
      });
    }

    return create(drive.React.Fragment, null,
      create(parts.SidebarCard, { "data-unas-kit": drive.id },
        create(parts.Properties, { valueColor: "secondary", properties: [
          { label: "Usage", value: shown(measured, function (measure) { return usage.write(measure, "bytes"); }) },
          { label: "Content", value: shown(measured, function (measure) { return usage.write(measure, "objects") + (measure.objects === 1 ? " Object" : " Objects"); }) },
          { label: "Folder in Drive", value: status.share + "/" + status.folder + "/" + props.bucket },
          { label: "Created on", value: shown(created, String) },
        ] }),
        refused ? create(parts.Alert, { type: "warning", text: "This bucket cannot be deleted here. " + refused }) : null,
        create(parts.Actions, null, create(files.ActionPlace, null, create(parts.Countdown, {
          buttonText: "Delete Bucket", buttonColor: "danger", countSeconds: WAIT, title: "Delete the bucket \"" + props.bucket + "\"?",
          isDisabledConfirm: !measured.value || Boolean(refused),
          body: measured.value ? "It deletes " + paths.countObjects(measured.value.objects) + " (" + paths.formatBytes(measured.value.bytes) + "), which are files of the shared drive, " +
            "and the bucket, which is a folder of \"" + status.share + "/" + status.folder + "\" in Drive. This page cannot bring them back." : "",
          confirmText: "Delete", cancelText: "Cancel", onConfirm: remove, onCancel: function () {},
        })))),
      create(parts.SidebarCard, { header: "Connection", isCollapsible: true, defaultIsOpen: true },
        create(parts.Properties, { valueColor: "secondary", properties: [
          copied("Endpoint", endpointOf(status)), copied("Bucket", props.bucket), copied("Access Key ID", status.keyIds[0]),
        ] })));
  };
});
