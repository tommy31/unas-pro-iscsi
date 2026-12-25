// Piece of the secrets page: the one value field at a time, which the secrets service draws inside a
// side panel of the page: a view of a value, an empty field for a new secret, or the field of an edit.
// The page asks the service for a ticket (POST tickets, the name in the body, never in an address), then
// points the frame at its address, which holds the ticket and the theme and nothing else. The page
// listens to the frame alone: a message counts when it comes from this frame and says "unas-secrets".
// The page saves by sending a save ticket to the frame (postMessage to the frame alone); the frame saves
// itself and tells the page "saved" or "refused"; it tells "filled" on each change, so the page knows
// when a value is there. A view frame is dropped VIEW_MS after it was shown; the page never keeps a value.
// The restore of a backup goes the same way: the frame holds a file field, and the page hands it a restore
// ticket; the page never reads the file.
// Reads: POST tickets, through pages/secrets/SecretsApi.js. Writes nothing but the save message.
// Used by: pages/secrets/BrowserState.js.
kit.define("pages/secrets/FrameSession", function (drive) {
  var React = drive.React;
  var api = drive.use("pages/secrets/SecretsApi");
  var paths = drive.use("pages/secrets/Paths");
  // How long a view frame stays on the page after it was shown, in milliseconds.
  var VIEW_MS = 60000;
  // The theme the frame draws in. The theme of Drive is not read yet, so the light one is always asked.
  var THEME = "light";
  var SOURCE = "unas-secrets";
  var PAGE_SOURCE = "unas-secrets-page";
  // The heights of the frame, in pixels: the field (its label and one line) and the line of a view, as the
  // service draws them before it tells its own height; then the range a frame may ask for.
  var HEIGHT = { field: 52, view: 20, least: 20, most: 600 };

  // Returns the address of the frame that holds this ticket: the ticket and the theme, and no name.
  function srcOf(ticket) {
    return paths.API + "frame?ticket=" + encodeURIComponent(ticket) + "&theme=" + THEME;
  }

  // Returns the height a frame may take, clamped to its range, or null when the value is not a number.
  function heightOf(value) {
    if (typeof value !== "number" || !isFinite(value)) return null;
    return Math.min(HEIGHT.most, Math.max(HEIGHT.least, Math.round(value)));
  }

  // Tells whether a message comes from the frame of this page and speaks for the secrets service.
  function fromFrame(event, node) {
    return Boolean(node.current && node.current.contentWindow) && event.source === node.current.contentWindow &&
      Boolean(event.data) && event.data.source === SOURCE;
  }

  // Returns the body of a ticket request: a compose and a restore name nothing, the other actions name the secret.
  function bodyOf(mode, name, mustBeNew) {
    if (mode === "compose" || mode === "restore") return { action: mode };
    if (mode === "save") return { action: mode, name: name, mustBeNew: mustBeNew };
    return { action: mode, name: name };
  }

  // Returns the hook of the page: the frame in view, the ref of its element, and the ways to show one, to save, or to drop it.
  return function useFrameSession(handlers) {
    var frame = React.useState(null);
    var node = React.useRef(null);
    var turn = React.useRef(0);
    // The mode of the frame shown, for the listener of the window, which keeps the first drawing of this hook.
    var shown = React.useRef("");
    var latest = React.useRef(handlers);
    latest.current = handlers;

    // Drops the frame, and any ticket that is not answered yet.
    function close() {
      turn.current += 1;
      frame[1](null);
    }

    // Asks for a ticket and shows the frame it opens; an answer that comes too late is dropped.
    function show(mode, name) {
      turn.current += 1;
      var asked = turn.current;
      return api.send("POST", "tickets", bodyOf(mode, name)).then(function (answer) {
        if (asked !== turn.current) return;
        shown.current = mode;
        frame[1]({ id: asked, mode: mode, name: name, src: srcOf(answer.ticket), height: mode === "view" ? HEIGHT.view : HEIGHT.field, filled: false });
      });
    }

    // Asks for the ticket of this body and hands it to the frame, which sends what its field holds.
    function submit(body) {
      var target = node.current && node.current.contentWindow;
      if (!target) return Promise.reject(new Error("the value field is not shown"));
      return api.send("POST", "tickets", body).then(function (answer) {
        target.postMessage({ source: PAGE_SOURCE, event: "save", ticket: answer.ticket }, "*");
      });
    }

    // Has the frame save the value it holds under this name.
    function save(name, mustBeNew) {
      return submit(bodyOf("save", name, mustBeNew));
    }

    // Has the frame send the backup file it holds.
    function restore() {
      return submit(bodyOf("restore"));
    }

    // Acts on what the frame says: its height, whether it holds a value, or the end of a save.
    function receive(data) {
      if (data.event === "height") {
        var height = heightOf(data.height);
        if (height !== null) frame[1](function (now) { return now ? Object.assign({}, now, { height: height }) : now; });
      } else if (data.event === "filled") {
        frame[1](function (now) { return now ? Object.assign({}, now, { filled: data.filled === true }) : now; });
      } else if (data.event === "saved") {
        var mode = shown.current;
        close();
        latest.current.onSaved(mode);
      } else if (data.event === "refused") {
        latest.current.onRefused();
      }
    }

    React.useEffect(function () {
      function onMessage(event) {
        if (fromFrame(event, node)) receive(event.data);
      }
      window.addEventListener("message", onMessage);
      return function () { window.removeEventListener("message", onMessage); };
    }, []);

    // Drops a view frame VIEW_MS after it was shown: the timer restarts only when another frame is shown.
    var viewing = frame[0] && frame[0].mode === "view" ? frame[0].id : 0;
    React.useEffect(function () {
      if (!viewing) return undefined;
      var timer = setTimeout(close, VIEW_MS);
      return function () { clearTimeout(timer); };
    }, [viewing]);

    return { frame: frame[0], frameRef: node, show: show, save: save, restore: restore, close: close };
  };
});
