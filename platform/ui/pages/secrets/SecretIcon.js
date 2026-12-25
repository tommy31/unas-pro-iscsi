// Piece of the secrets page: the drawing of a key, for an icon.
// Written as Drive writes the drawings of its own icons: every property it gets goes on the <svg>
// (class, size), and a shape is drawn only when Drive gives it a class: an outline, the head the
// two-tone variant tints, and the filled shape of the filled variant.
// Used by: pages/secrets/SecretsPage.js (the entry in the menu), pages/secrets/SecretTable.js (the rows).
kit.define("pages/secrets/SecretIcon", function (drive) {
  var create = drive.create;
  var HEAD = "M4 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0Z";
  var OUTLINE = HEAD + " M12 12h8.5M17.5 12v3M20.5 12v2";
  var FILLED = HEAD + " M11 11h9.5v2H19v2h-2v-2h-6Z";
  var LINE = { fill: "none", stroke: "currentColor", strokeWidth: 1, strokeLinecap: "round", strokeLinejoin: "round" };

  // Draws the key with the classes and the size an icon of Drive hands its drawing.
  return function SecretKey(props) {
    return create("svg", Object.assign({ "data-icon": "UnasKitSecretIcon", "data-unas-kit": drive.id, viewBox: "0 0 24 24", fill: "none", xmlns: "http://www.w3.org/2000/svg", width: "1em", height: "1em" }, props),
      props.baseclassname !== undefined && create("path", Object.assign({ d: OUTLINE, className: props.baseclassname }, LINE)),
      props.twotonedclassname !== undefined && create("path", { d: HEAD, fill: "currentColor", className: props.twotonedclassname }),
      props.fillclassname !== undefined && create("path", { d: FILLED, fill: "currentColor", className: props.fillclassname }));
  };
});
