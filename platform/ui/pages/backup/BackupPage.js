// Page of the kit: the backup tasks of the LUNs. Drive backs up its shared drives, not the LUNs.
// Addresses: /drive/lun-backups, the list; /drive/lun-backups/new and /drive/lun-backups/edit/<id of a task>,
// the screen that creates or edits a task. Any other address under the first shows the list.
// Entry in the menu of Drive: "LUN Backup", after "Backup" of Drive, else after "Iscsi", or after "Home" (the files) on a NAS where Drive
// shows no iSCSI; placed by drive/layout/SideNav.js, as the entries of the S3 and secrets pages.
// Shown by: drive/layout/RootLayout.js, in the place of the page of Drive.
// Draws: the column and the table of the tasks (pages/backup/BackupBrowser.js), or the three columns of
// a task to create or to edit (pages/backup/TaskEditor.js).
kit.page("pages/backup/BackupPage", function (drive) {
  var create = drive.create;
  var texts = drive.use("pages/backup/BackupTexts");
  var BackupIcon = drive.use("pages/backup/BackupIcon");
  var BackupBrowser = drive.use("pages/backup/BackupBrowser");
  var TaskEditor = drive.use("pages/backup/TaskEditor");
  var parts = drive.use("pages/s3/DriveParts");
  var EDIT = /^\/edit\/([0-9a-f]{16})$/;

  // Draws the page of the address in the area Drive gives its pages.
  function BackupPage() {
    var under = parts.useLocation().pathname.slice(texts.HOME.length);
    var navigate = parts.useNavigate();
    var edited = EDIT.exec(under);
    // Shows the list again.
    function list() {
      navigate(texts.HOME);
    }
    var content = create(BackupBrowser, null);
    if (under === "/new") content = create(TaskEditor, { key: "new", onDone: list });
    else if (edited) content = create(TaskEditor, { key: edited[1], id: edited[1], onDone: list });
    return create("div", { "data-unas-kit": drive.id, style: { height: "100%" } }, content);
  }

  return {
    address: texts.HOME,
    entry: { label: "LUN Backup", after: ["BackupTasks", "Iscsi", "Home"], icon: BackupIcon },
    draw: BackupPage,
  };
});
