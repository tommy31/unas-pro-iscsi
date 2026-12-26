// Piece of the backup page: what the side panel shows to restore a copy found in any folder of a shared
// drive, whether a backup task names that folder or not.
// Address: /drive/lun-backups, in the panel that slides in from the right, after "Restore from Folder".
// Screen of Drive it follows: the panel of a LUN, /drive/iscsi/luns/<id> (source file of Drive: EditLunPanel).
// Draws: a card with the tree that chooses the folder (pages/backup/FolderPicker.js); then a card with the
// chosen folder and "Change Folder", and a card "Copies" with each copy found there, under the name of
// its LUN: when it was taken, its size and "Restore", which asks the name of the new LUN in a dialog.
// A copy is a file <folder>/<name of the LUN>/<date>.img, as a backup task writes it.
// Drawn with: the panel card, the property list, the link and the alert of Drive, and the dialog that
// asks a name (pages/s3/NameDialog.js).
// Reads: GET ext/backup-destinations, GET ext/backup-copies. Writes: POST ext/backup-copies/restore.
// Used by: pages/backup/BackupBrowser.js.
kit.define("pages/backup/FolderRestore", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var texts = drive.use("pages/backup/BackupTexts");
  var FolderPicker = drive.use("pages/backup/FolderPicker");
  var NameDialog = drive.use("pages/s3/NameDialog");
  var STACK = { display: "flex", flexDirection: "column", gap: "16px" };
  var ACTION = { marginTop: "6px" };

  // Reads the shared drives. A NAS whose kit has no backup task answers nothing.
  function readShares() {
    return drive.api.read("ext/backup-destinations").then(function (answer) {
      if (answer === null) throw new Error("the kit on this NAS does not list its shared drives");
      return answer.shares;
    });
  }

  // Draws the copies of a folder: { place: { share, folder }, busy, onRestored() }.
  function Copies(props) {
    var place = props.place;
    var address = "ext/backup-copies?share=" + encodeURIComponent(place.share) + "&folder=" + encodeURIComponent(place.folder);
    var copies = drive.useLoad(function () { return drive.api.read(address); }, address);
    // The copy whose restore is asked, while the dialog that names the new LUN is open.
    var restoring = React.useState(null);
    // Asks the API to make a new LUN of the copy.
    function restore(name) {
      return drive.api.send("POST", "ext/backup-copies/restore", { share: place.share, folder: place.folder, lun: restoring[0].lun, copy: restoring[0].copy, name: name, hostGroupIds: [] })
        .then(props.onRestored);
    }
    var found = (copies.value && copies.value.copies) || [];
    var lines = found.map(function (copy) {
      return {
        label: copy.lun + ", " + texts.moment(copy.takenAt),
        value: create(layout.Row, null,
          create(parts.Text, { variant: "body-secondary" }, texts.size(copy.usedBytes)),
          create(parts.Link, { isDisabled: props.busy, onClick: function () { restoring[1](copy); } }, "Restore")),
      };
    });
    if (copies.failed) lines = [{ label: "Copies", value: "Not listed: " + copies.failed }];
    else if (!copies.value) lines = [{ label: "Copies", value: "\u2026" }];
    else if (!found.length) lines = [{ label: "Copies", value: "None" }];
    return create(parts.Card, { header: "Copies", isCollapsible: true, defaultIsOpen: true },
      create(parts.Properties, { valueColor: "secondary", properties: lines }),
      copies.value && !found.length ? create(parts.Text, { variant: "body-secondary" }, "A copy is a file <name of the LUN>/<date>.img in the folder, as a backup task writes it.") : null,
      restoring[0] ? create(NameDialog, {
        title: "Restore as a New LUN", action: "Restore", label: "Name of the New LUN", check: texts.lunNameProblem,
        question: "The copy of " + texts.moment(restoring[0].takenAt) + " of " + restoring[0].lun + " becomes a new LUN, mapped to no Host Group.",
        onName: restore, onClose: function () { restoring[1](null); },
      }) : null);
  }

  // Draws the panel: { busy, onClose(), onRestored() }. busy tells that a backup or a restore runs on the
  // NAS, which takes one at a time.
  return function FolderRestore(props) {
    var shares = drive.useLoad(readShares, "");
    // The folder whose copies are shown, or nothing while the tree chooses it.
    var place = React.useState(null);
    if (shares.failed) return create("div", { "data-unas-kit": drive.id }, create(parts.Alert, { type: "danger", text: "The shared drives are not listed: " + shares.failed }));
    if (!shares.value) return create(parts.Loading, null);
    if (!place[0]) {
      return create("div", { "data-unas-kit": drive.id, style: STACK }, create(parts.Card, null,
        create(parts.Text, { variant: "body-secondary" }, "Choose the folder that holds the copies."),
        create(FolderPicker, {
          shares: shares.value, share: "", folder: "", onClose: props.onClose,
          onSelect: function (share, folder) { place[1]({ share: share, folder: folder }); },
        })));
    }
    return create("div", { "data-unas-kit": drive.id, style: STACK },
      create(parts.Card, null,
        create(parts.Properties, { valueColor: "secondary", properties: [{ label: "Folder", value: texts.place(place[0]) }] }),
        create(layout.Links, { style: ACTION }, create(parts.Link, { fontSize: "medium", onClick: function () { place[1](null); } }, "Change Folder"))),
      create(Copies, { key: texts.place(place[0]), place: place[0], busy: props.busy, onRestored: props.onRestored }));
  };
});
