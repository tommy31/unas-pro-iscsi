// Piece of the secrets page: what an open folder of the vault holds and does: the folder read, the
// rows checked, the search, the frame of a secret, the new secret and the deletions.
// Address: /drive/secrets/<folder>/…
// Reads: POST list, through pages/secrets/SecretsList.js, again after each change of the vault.
// Writes nothing itself: the frame asks for tickets (pages/secrets/FrameSession.js) and the removal deletes
// (pages/secrets/Removal.js).
// Used by: pages/secrets/SecretsBrowser.js.
kit.define("pages/secrets/BrowserState", function (drive) {
  var React = drive.React;
  var parts = drive.use("pages/s3/DriveParts");
  var paths = drive.use("pages/secrets/Paths");
  var secrets = drive.use("pages/secrets/SecretsList");
  var useFrameSession = drive.use("pages/secrets/FrameSession");

  // Writes a failed action as the notice of the page: the message is the one the API gave.
  function failure(error) {
    return { type: "danger", text: "Not done: " + error.message };
  }

  // Writes the number of rows of one kind, or the word the page shows until the folder is read.
  function countOf(rows, kind, state) {
    if (state !== "read") return state;
    return String(rows.filter(function (row) { return row.kind === kind; }).length);
  }

  // Holds the state of an open folder and the actions the page takes on it: { status, folder, ... } in, the model out.
  function useBrowserState(props) {
    var navigate = parts.useNavigate();
    var status = props.status;
    var folder = props.folder;
    var running = status.state === "running";
    var version = React.useState(0);
    var search = React.useState("");
    var picks = React.useState([]);
    var notice = React.useState(null);
    var naming = React.useState(false);
    var removing = React.useState(null);
    var narrow = React.useState(false);
    var editing = React.useState(null);
    var session = useFrameSession({ onSaved: savedFrame, onCancelled: stopEditing });
    var listed = drive.useLoad(function () {
      return running ? secrets.read(folder, status.kubernetesFolder) : Promise.resolve(null);
    }, folder + "|" + version[0] + "|" + running);
    React.useEffect(function () {
      if (listed.failed) drive.report("folder not listed", new Error(listed.failed));
    }, [listed.failed]);
    React.useEffect(function () {
      picks[1]([]);
      editing[1](null);
      session.close();
    }, [folder]);

    // Reads the folder again after a change of the vault.
    function changed() {
      version[1](function (count) { return count + 1; });
    }
    // Closes the editor once the service saved the secret; the rows checked stay as they are.
    function savedFrame() {
      editing[1](null);
      changed();
      notice[1]({ type: "success", text: "The secret is saved." });
    }
    function stopEditing() {
      editing[1](null);
    }
    // Checks these rows, and drops the frame of the row checked before.
    function select(list) {
      session.close();
      editing[1](null);
      picks[1](list);
    }
    function openFolder(path) {
      navigate(paths.addressOf(path));
    }
    function fail(error) {
      notice[1](failure(error));
    }
    // Asks the service for the values of a secret, in a view frame.
    function showValues(path) {
      session.request("view", path).catch(fail);
    }
    function view(path) {
      select([path]);
      showValues(path);
    }
    // Opens the editor of a secret: the frame of the edit, in the side panel.
    function edit(path) {
      session.close();
      picks[1]([path]);
      editing[1](path);
      session.request("edit", path).catch(fail);
    }
    // Creates the secret of the name typed in the open folder, and opens its editor.
    function newSecret(name) {
      naming[1](false);
      edit(folder + name);
      return Promise.resolve();
    }
    // Clears the rows checked after a deletion, and tells how it went.
    function removed(outcome) {
      session.close();
      editing[1](null);
      picks[1]([]);
      notice[1](outcome);
      changed();
    }

    var rows = listed.value ? listed.value.rows : [];
    var wanted = search[0].trim().toLowerCase();
    var state = !running || listed.failed ? "Not available" : (listed.value ? "read" : "\u2026");
    return {
      status: status, folder: folder, running: running, version: version[0],
      here: folder ? paths.nameOf(folder) : "Secrets",
      search: search[0], setSearch: search[1],
      notice: notice[0], listed: listed, rows: rows,
      shown: rows.filter(function (row) { return row.name.toLowerCase().indexOf(wanted) !== -1; }),
      summary: { secrets: countOf(rows, "secret", state), folders: countOf(rows, "folder", state) },
      picks: picks[0], narrow: narrow[0], setNarrow: narrow[1],
      naming: naming[0], removing: removing[0],
      editing: editing[0], frame: session.frame, frameRef: session.frameRef,
      viewing: session.frame && session.frame.mode === "view" && picks[0].length === 1 && session.frame.path === picks[0][0] ? session.frame : null,
      actions: {
        select: select, openFolder: openFolder, view: view, showValues: showValues, edit: edit, newSecret: newSecret, removed: removed,
        ask: function (list) { removing[1](list); },
        stopAsking: function () { removing[1](null); },
        askName: function () { naming[1](true); },
        stopNaming: function () { naming[1](false); },
        details: function (path) { select([path]); narrow[1](true); },
        closeNarrow: function () { narrow[1](false); },
        clearSearch: function () { search[1](""); },
      },
    };
  }

  return { useBrowserState: useBrowserState };
});
