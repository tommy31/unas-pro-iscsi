// Screen of Drive: the editor of a host group (/drive/iscsi/host-groups/<id>).
// Source file of Drive: HostGroupEditor (class "HostGroupEditor__PanelContent").
// Place: the fields of the editor, after the last one.
// Adds: a field "CHAP Authentication" for a host group the NAS has: whether the hosts of the group
// must log in with a user name and a secret, changed in an inline editor of Drive.
// Reads and writes: the CHAP setting of the host group, through the API of the kit. The secret is
// sent and never read back.
kit.override("drive/iscsi/HostGroupEditor", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var controls = drive.use("drive/iscsi/Controls");
  // The name Drive gives the fields of the editor: it comes from its source file and stays in production.
  var CONTENT = "HostGroupEditor__PanelContent";
  // The address of the editor of one host group, as the router of Drive writes it.
  var ADDRESS = /\/iscsi\/host-groups\/([^/]+)\/?$/;
  var MODES = [{ id: "off", label: "Not Required" }, { id: "on", label: "Required" }];
  // What the API accepts, told before it refuses.
  var USERNAME = /^[^\s"'\\]{1,63}$/;
  var SECRET = /^[^\s"'\\]{12,32}$/;

  // Draws the editor of the CHAP setting. Properties: path (of the setting in the API), chap (the
  // setting as the NAS has it), onClose, onDone.
  function Chap(props) {
    var ui = controls.parts();
    var mode = React.useState(props.chap.enabled ? "on" : "off");
    var username = React.useState(props.chap.username);
    var secret = React.useState("");
    var change = controls.useChange(props.onDone);
    var on = mode[0] === "on";
    var usernameRefused = on && !USERNAME.test(username[0]);
    var secretRefused = on && !SECRET.test(secret[0]);
    // Returns a text field of the editor.
    function field(label, state, type, invalid) {
      return create(ui.Input, {
        full: true, variant: "secondary", type: type, label: label, value: state[0], invalid: invalid,
        onChange: function (event) { state[1](event.target.value || ""); },
      });
    }
    return create(controls.Editor, {
      title: "CHAP Authentication",
      // Nothing to save while CHAP stays off, or while a credential is missing.
      blocked: change.busy || usernameRefused || secretRefused || (!on && !props.chap.enabled),
      failed: change.failed,
      onClose: props.onClose,
      onSave: function () {
        var asked = on ? { enabled: true, username: username[0], secret: secret[0] } : { enabled: false, username: "", secret: "" };
        change.run(function () { return drive.api.send("PATCH", props.path, asked); });
      },
    },
    create(controls.Choice, { label: "CHAP", value: mode[0], options: MODES, onChange: mode[1] }),
    on ? field("User Name", username, "text", username[0] && usernameRefused ? "1 to 63 characters, without space, quote or backslash" : "") : null,
    on ? field("Secret", secret, "password", secret[0] && secretRefused ? "12 to 32 characters, without space, quote or backslash" : "") : null,
    on ? create(ui.Text, { variant: "body-secondary" }, "Every host of the group logs in with these credentials. Hosts that are connected present them at their next login.") : null);
  }

  // Draws the field "CHAP Authentication" of one host group, and nothing for a group the NAS does
  // not have yet. Properties: group (the id of the host group).
  function Field(props) {
    var ui = controls.parts();
    var path = "ext/host-groups/" + props.group + "/chap";
    var loaded = drive.useLoad(function () { return drive.api.read(path); }, props.group);
    var open = React.useState(false);
    if (loaded.failed) return create("div", { "data-unas-kit": drive.id }, create(ui.Text, { variant: "body-secondary" }, "CHAP: " + loaded.failed));
    if (!loaded.value) return null;
    var chap = loaded.value;
    return create("div", { "data-unas-kit": drive.id },
      create(ui.Row, { gap: "8px", withSpaceBetween: true },
        create(ui.Text, { variant: "body-primary", size: "medium" }, "CHAP Authentication"),
        create(ui.Link, { fontSize: "medium", onClick: function () { open[1](true); } }, chap.enabled ? "Required, user " + chap.username : "Not Required")),
      open[0] ? create(Chap, {
        path: path, chap: chap,
        onClose: function () { open[1](false); },
        onDone: function () { open[1](false); loaded.again(); },
      }) : null);
  }

  return {
    applies: function (type) { return type.displayName === CONTENT && ADDRESS.test(window.location.pathname); },
    change: function (props, children) {
      var group = ADDRESS.exec(window.location.pathname)[1];
      return { children: drive.listOf(children).concat([drive.fence("CHAP not drawn", create(Field, { group: group }), "unas-kit-chap-" + group)]) };
    },
  };
});
