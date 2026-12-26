// Piece of the backup page: what the side panel shows of one backup task, while its row is open.
// Address: /drive/lun-backups, in the panel that slides in from the right.
// Screen of Drive it follows: the panel of a LUN, /drive/iscsi/luns/<id> (source file of Drive: EditLunPanel).
// Draws: a card with the LUN, the destination, the schedule, the next and the last run, and the links
// "Run Now" (or "Cancel Backup" while it copies) and "Edit"; a card "Copies" with each copy of the LUN found
// in the folder, its size and "Restore", which asks the name of the new LUN in a dialog; and a card with
// "Delete Task" in red.
// Drawn with: the panel card, the property list, the link and the removal dialog of Drive, and the
// dialog that asks a name (pages/s3/NameDialog.js).
// Reads: GET ext/backup-copies. Writes: POST run, cancel and restore, DELETE of the task.
// Used by: pages/backup/BackupBrowser.js.
kit.define("pages/backup/TaskDetails", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var texts = drive.use("pages/backup/BackupTexts");
  var NameDialog = drive.use("pages/s3/NameDialog");
  var LUN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
  var STACK = { display: "flex", flexDirection: "column", gap: "16px" };
  var ACTION = { marginTop: "6px" };

  // Says what is wrong with the name of a LUN, or nothing.
  function nameProblem(name) {
    return LUN_NAME.test(name) ? "" : "Letters, digits, \".\", \"_\" or \"-\", starting with a letter or a digit, up to 63 characters.";
  }

  // Writes the lines of the task.
  function linesOf(task) {
    var lines = [
      { label: "LUN", value: task.lunName },
      { label: "Destination", value: task.share + "/" + task.folder + "/" + task.lunName },
      { label: "Schedule", value: texts.schedule(task) },
      { label: "Copies Kept", value: String(task.keep) },
      { label: "Status", value: texts.status(task) },
    ];
    if (task.next) lines.push({ label: "Next Backup", value: texts.moment(task.next) });
    if (task.last && task.last.error) lines.push({ label: "Last Failure", value: task.last.error });
    return lines;
  }

  // Draws the panel of the task: { task, busy, onEdit(), onChanged(), onDeleted(), onFailed(error) }. busy
  // tells that a backup or a restore runs on the NAS, which takes one at a time.
  return function TaskDetails(props) {
    var task = props.task;
    var address = "ext/backup-copies?share=" + encodeURIComponent(task.share) + "&folder=" + encodeURIComponent(task.folder);
    // The copies are read again when a run of the task ends.
    var copies = drive.useLoad(function () { return drive.api.read(address); }, task.id + "|" + address + "|" + (task.last ? task.last.at : ""));
    // The copy whose restore is asked, while the dialog that names the new LUN is open.
    var restoring = React.useState("");
    // Asks the API for one change of the task, then reads the page again.
    function ask(method, path) {
      return drive.api.send(method, path).then(props.onChanged, props.onFailed);
    }
    // Asks the API to make a new LUN of the copy, then closes the dialog.
    function restore(name) {
      return drive.api.send("POST", "ext/backup-copies/restore", { share: task.share, folder: task.folder, lun: task.lunName, copy: restoring[0], name: name, hostGroupIds: [] })
        .then(function () { restoring[1](""); props.onChanged(); });
    }
    var found = ((copies.value && copies.value.copies) || []).filter(function (copy) { return copy.lun === task.lunName; });
    var copyLines = found.map(function (copy) {
      return {
        label: texts.moment(copy.takenAt),
        value: create(layout.Row, null,
          create(parts.Text, { variant: "body-secondary" }, texts.size(copy.usedBytes)),
          create(parts.Link, { isDisabled: props.busy, onClick: function () { restoring[1](copy.copy); } }, "Restore")),
      };
    });
    if (copies.failed) copyLines = [{ label: "Copies", value: "Not listed: " + copies.failed }];
    else if (!copies.value) copyLines = [{ label: "Copies", value: "\u2026" }];
    else if (!found.length) copyLines = [{ label: "Copies", value: "None" }];
    return create("div", { "data-unas-kit": drive.id, style: STACK },
      create(parts.Card, null,
        create(parts.Properties, { valueColor: "secondary", properties: linesOf(task) }),
        create(layout.Links, { style: ACTION },
          task.running
            ? create(parts.Link, { fontSize: "medium", onClick: function () { ask("POST", "ext/backup-tasks/" + task.id + "/cancel"); } }, "Cancel Backup")
            : create(parts.Link, { fontSize: "medium", isDisabled: props.busy, onClick: function () { ask("POST", "ext/backup-tasks/" + task.id + "/run"); } }, "Run Now"),
          create(parts.Link, { fontSize: "medium", isDisabled: Boolean(task.running), onClick: props.onEdit }, "Edit"))),
      create(parts.Card, { header: "Copies", isCollapsible: true, defaultIsOpen: true },
        create(parts.Properties, { valueColor: "secondary", properties: copyLines })),
      create(parts.Card, null, create(parts.Countdown, {
        buttonText: "Delete Task", buttonColor: "danger", countSeconds: 5, title: "Delete the backup task \"" + task.name + "\"?",
        body: "The task no longer runs. The copies it made stay in the shared drive " + task.share + ".",
        confirmText: "Delete", cancelText: "Cancel", isDisabledConfirm: Boolean(task.running),
        onConfirm: function () { return drive.api.send("DELETE", "ext/backup-tasks/" + task.id).then(props.onDeleted, props.onFailed); },
        onCancel: function () {},
      })),
      restoring[0] ? create(NameDialog, {
        title: "Restore as a New LUN", action: "Restore", label: "Name of the New LUN", check: nameProblem,
        question: "The copy of " + texts.moment(found.filter(function (copy) { return copy.copy === restoring[0]; }).map(function (copy) { return copy.takenAt; })[0]) +
          " becomes a new LUN, mapped to no Host Group. " + task.lunName + " is not touched.",
        onName: restore, onClose: function () { restoring[1](""); },
      }) : null);
  };
});
