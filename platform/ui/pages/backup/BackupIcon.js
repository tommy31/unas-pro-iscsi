// Piece of the backup page: the drawing of a box that receives a copy, for an icon.
// Written as Drive writes the drawings of its own icons, as pages/secrets/SecretIcon.js does: every
// property it gets goes on the <svg>, and a shape is drawn only when Drive gives it a class.
// Used by: pages/backup/BackupPage.js (the entry in the menu), pages/backup/BackupBrowser.js (the rows).
kit.define("pages/backup/BackupIcon", function (drive) {
  var create = drive.create;
  var BOX = "M4.5 13v5.5h15V13";
  var ARROW = "M12 4.5v10M8.5 11l3.5 3.5 3.5-3.5";
  var FILLED = "M4 13h3v3h10v-3h3v6H4Z M11 4h2v6h3l-4 4-4-4h3Z";
  var LINE = { fill: "none", stroke: "currentColor", strokeWidth: 1, strokeLinecap: "round", strokeLinejoin: "round" };

  // Draws the box with the classes and the size an icon of Drive hands its drawing.
  return function BackupBox(props) {
    return create("svg", Object.assign({ "data-icon": "UnasKitBackupIcon", "data-unas-kit": drive.id, viewBox: "0 0 24 24", fill: "none", xmlns: "http://www.w3.org/2000/svg", width: "1em", height: "1em" }, props),
      props.baseclassname !== undefined && create("path", Object.assign({ d: BOX + " " + ARROW, className: props.baseclassname }, LINE)),
      props.twotonedclassname !== undefined && create("path", Object.assign({ d: ARROW, className: props.twotonedclassname }, LINE)),
      props.fillclassname !== undefined && create("path", { d: FILLED, fill: "currentColor", className: props.fillclassname }));
  };
});
