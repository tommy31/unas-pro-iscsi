// Piece of the backup page: what the side panel shows of one backup task, while its row is open.
// Address: /drive/lun-backups, in the panel that slides in from the right.
// Screen of Drive it follows: the panel of a LUN, /drive/iscsi/luns/<id> (source file of Drive: EditLunPanel).
// Draws: a card with the LUN, the destination, the schedule, the next and the last run, and the links
// "Run Now" (or "Cancel Backup" while it copies) and "Edit"; a card "Copies" with each copy of the LUN found
// in the folder, its size, "Restore", which asks the name of the new LUN in a dialog, and "Delete", which
// asks for a confirmation; and a card with "Delete Task" in red, which keeps the copies.
// Drawn with: the panel card, the property list, the link, the dialog and the removal dialog of Drive,
// and the dialog that asks a name (pages/s3/NameDialog.js).
// Reads: GET ext/backup-copies. Writes: POST run, cancel, restore and delete of a copy, DELETE of the task.
// Used by: pages/backup/BackupBrowser.js.
kit.define("pages/backup/TaskDetails", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var texts = drive.use("pages/backup/BackupTexts");
  var NameDialog = drive.use("pages/s3/NameDialog");
  var STACK = { display: "flex", flexDirection: "column", gap: "16px" };
  var ACTION = { marginTop: "6px" };

  // Writes the lines of the task.
  function linesOf(task) {
    var lines = [
      { label: "LUN", value: task.lunName },
      { label: "Destination", value: texts.place(task) + "/" + task.lunName },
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
    // The copy whose deletion is asked, while the dialog that confirms it is open, and how the deletion goes.
    var removing = React.useState({ copy: "", busy: false, failed: "" });
    // Asks the API for one change of the task, then reads the page again.
    function ask(method, path) {
      return drive.api.send(method, path).then(props.onChanged, props.onFailed);
    }
    // Asks the API to make a new LUN of the copy, then closes the dialog.
    function restore(name) {
      return drive.api.send("POST", "ext/backup-copies/restore", { share: task.share, folder: task.folder, lun: task.lunName, copy: restoring[0], name: name, hostGroupIds: [] })
        .then(function () { restoring[1](""); props.onChanged(); });
    }
    // Asks the API to delete the copy, then closes the dialog and reads the copies again.
    function remove() {
      var copy = removing[0].copy;
      removing[1]({ copy: copy, busy: true, failed: "" });
      drive.api.send("POST", "ext/backup-copies/delete", { share: task.share, folder: task.folder, lun: task.lunName, copy: copy }).then(function () {
        removing[1]({ copy: "", busy: false, failed: "" });
        copies.again();
      }, function (error) {
        removing[1]({ copy: copy, busy: false, failed: error.message });
      });
    }
    // Closes the dialog that confirms a deletion.
    function keep() {
      removing[1]({ copy: "", busy: false, failed: "" });
    }
    // Writes the moment the copy with this name was taken.
    function takenAt(name) {
      return texts.moment(found.filter(function (copy) { return copy.copy === name; }).map(function (copy) { return copy.takenAt; })[0]);
    }
    var found = ((copies.value && copies.value.copies) || []).filter(function (copy) { return copy.lun === task.lunName; });
    var copyLines = found.map(function (copy) {
      return {
        label: texts.moment(copy.takenAt),
        value: create(layout.Row, null,
          create(parts.Text, { variant: "body-secondary" }, texts.size(copy.usedBytes)),
          create(parts.Link, { isDisabled: props.busy, onClick: function () { restoring[1](copy.copy); } }, "Restore"),
          create(parts.Link, { isDisabled: props.busy, onClick: function () { removing[1]({ copy: copy.copy, busy: false, failed: "" }); } }, "Delete")),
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
        title: "Restore as a New LUN", action: "Restore", label: "Name of the New LUN", check: texts.lunNameProblem,
        question: "The copy of " + takenAt(restoring[0]) +
          " becomes a new LUN, mapped to no Host Group. " + task.lunName + " is not touched.",
        onName: restore, onClose: function () { restoring[1](""); },
      }) : null,
      removing[0].copy ? create(parts.Modal, {
        isOpen: true, title: "Delete the Copy?", size: "small", onRequestClose: keep,
        actions: [
          { text: "Cancel", variant: "tertiary", onClick: keep },
          { text: "Delete", variant: "primary", color: "danger", disabled: removing[0].busy, onClick: remove },
        ],
      }, create("div", { "data-unas-kit": drive.id, style: STACK },
        create(parts.Text, { variant: "body-secondary" }, "The copy of " + takenAt(removing[0].copy) + " of " + task.lunName + " is deleted from the shared drive " + task.share + ". It cannot be restored afterwards."),
        removing[0].failed ? create(parts.Alert, { type: "danger", text: removing[0].failed }) : null)) : null);
  };
});
