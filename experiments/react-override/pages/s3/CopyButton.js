// Piece of the S3 page: a button that copies a text to the clipboard, with the copy icon of Drive.
// Drawn with: the icon button and the icon "CopyIcon" of Drive.
// Used by: pages/s3/BucketDetails.js (endpoint, bucket, access key), pages/s3/ItemDetails.js (key of a row).
kit.define("pages/s3/CopyButton", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  // How long the button says that the text is copied, in milliseconds.
  var SHOWN = 2000;

  // Draws the button. Its label names what it copies ("Copy Key"), then says it is copied ("Key Copied").
  return function CopyButton(props) {
    var copied = React.useState(false);
    React.useEffect(function () {
      if (!copied[0]) return undefined;
      var timer = setTimeout(function () { copied[1](false); }, SHOWN);
      return function () { clearTimeout(timer); };
    }, [copied[0]]);
    // Copies the text, and reports a browser that refuses.
    function copy() {
      navigator.clipboard.writeText(props.text).then(function () {
        copied[1](true);
      }, function (error) {
        drive.report("text not copied", error);
      });
    }
    return create(parts.IconButton, {
      "data-unas-kit": drive.id, "aria-label": copied[0] ? props.what + " Copied" : "Copy " + props.what,
      size: "xsmall", variant: "tertiary-neutral", onPress: copy,
    }, create(parts.icons.copy, { size: 20 }));
  };
});
