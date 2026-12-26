// Page of the kit: the backup tasks of the LUNs. Drive backs up its shared drives, not the LUNs.
// Address: /drive/lun-backups, and any address under it, which shows the same list.
// Entry in the menu of Drive: "LUN Backup", after "Backup" of Drive, else after "Iscsi", or after "Home" (the files) on a NAS where Drive
// shows no iSCSI; placed by drive/layout/SideNav.js, as the entries of the S3 and secrets pages.
// Shown by: drive/layout/RootLayout.js, in the place of the page of Drive.
// Draws: the column and the table of the tasks (pages/backup/BackupBrowser.js).
kit.page("pages/backup/BackupPage", function (drive) {
  var create = drive.create;
  var texts = drive.use("pages/backup/BackupTexts");
  var BackupIcon = drive.use("pages/backup/BackupIcon");
  var BackupBrowser = drive.use("pages/backup/BackupBrowser");

  // Draws the page in the area Drive gives its pages.
  function BackupPage() {
    return create("div", { "data-unas-kit": drive.id, style: { height: "100%" } }, create(BackupBrowser, null));
  }

  return {
    address: texts.HOME,
    entry: { label: "LUN Backup", after: ["BackupTasks", "Iscsi", "Home"], icon: BackupIcon },
    draw: BackupPage,
  };
});
