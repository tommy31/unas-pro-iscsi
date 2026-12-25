// Piece of the secrets page: the frame in which the secrets service shows a value, or holds the field of a value to edit.
// The only place a value is drawn: the page itself never asks for one, and the frame runs in a sandbox
// without the page's origin. Its height is the one the frame asks for (pages/secrets/FrameSession.js).
// Used by: pages/secrets/SecretDetails.js (the line of the value of a secret), pages/secrets/SecretEditor.js (the value field).
kit.define("pages/secrets/ValueFrame", function (drive) {
  var create = drive.create;

  // Draws the frame: { frame: { id, mode, src, height }, frameRef } where frameRef is the ref of the page's frame session.
  return function ValueFrame(props) {
    var frame = props.frame;
    return create("iframe", {
      key: frame.id, ref: props.frameRef, title: "Secret values", src: frame.src,
      sandbox: "allow-scripts allow-forms", allow: "clipboard-write", referrerPolicy: "no-referrer",
      "data-unas-kit": drive.id, "data-mode": frame.mode,
      style: { width: "100%", height: frame.height + "px", border: "0", display: "block", background: "transparent" },
    });
  };
});
