// Piece of the secrets page: what the vault holds and does on the page: the list read, the search, the
// secret whose panel is open, the value shown, the editor that creates or edits a secret, the deletion.
// Address: /drive/secrets.
// Reads: POST list {}, through pages/secrets/SecretsList.js, again after each change of the vault.
// Writes nothing itself: the value field asks for tickets and saves (pages/secrets/FrameSession.js) and the
// removal deletes (pages/secrets/Removal.js).
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/BrowserState", function (drive) {
  var React = drive.React;
  var paths = drive.use("pages/secrets/Paths");
  var secrets = drive.use("pages/secrets/SecretsList");
  var useFrameSession = drive.use("pages/secrets/FrameSession");

  // Writes a failed action as the notice of the page: the message is the one the API gave.
  function failure(error) {
    return { type: "danger", text: "Not done: " + error.message };
  }

  // Holds the state of the page and the actions it takes on the vault: { status, onRefresh() } in, the model out.
  function useBrowserState(props) {
    var status = props.status;
    var running = status.state === "running";
    var version = React.useState(0);
    var search = React.useState("");
    // The secret whose panel is open: its name, or "" when no secret is open.
    var selected = React.useState("");
    var notice = React.useState(null);
    // The editor that creates or edits a secret: { mode: "create" | "edit", name, saving }, or null.
    var panel = React.useState(null);
    var session = useFrameSession({ onSaved: savedFrame, onRefused: refusedFrame });
    var listed = drive.useLoad(function () {
      return running ? secrets.read() : Promise.resolve(null);
    }, version[0] + "|" + running);
    React.useEffect(function () {
      if (listed.failed) drive.report("list not read", new Error(listed.failed));
    }, [listed.failed]);

    // Reads the list again after a change of the vault.
    function changed() {
      version[1](function (count) { return count + 1; });
    }
    // Leaves the editor: its value field is dropped with it. The secret that was open stays open.
    function leaveEditor() {
      panel[1](null);
      session.close();
    }
    // Closes the side panel, whatever it shows.
    function close() {
      leaveEditor();
      selected[1]("");
    }
    // The value is saved: the editor closes and the list is read again.
    function savedFrame() {
      leaveEditor();
      changed();
      notice[1]({ type: "success", text: "The secret is saved." });
    }
    // The service refused the save: the field keeps the value and the page may save again.
    function refusedFrame() {
      panel[1](function (now) { return now ? Object.assign({}, now, { saving: false }) : now; });
    }
    // Opens the panel of a secret, and drops the editor and the value shown for the one open before.
    function open(name) {
      leaveEditor();
      selected[1](name);
    }
    // Tells that an action failed, in the notice of the page.
    function fail(error) {
      notice[1](failure(error));
    }
    // Asks the service for the value of a secret, in a view frame.
    function showValue(name) {
      session.show("view", name).catch(fail);
    }
    // Opens the editor that creates a secret: an empty value field, asked for when the editor opens.
    function openCreate() {
      selected[1]("");
      panel[1]({ mode: "create", name: "", saving: false });
      session.show("compose").catch(fail);
    }
    // Opens the editor of a secret: its name is fixed, and its value field holds the current value.
    function openEdit(name) {
      panel[1]({ mode: "edit", name: name, saving: false });
      session.show("edit", name).catch(fail);
    }
    // Types the name of a new secret in the editor.
    function setName(name) {
      panel[1](function (now) { return now ? Object.assign({}, now, { name: name }) : now; });
    }
    // Sends the value to the service, which saves it: a new secret must not exist yet.
    function save() {
      var mode = panel[0].mode;
      panel[1](function (now) { return Object.assign({}, now, { saving: true }); });
      session.save(panel[0].name, mode === "create").catch(function (error) {
        refusedFrame();
        fail(error);
      });
    }
    // Closes the panel of a secret after its deletion, says so, and reads the list again.
    function removed(name) {
      close();
      notice[1]({ type: "success", text: "The secret " + name + " is deleted." });
      changed();
    }
    // Reads the state of the vault and its list again.
    function refresh() {
      props.onRefresh();
      changed();
    }

    var rows = listed.value ? listed.value.rows : [];
    var wanted = search[0].trim().toLowerCase();
    var names = rows.map(function (row) { return row.name; });
    var editing = panel[0];
    var canSave = Boolean(editing) && Boolean(session.frame) && session.frame.filled === true && !editing.saving &&
      (editing.mode === "edit" || (paths.problemOf(editing.name) === "" && names.indexOf(editing.name) === -1));
    return {
      status: status, running: running, version: version[0],
      listed: listed, rows: rows, names: names,
      shown: rows.filter(function (row) { return row.name.toLowerCase().indexOf(wanted) !== -1; }),
      search: search[0], setSearch: search[1],
      notice: notice[0], selected: selected[0],
      panel: editing, canSave: canSave, frame: session.frame, frameRef: session.frameRef,
      viewing: session.frame && session.frame.mode === "view" && session.frame.name === selected[0] ? session.frame : null,
      actions: {
        open: open, close: close, showValue: showValue, openCreate: openCreate, openEdit: openEdit,
        setName: setName, save: save, cancel: leaveEditor, removed: removed, fail: fail, refresh: refresh,
        clearSearch: function () { search[1](""); },
      },
    };
  }

  return { useBrowserState: useBrowserState };
});
