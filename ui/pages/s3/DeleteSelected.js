// Piece of the S3 page: the two ways an open bucket deletes rows, objects or folders.
// Address: /drive/s3/<bucket>/<folder>/…
// Draws: "Link", the red action of the side panel, which opens the removal dialog of Drive, whose own
// button waits; and "Dialog", the confirmation the menu of a row opens, whose button waits as long.
// Drawn with: the removal dialog of Drive, which draws its own link and stays beside it, in the side
// panel; the dialog of Drive for a menu, which closes before the answer.
// Reads: the number of objects of each folder (pages/s3/Usage.js). Writes: DELETE
// ext/s3/buckets/<bucket>/objects for a folder, with the number counted, which the API checks, and
// DELETE …/object for an object; one after the other, and it stops at the first that fails.
// Used by: pages/s3/BucketBrowser.js, pages/s3/ItemDetails.js.
kit.define("pages/s3/DeleteSelected", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var usage = drive.use("pages/s3/Usage");
  var files = drive.use("pages/s3/FilesParts");
  // How long the button that deletes waits before it can be pressed, in seconds.
  var WAIT = 5;

  // Says whether a row is a folder: its path ends with a slash.
  function isFolder(pick) {
    return pick.slice(-1) === "/";
  }

  // Deletes the rows and returns the number of objects deleted. A folder is counted first, and
  // nothing is deleted when one holds more than the page deletes in one go.
  function remove(bucket, picks) {
    var folders = picks.filter(isFolder);
    var objects = picks.filter(function (pick) { return !isFolder(pick); });
    return Promise.all(folders.map(function (prefix) { return usage.measure(bucket, prefix); })).then(function (measures) {
      measures.forEach(function (measure, index) {
        var refused = usage.tooMany(measure);
        if (refused) throw new Error("\"" + folders[index] + "\" is not deleted. " + refused);
      });
      var deleted = 0;
      var steps = Promise.resolve();
      folders.forEach(function (prefix, index) {
        steps = steps.then(function () {
          return drive.api.send("DELETE", paths.bucketPath(bucket, "objects", { prefix: prefix, expect: measures[index].objects }));
        }).then(function (answer) { deleted += answer.deleted; });
      });
      objects.forEach(function (key) {
        steps = steps.then(function () { return drive.api.send("DELETE", paths.bucketPath(bucket, "object", { key: key })); }).then(function () { deleted += 1; });
      });
      return steps.then(function () { return deleted; });
    });
  }

  // Writes a number of rows of one kind: "1 folder", "2 objects".
  function count(number, kind) {
    return number + " " + kind + (number === 1 ? "" : "s");
  }

  // Writes the question of the confirmation.
  function titleOf(picks) {
    return picks.length === 1 ? "Delete \"" + paths.nameOf(picks[0]) + "\"?" : "Delete the " + picks.length + " rows checked?";
  }

  // Writes what the confirmation warns of.
  function bodyOf(bucket, picks) {
    var folders = picks.filter(isFolder).length;
    if (picks.length === 1 && !folders) {
      return "It deletes this object from the bucket \"" + bucket + "\", and the file from the shared drive: it is the same file. This page cannot bring it back.";
    }
    return "It deletes " + count(picks.length - folders, "object") + " and " + count(folders, "folder") + " of the bucket \"" + bucket +
      "\", with everything below the folders. They are files of the shared drive. This page cannot bring them back.";
  }

  // Deletes, then hands the outcome over: a failure may come after some rows were deleted.
  function run(props) {
    return remove(props.bucket, props.picks).then(function (deleted) {
      props.onChanged({ type: "success", text: paths.countObjects(deleted) + " deleted." });
    }, function (error) {
      props.onChanged({ type: "danger", text: "Not everything is deleted: " + error.message });
    });
  }

  // Draws the action of the side panel: { bucket, picks, text, onChanged(notice) }. picks are the paths of the rows.
  function Link(props) {
    return create(files.ActionPlace, { "data-unas-kit": drive.id }, create(parts.Countdown, {
      buttonText: props.text, buttonColor: "danger", countSeconds: WAIT, title: titleOf(props.picks), body: bodyOf(props.bucket, props.picks),
      confirmText: "Delete", cancelText: "Cancel", onConfirm: function () { return run(props); }, onCancel: function () {},
    }));
  }

  // Draws the confirmation of a menu: { bucket, picks, onChanged(notice), onClose }.
  function Dialog(props) {
    var left = React.useState(WAIT);
    var busy = React.useState(false);
    React.useEffect(function () {
      if (!left[0]) return undefined;
      var timer = setTimeout(function () { left[1](left[0] - 1); }, 1000);
      return function () { clearTimeout(timer); };
    }, [left[0]]);
    // Deletes once, then closes.
    function confirm() {
      busy[1](true);
      run(props).then(props.onClose);
    }
    return create(parts.Modal, {
      isOpen: true, title: titleOf(props.picks), size: "small", onRequestClose: props.onClose,
      actions: [
        { text: "Cancel", variant: "tertiary", onClick: props.onClose },
        { text: left[0] ? "Delete (" + left[0] + ")" : "Delete", variant: "primary", color: "danger", disabled: Boolean(left[0]) || busy[0], onClick: confirm },
      ],
    }, create("div", { "data-unas-kit": drive.id }, create(parts.Text, { variant: "body-secondary" }, bodyOf(props.bucket, props.picks))));
  }

  return { Link: Link, Dialog: Dialog, isFolder: isFolder };
});
