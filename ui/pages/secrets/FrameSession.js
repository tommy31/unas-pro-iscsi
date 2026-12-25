// Piece of the secrets page: the one frame at a time that shows or edits the values of a secret.
// The page asks the service for a ticket (POST tickets, the path in the body), then points the frame at
// its address, which holds the ticket and the theme and nothing else. The page listens to the frame
// alone: a message counts when it comes from this frame and says "unas-secrets" (saved, cancelled,
// height). A view frame is dropped VIEW_MS after it was shown; the page never keeps a value.
// Reads: POST tickets, through pages/secrets/SecretsApi.js. Writes nothing.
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
  var HEIGHT = { start: 320, least: 80, most: 600 };

  // Returns the address of the frame that holds this ticket: the ticket and the theme, and no path.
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

  // Returns the hook of the page: the frame in view, the ref of its element, and the two ways to ask for one or to drop it.
  return function useFrameSession(handlers) {
    var frame = React.useState(null);
    var node = React.useRef(null);
    var turn = React.useRef(0);
    var latest = React.useRef(handlers);
    latest.current = handlers;

    // Drops the frame, and any ticket that is not answered yet.
    function close() {
      turn.current += 1;
      frame[1](null);
    }

    // Asks for a ticket for this path, and shows the frame it opens; an answer that comes too late is dropped.
    function request(mode, path) {
      turn.current += 1;
      var asked = turn.current;
      return api.send("POST", "tickets", { action: mode, path: path }).then(function (answer) {
        if (asked !== turn.current) return;
        frame[1]({ id: asked, mode: mode, path: path, src: srcOf(answer.ticket), height: HEIGHT.start });
      });
    }

    // Acts on what the frame says: its end, or the height it needs. A value never comes this way.
    function receive(data) {
      if (data.event === "height") {
        var height = heightOf(data.height);
        if (height !== null) frame[1](function (now) { return now ? Object.assign({}, now, { height: height }) : now; });
      } else if (data.event === "saved") {
        close();
        latest.current.onSaved();
      } else if (data.event === "cancelled") {
        close();
        latest.current.onCancelled();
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

    return { frame: frame[0], frameRef: node, request: request, close: close };
  };
});
