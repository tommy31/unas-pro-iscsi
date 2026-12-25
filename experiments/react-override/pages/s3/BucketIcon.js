// Piece of the kit: the drawing of a bucket, for an icon.
// Written as Drive writes the drawings of its own icons: every property it gets goes on the <svg>
// (class, size), and a shape is drawn only when Drive gives it a class: an outline, the shape the
// two-tone variant tints, and the shape of the filled variant.
// Used by: pages/s3/S3Page.js, as the icon of the S3 entry in the menu of Drive.
kit.define("pages/s3/BucketIcon", function (drive) {
  var create = drive.create;
  var RIM = "M4.5 6.5C4.5 5.1 7.9 4 12 4s7.5 1.1 7.5 2.5S16.1 9 12 9 4.5 7.9 4.5 6.5Z";
  var SIDES = "M4.5 6.5 6.4 17.6C6.7 19 9.1 20 12 20s5.3-1 5.6-2.4L19.5 6.5";
  var BODY = "M4.5 6.5C4.5 7.9 7.9 9 12 9s7.5-1.1 7.5-2.5L17.6 17.6C17.3 19 14.9 20 12 20s-5.3-1-5.6-2.4Z";
  var LINE = { fill: "none", stroke: "currentColor", strokeWidth: 1, strokeLinecap: "round", strokeLinejoin: "round" };

  // Draws the bucket with the classes and the size an icon of Drive hands its drawing.
  return function Bucket(props) {
    return create("svg", Object.assign({ "data-icon": "UnasKitBucketIcon", "data-unas-kit": drive.id, viewBox: "0 0 24 24", fill: "none", xmlns: "http://www.w3.org/2000/svg", width: "1em", height: "1em" }, props),
      props.baseclassname !== undefined && create("path", Object.assign({ d: RIM + SIDES, className: props.baseclassname }, LINE)),
      props.twotonedclassname !== undefined && create("path", { d: BODY, fill: "currentColor", className: props.twotonedclassname }),
      props.fillclassname !== undefined && create("path", { d: RIM + BODY, fill: "currentColor", className: props.fillclassname }));
  };
});
