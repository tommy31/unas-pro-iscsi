// Piece of the S3 page: what the page says of an S3 server that does not run.
// Address: /drive/s3.
// Draws: for each state the API gives the server, a sentence and the commands that bring the server
// up, each with a button that copies it. The commands name the NAS by the address of this page.
// Drawn with: the notice of pages/s3/Layout.js, the text of Drive and the copy button of the kit (pages/s3/CopyButton.js).
// Used by: pages/s3/S3Page.js (the states it accepts), pages/s3/BucketList.js (the label and the steps).
kit.define("pages/s3/ServerState", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var CopyButton = drive.use("pages/s3/CopyButton");
  var layout = drive.use("pages/s3/Layout");
  var INSTALL = "bash /persistent/unas-iscsi/s3-install.sh";
  // What the page shows for each state: the colour of the status ball, the name beside it, the
  // title and the sentence above the commands, and the commands. "{nas}" stands for the SSH address of the NAS.
  // "absent" is the state of a NAS whose kit has no S3 API.
  var STATES = {
    running: { ball: "success", name: "Running", title: "", text: "", commands: [] },
    stopped: {
      ball: "danger", name: "Stopped", title: "S3 Server Stopped",
      text: "The S3 server is installed but does not answer. On the NAS, over SSH:",
      commands: ["systemctl status unas-s3", "journalctl -u unas-s3 -n 50"],
    },
    not_installed: {
      ball: "neutral", name: "Not Installed", title: "S3 Server Not Installed",
      text: "The settings name a shared drive, but the S3 server is not installed. From the workstation:",
      commands: ["ssh {nas} '" + INSTALL + "'"],
    },
    not_configured: {
      ball: "neutral", name: "Not Set Up", title: "S3 Server Not Set Up",
      text: "Create a shared drive for the buckets in Drive. In platform/nas/settings.env of unas-pro-kit, set S3_SHARE to its name " +
        "and S3_HOSTS to the addresses the clients will use. Then, from the workstation:",
      commands: ["./deploy.sh {nas}", "ssh {nas} '" + INSTALL + "'"],
    },
    error: {
      ball: "warning", name: "Error", title: "S3 Server Error",
      text: "The S3 server does not answer as expected. On the NAS, over SSH:",
      commands: [INSTALL, "journalctl -u unas-iscsid -u unas-s3 -n 50"],
    },
    absent: {
      ball: "neutral", name: "Not Installed", title: "S3 Server Not Installed",
      text: "The kit on this NAS has no S3 server. From the workstation, in unas-pro-kit:",
      commands: ["./deploy.sh {nas}", "ssh {nas} '" + INSTALL + "'"],
    },
  };

  // Draws the steps of a state: { state }, and { detail }, what the NAS says of it, when it says something.
  function Steps(props) {
    var known = STATES[props.state];
    var nas = "root@" + window.location.hostname;
    return create(layout.Notice, { file: drive.id, title: known.title },
      create(parts.Text, { variant: "body-primary" }, known.text),
      known.commands.map(function (command) {
        var line = command.replace("{nas}", nas);
        return create(layout.Row, { key: command },
          create("code", { style: { fontFamily: "monospace", fontSize: "13px", userSelect: "all" } }, line),
          create(CopyButton, { text: line, what: "Command" }));
      }),
      props.detail ? create(parts.Text, { variant: "body-secondary" }, "The NAS says: " + props.detail) : null);
  }

  return { STATES: STATES, Steps: Steps };
});
