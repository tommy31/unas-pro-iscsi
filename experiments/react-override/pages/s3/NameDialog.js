// Piece of the S3 page: the dialog that asks one name, for a new bucket and for a new folder.
// Drawn with: the dialog, the text field and the alert of Drive.
// Used by: pages/s3/BucketList.js ("Create Bucket"), pages/s3/BucketBrowser.js ("New Folder").
kit.define("pages/s3/NameDialog", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");

  // Draws the dialog: { title, question, label, action, check(name), onName(name), onClose }.
  // check returns what is wrong with a name, or nothing. onName returns a promise: the dialog stays
  // open while it runs and shows why it failed.
  return function NameDialog(props) {
    var name = React.useState("");
    var run = React.useState({ busy: false, failed: "" });
    var problem = props.check(name[0]);
    // Hands the name over, once.
    function confirm() {
      run[1]({ busy: true, failed: "" });
      props.onName(name[0]).catch(function (error) {
        run[1]({ busy: false, failed: error.message });
      });
    }
    return create(parts.Modal, {
      isOpen: true, title: props.title, size: "small", onRequestClose: props.onClose,
      actions: [
        { text: "Cancel", variant: "tertiary", onClick: props.onClose },
        { text: props.action, variant: "primary", disabled: Boolean(problem) || run[0].busy, onClick: confirm },
      ],
    }, create("div", { "data-unas-kit": drive.id, style: { display: "flex", flexDirection: "column", gap: "12px" } },
      create(parts.Text, { variant: "body-secondary" }, props.question),
      create(parts.Input, {
        label: props.label, value: name[0], autoFocus: true, isInvalid: Boolean(name[0]) && Boolean(problem),
        helpMessage: name[0] ? problem : "", onChange: name[1],
      }),
      run[0].failed ? create(parts.Alert, { type: "danger", text: run[0].failed }) : null));
  };
});
