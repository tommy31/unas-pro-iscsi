// Piece of the secrets page: what the vault holds and does on the page: the list read, the rows checked,
// the search, the side panel of a secret (its value, its editor, its creation), the deletions.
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

  // Writes the number of secrets, or the word the page shows until the list is read.
  function countOf(listed, running) {
    if (!running || listed.failed) return "Not available";
    return listed.value ? String(listed.value.rows.length) : "\u2026";
  }

  // Holds the state of the page and the actions it takes on the vault: { status } in, the model out.
  function useBrowserState(props) {
    var status = props.status;
    var running = status.state === "running";
    var version = React.useState(0);
    var search = React.useState("");
    var picks = React.useState([]);
    var notice = React.useState(null);
    var removing = React.useState(null);
    var narrow = React.useState(false);
    // The side panel that creates or edits a secret: { mode: "create" | "edit", name, saving }, or null.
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
    // Closes the panel: its value field is dropped with it.
    function closePanel() {
      panel[1](null);
      session.close();
    }
    // The value is saved: the panel closes, the list is read again, and the new secret is checked.
    function savedFrame() {
      var name = panel[0] ? panel[0].name : "";
      closePanel();
      changed();
      notice[1]({ type: "success", text: "The secret is saved." });
      if (name) picks[1]([name]);
    }
    // The service refused the save: the field keeps the value and the page may save again.
    function refusedFrame() {
      panel[1](function (now) { return now ? Object.assign({}, now, { saving: false }) : now; });
    }
    // Checks these rows, and closes the panel and the value field of the row checked before.
    function select(list) {
      closePanel();
      picks[1](list);
    }
    function fail(error) {
      notice[1](failure(error));
    }
    // Asks the service for the value of a secret, in a view frame.
    function showValue(name) {
      session.show("view", name).catch(fail);
    }
    function view(name) {
      select([name]);
      showValue(name);
    }
    // Opens the panel that creates a secret: an empty value field, asked for when the panel opens.
    function openCreate() {
      picks[1]([]);
      panel[1]({ mode: "create", name: "", saving: false });
      session.show("compose").catch(fail);
    }
    // Opens the panel that edits a secret: its name is fixed, and its value field holds the current value.
    function openEdit(name) {
      picks[1]([name]);
      panel[1]({ mode: "edit", name: name, saving: false });
      session.show("edit", name).catch(fail);
    }
    // Types the name of a new secret in the panel.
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
    // Clears the rows checked after a deletion, and tells how it went.
    function removed(outcome) {
      closePanel();
      picks[1]([]);
      notice[1](outcome);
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
      summary: { secrets: countOf(listed, running) },
      search: search[0], setSearch: search[1],
      notice: notice[0], picks: picks[0], narrow: narrow[0], removing: removing[0],
      panel: editing, canSave: canSave, frame: session.frame, frameRef: session.frameRef,
      viewing: session.frame && session.frame.mode === "view" && picks[0].length === 1 && session.frame.name === picks[0][0] ? session.frame : null,
      actions: {
        select: select, view: view, showValue: showValue, openCreate: openCreate, openEdit: openEdit,
        setName: setName, save: save, close: closePanel, removed: removed,
        ask: function (list) { removing[1](list); },
        stopAsking: function () { removing[1](null); },
        details: function (name) { select([name]); narrow[1](true); },
        closeNarrow: function () { narrow[1](false); },
        clearSearch: function () { search[1](""); },
      },
    };
  }

  return { useBrowserState: useBrowserState };
});
