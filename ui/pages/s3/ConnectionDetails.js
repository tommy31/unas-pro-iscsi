// Piece of the S3 page: the side panel "Connection Details", what an S3 client needs to reach the server.
// Address: /drive/s3, over the right of the table of the buckets.
// Screen of Drive it follows: the panel of a LUN, on the right of the LUN list (/drive/iscsi/luns/<id>).
// Opened by: the link "Connection Details" of the group "S3 Server" (pages/s3/BucketList.js).
// Draws: the panel with its title and its cross, and in a card the state of the server and where its
// buckets are; while it runs, its endpoints, its access key IDs, where its secret is kept, its
// certificate to download, and an example for the AWS CLI.
// The secret access key is never shown: the API of the kit does not give it.
// Drawn with: the side panel, the panel card, the text and the button of Drive, and the copy button of the kit.
// Reads: the state of the server its caller read (ext/s3/status). Links to: ext/s3/certificate.
kit.define("pages/s3/ConnectionDetails", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/s3/Paths");
  var server = drive.use("pages/s3/ServerState");
  var layout = drive.use("pages/s3/Layout");
  var CopyButton = drive.use("pages/s3/CopyButton");
  // The lines of the card, one under the other.
  var Lines = parts.styled.div.withConfig({ displayName: "UnasKitS3ConnectionDetails__Lines" })(["display:flex;flex-direction:column;gap:12px;"]);
  var SECRET = "Kept on the NAS in /persistent/unas-iscsi/s3/auth.env, next to its ID. This page never shows it.";

  // Draws one line: a label, then its value, with a button that copies it when asked.
  function line(label, value, copied) {
    return create("div", { key: label + value, style: { display: "flex", flexDirection: "column", gap: "2px" } },
      create(parts.Text, { variant: "body-secondary" }, label),
      create(layout.Row, null,
        create(parts.Text, { variant: "body-primary" }, value),
        copied ? create(CopyButton, { text: value, what: label }) : null));
  }

  // Returns the commands that list the buckets with the AWS CLI, the secret left to fill in.
  function example(status) {
    return [
      "export AWS_ACCESS_KEY_ID='" + status.keyIds[0] + "' AWS_SECRET_ACCESS_KEY='<secret access key>'",
      "export AWS_CA_BUNDLE=\"$PWD/unas-s3.crt\" AWS_DEFAULT_REGION=us-east-1",
      "export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required",
      "aws --endpoint-url " + status.endpoints[0] + " s3 ls",
    ].join("\n");
  }

  // Returns the lines of a server a client can reach.
  function client(status) {
    var commands = example(status);
    return status.endpoints.map(function (endpoint) { return line("Endpoint", endpoint, true); }).concat(
      [line("Addressing", "Path-style (the bucket goes in the path), any region", false)],
      status.keyIds.map(function (id) { return line("Access Key ID", id, true); }),
      [
        line("Secret Access Key", SECRET, false),
        line("Certificate", "Self-signed, valid until " + paths.formatDay(status.certificateExpires) + ". Every client needs it.", false),
        create("div", { key: "certificate" },
          create(parts.Button, { variant: "inline", href: paths.browserAddress(paths.API + "certificate"), download: "unas-s3.crt" }, "Download Certificate")),
        create("div", { key: "example", style: { display: "flex", flexDirection: "column", gap: "2px" } },
          create(layout.Row, null, create(parts.Text, { variant: "body-secondary" }, "AWS CLI Example"), create(CopyButton, { text: commands, what: "Example" })),
          create("pre", { style: { margin: 0, fontFamily: "monospace", fontSize: "12px", whiteSpace: "pre-wrap", wordBreak: "break-all" } }, commands)),
      ]);
  }

  // Returns the lines of the card for this state of the server.
  function linesOf(status) {
    var lines = [line("State", server.STATES[status.state].name, false)];
    if (status.share) lines.push(line("Folder of the Buckets", status.share + "/" + status.folder + " in Drive: each folder in it is a bucket", false));
    if (status.state !== "running" && status.detail) lines.push(line("Cause", status.detail, false));
    if (status.state === "running" && status.keyIds.length) lines = lines.concat(client(status));
    return lines;
  }

  // Draws the panel: { status }, the state of the S3 server as the API gives it, { open } and { onClose }.
  // It stays drawn while it is out, so that it slides; its card is drawn only while it is in.
  return function ConnectionDetails(props) {
    return create(parts.SidePanel, { in: props.open, onClose: props.onClose, header: "Connection Details" },
      props.open ? create(parts.Card, { defaultIsOpen: true }, create(Lines, { "data-unas-kit": drive.id }, linesOf(props.status))) : null);
  };
});
