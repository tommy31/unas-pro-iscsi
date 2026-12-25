// unas-pro-kit S3 page of the UniFi Drive web UI. Not shipped by Ubiquiti.
// Adds an S3 entry to the navigation rail of Drive, next to iSCSI, and shows a
// page over the content of Drive: the state of the S3 server, its buckets and
// what they hold, in the layout and the look of the iSCSI screen of Drive.
// The page has its own addresses: /drive/s3, /drive/s3/<bucket>/ and
// /drive/s3/<bucket>/<folder>/. Drive has no route for them and sends the
// browser to one of its own pages when it sees one, so it must never see one.
// Two things outside this script make that possible:
// - the loader that nginx appends to the script of Drive sets a guard before
//   Drive starts: while the address is one of the S3 page, the guard keeps the
//   history events (popstate, and the pushstate and replacestate events that
//   UniFi OS adds) from Drive, and sends "unas-s3-history" instead. Without
//   the guard this script adds nothing to Drive.
// - a reload or a link cannot work that way, because Drive would start on an
//   address it does not know: nginx answers /drive/s3/... with a redirect to a
//   page of Drive and carries the address asked for in the fragment; the page
//   takes it back from there once Drive is up.
// The script stands alone: it shares nothing with the iSCSI extension script.
(function () {
  "use strict";
  if (window.unasS3Page) {
    return;
  }
  window.unasS3Page = true;

  var API = "/proxy/drive/api/v2/iscsi/ext/s3/";
  // The address of the page. A bucket and a folder come after it, each part percent-encoded.
  var HOME = "/drive/s3";
  var PAGE_ID = "unas-s3-page";
  var MARK = "data-unas-s3";
  var RAIL = 'nav[data-uic-component="NavigationRoot"]';
  // The link of an entry of the rail. Drive names it after its tooltip, not as a navigation link: its role is what tells it.
  var RAIL_LINK = '[data-uic-component="NavigationEntry"] > [role="link"]';
  // What the loader sets once its guard keeps the history events of the S3 addresses from Drive, and the event the guard sends instead.
  var GUARD = "unasS3Guard";
  var GUARD_EVENT = "unas-s3-history";
  var FONT = "font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif";
  // Seconds before the button of a removal dialog works, as in the dialogs of Drive.
  var REMOVAL_WAIT = 5;
  // Milliseconds a toast stays, as the copied mark of Drive.
  var TOAST_TIME = 3000;
  // The service deletes at most this many objects in one call.
  var MAX_PURGE = 1000;
  var MUTED = "#50565e";
  var GOOD = "#1f8a4c";
  var BAD = "#c62d2d";
  // What Drive sets on the link of an entry, which the copy must not keep.
  var LINK_STATES = ["data-active", "data-hovered", "data-pressed", "data-focused", "data-focus-visible", "aria-current", "aria-describedby", "href", "id"];
  var BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
  var STATES = {
    running: { ball: "success", label: "Running", steps: [] },
    stopped: {
      ball: "danger", label: "Stopped",
      steps: ["The S3 server is installed but does not answer. On the NAS, over SSH:", "systemctl status unas-s3", "journalctl -u unas-s3 -n 50"]
    },
    not_installed: {
      ball: "neutral", label: "Not Installed",
      steps: ["The settings name a shared drive, but the server is not installed. On the NAS, over SSH:", "bash /persistent/unas-iscsi/s3-install.sh"]
    },
    not_configured: {
      ball: "neutral", label: "Not Set Up",
      steps: ["Create a shared drive for the buckets in Drive. In platform/nas/settings.env of unas-pro-kit, set S3_SHARE to its name and " +
        "S3_HOSTS to the addresses the clients will use. Then, from the workstation:", "./deploy.sh root@<address of the NAS>",
        "ssh root@<address of the NAS> 'bash /persistent/unas-iscsi/s3-install.sh'"]
    },
    error: { ball: "warning", label: "Error", steps: ["On the NAS, over SSH:", "bash /persistent/unas-iscsi/s3-install.sh", "journalctl -u unas-iscsid -u unas-s3 -n 50"] }
  };
  var csrfToken = "";
  // Whether the service lets this user use the S3 page. Until then nothing is added to Drive.
  var usable = false;
  // The address the page shows, or null while it is closed.
  var shown = null;
  // The address of the page of Drive below the S3 page: where leaving the S3 page goes back to.
  var under = "";
  // The parts of the open page: root, side, main, strip, status, and the number of the drawing they hold.
  var view = null;
  var closeDialog = null;
  // The upload that runs, if any.
  var transfer = null;
  // The tree of the bucket shown: the levels read (lists), the folders open, the rows checked (picked, by path),
  // the row that holds the focus, and the folder the address last revealed.
  var tree = null;
  // What the page knows and shows: the state last read, the text searched, the groups that are folded, the panel.
  // usage holds the size of the buckets already measured, by name, until they change or the user refreshes.
  var state = { status: null, buckets: [], failure: "", search: "", folded: {}, panel: false, usage: {} };
  // Drawings of the icons of the page, each on a square grid of the given size.
  var ICONS = {
    search: { size: 16, shapes: ["M7 12.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z", "m11 11 3.5 3.5"] },
    plus: { size: 20, shapes: ["M10 17.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15Z", "M10 6.5v7M6.5 10h7"] },
    chevron: { size: 20, shapes: ["m5.5 12 4.5-4.5 4.5 4.5"] },
    // The folder, the plus, the minus and the check of Drive's tree (FolderIcon, AddSecondaryIcon, MinusSecondaryIcon, CheckIcon, outline).
    folder: { size: 20, filled: true, shapes: ["M2 5a1 1 0 0 1 1-1h2.604a1 1 0 0 1 .72.305l.658.682H15a1 1 0 0 1 1 1V6H4.115c-.522 0-.973.362-1.086.871L2 11.5V5Zm2.802 2a1 1 0 0 0-.976.783l-1.556 7A1 1 0 0 0 3.247 16h11.95a1 1 0 0 0 .977-.783l1.556-7A1 1 0 0 0 16.753 7H4.803Z"] },
    add: { size: 20, filled: true, shapes: ["M10.5 10.5v3c0 .28-.22.5-.5.5s-.5-.22-.5-.5v-3h-3c-.28 0-.5-.22-.5-.5s.22-.5.5-.5h3v-3c0-.28.22-.5.5-.5s.5.22.5.5v3h3c.28 0 .5.22.5.5s-.22.5-.5.5h-3Z"] },
    minus: { size: 20, filled: true, shapes: ["M13.5 9.5h-7a.5.5 0 0 0 0 1h7a.5.5 0 0 0 0-1Z"] },
    check: { size: 20, filled: true, shapes: ["M8.575 12.318 6.279 9.612a.724.724 0 0 0-1.104.937l2.07 2.441.07.08.499.587a1 1 0 0 0 1.525 0l5.486-6.466a.724.724 0 0 0-1.103-.937l-5.147 6.064Z"] },
    file: { size: 16, shapes: ["M4 1.5h5.5L13 5v8.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z", "M9.5 1.5V5H13"] },
    // The copy icon of Drive (CopyIcon, outline).
    copy: { size: 20, filled: true, shapes: ["M6.5 4H16v9.5a.5.5 0 0 0 1 0V4a1 1 0 0 0-1-1H6.5a.5.5 0 0 0 0 1ZM4 6h10v10H4V6ZM3 6a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6Z"] },
    bucket: { size: 24, shapes: ["M4.5 6.5C4.5 5.1 7.9 4 12 4s7.5 1.1 7.5 2.5S16.1 9 12 9 4.5 7.9 4.5 6.5Z", "M4.5 6.5 6.4 17.6C6.7 19 9.1 20 12 20s5.3-1 5.6-2.4L19.5 6.5"] }
  };

  // Reads an answer of the service: its document, or an error that carries the
  // HTTP status and what the service said.
  function answerOf(status, text) {
    var data = null;
    try {
      data = JSON.parse(text);
    } catch (notJSON) {
      data = null;
    }
    if (status === 200 && data !== null) {
      return data;
    }
    var failure = new Error(data && data.err && data.err.msg ? data.err.msg : "HTTP " + status);
    failure.status = status;
    throw failure;
  }

  // Calls the S3 API of unas-iscsid with the session of the user and returns its answer.
  // UniFi OS gives the CSRF token of the session in a header of each answer.
  function call(method, path, body) {
    var options = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (method !== "GET") {
      options.headers["X-CSRF-Token"] = csrfToken;
    }
    if (body) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    return fetch(API + path, options).then(function (response) {
      csrfToken = response.headers.get("X-Csrf-Token") || csrfToken;
      return response.text().then(function (text) {
        return answerOf(response.status, text);
      });
    });
  }

  // Returns the path of the calls about one bucket.
  function bucketPath(bucket) {
    return "buckets/" + encodeURIComponent(bucket);
  }

  // Creates one element with its inline style and text.
  function element(tag, style, text) {
    var node = document.createElement(tag);
    node.style.cssText = style;
    if (text) {
      node.textContent = text;
    }
    return node;
  }

  // Creates one element with classes of the stylesheet of the page, and its text.
  function block(tag, names, text) {
    var node = document.createElement(tag);
    node.className = names.split(" ").map(function (name) {
      return "unas-s3-" + name;
    }).join(" ");
    if (text) {
      node.textContent = text;
    }
    return node;
  }

  // Adds the shapes of a drawing to an icon, in the colour of the text around
  // it: lines, or filled shapes for a drawing taken from Drive.
  function addPaths(svg, drawing) {
    drawing.shapes.forEach(function (shape) {
      var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", shape);
      if (drawing.filled) {
        path.setAttribute("fill", "currentColor");
        path.setAttribute("fill-rule", "evenodd");
        path.setAttribute("clip-rule", "evenodd");
      } else {
        path.setAttribute("stroke", "currentColor");
        path.setAttribute("stroke-width", "1.5");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
      }
      svg.appendChild(path);
    });
  }

  // Creates one of the icons of the page.
  function icon(name) {
    var drawing = ICONS[name];
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 " + drawing.size + " " + drawing.size);
    svg.setAttribute("width", drawing.size);
    svg.setAttribute("height", drawing.size);
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    addPaths(svg, drawing);
    return svg;
  }

  // Creates a text button, in the look of the inline buttons of Drive ("Manage", "Clear Filters").
  function button(label, danger) {
    var node = block("button", danger ? "link danger" : "link", label);
    node.type = "button";
    return node;
  }

  // Creates the dot Drive puts before a name to show a state: success, warning, danger or neutral.
  function ball(variant) {
    return block("span", "ball " + variant);
  }

  // Writes a size the way Drive does: decimal units, two decimals.
  function formatBytes(bytes) {
    var units = ["B", "kB", "MB", "GB", "TB", "PB"];
    var rank = 0;
    var value = bytes;
    while (value >= 1000 && rank < units.length - 1) {
      value /= 1000;
      rank += 1;
    }
    return (rank ? value.toFixed(2) : String(value)) + " " + units[rank];
  }

  // Writes a number of objects.
  function countObjects(count) {
    return count.toLocaleString("en-US") + (count === 1 ? " object" : " objects");
  }

  // Shows the progress or the outcome of an action in the status line of the page.
  function report(color, text) {
    if (view && view.status) {
      view.status.style.color = color;
      view.status.textContent = text;
    }
  }

  // Returns what an address names: null when it is not one of the S3 page,
  // else the bucket and the folder, both empty for the list of the buckets.
  function parsePath(path) {
    if (path !== HOME && path.indexOf(HOME + "/") !== 0) {
      return null;
    }
    var parts = [];
    try {
      parts = path.slice(HOME.length + 1).split("/").filter(Boolean).map(decodeURIComponent);
    } catch (malformed) {
      return { bucket: "", prefix: "" };
    }
    return { bucket: parts[0] || "", prefix: parts.length > 1 ? parts.slice(1).join("/") + "/" : "" };
  }

  // Returns the address of a bucket and of a folder of it.
  function pathFor(bucket, prefix) {
    var folders = prefix.split("/").filter(Boolean).map(encodeURIComponent);
    return HOME + "/" + encodeURIComponent(bucket) + "/" + folders.join("/") + (folders.length ? "/" : "");
  }

  // Says whether the address names this bucket and folder.
  function isAt(where) {
    var now = parsePath(window.location.pathname);
    return now !== null && now.bucket === where.bucket && now.prefix === where.prefix;
  }

  // Goes to another address. It gets a new entry in the history of the
  // browser, with the state of the entry Drive is on. Drive does not hear of
  // an address of the S3 page: the guard of the loader sees to it.
  function go(address) {
    window.history.pushState(window.history.state, "", address);
    follow();
  }

  // Leaves the S3 page when it is open, for the page of Drive below it. A page
  // opened with no page of Drive below it loads Drive again.
  function leave() {
    if (!parsePath(window.location.pathname)) {
      return;
    }
    if (under) {
      go(under);
    } else {
      window.location.assign("/drive");
    }
  }

  // Takes back the address a reload or a link asked for. The NAS cannot serve
  // /drive/s3/... as it is, because Drive would start on an address it does
  // not know: it redirects to a page of Drive and carries the address asked
  // for in the fragment, whole (#/drive/s3/...) or as its end (#s3/...). The
  // fragment never stays in the address.
  function adoptCarrier() {
    var hash = window.location.hash;
    var asked = hash.indexOf("#" + HOME) === 0 ? hash.slice(1) : hash === "#s3" || hash.indexOf("#s3/") === 0 ? HOME + hash.slice(3) : "";
    var path = asked.split(/[?#]/)[0];
    if (parsePath(path)) {
      under = window.location.pathname + window.location.search;
      window.history.replaceState(window.history.state, "", path);
    }
  }

  // Says whether a press is a plain one, which the page handles, and not one
  // that asks the browser for a new tab or a new window.
  function isPlainPress(event) {
    return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  }

  // Creates a link to another address of the page. Its address is a real one:
  // the browser can open it in a new tab or copy it.
  function anchor(label, address, style) {
    var node = element("a", style || "", label);
    node.href = address;
    node.addEventListener("click", function (event) {
      if (isPlainPress(event)) {
        event.preventDefault();
        go(address);
      }
    });
    return node;
  }

  // Builds the box of a dialog and returns its parts. ask is described at dialog.
  function dialogParts(ask) {
    var box = element("div", "width:420px;max-width:calc(100vw - 48px);box-sizing:border-box;padding:20px;border-radius:8px;" +
      "background:#2b2b2b;color:#f4f5f6;box-shadow:0 12px 32px rgba(0,0,0,.45);" + FONT);
    box.setAttribute("role", ask.wait ? "alertdialog" : "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", ask.title);
    var head = element("div", "display:flex;align-items:flex-start;gap:12px");
    var cross = element("button", "margin:-4px -4px 0 0;padding:0 4px;border:0;background:none;color:#c8cace;font-size:20px;line-height:1;cursor:pointer", "\u00d7");
    cross.type = "button";
    cross.setAttribute("aria-label", "Close");
    head.appendChild(element("div", "flex:1;font-weight:600;font-size:14px;word-break:break-word", ask.title));
    head.appendChild(cross);
    box.appendChild(head);
    if (ask.effects) {
      var effects = element("ul", "margin:4px 0;padding-left:20px");
      ask.effects.forEach(function (effect) {
        effects.appendChild(element("li", "margin:2px 0;word-break:break-word", effect));
      });
      box.appendChild(element("div", "margin-top:12px", "This action will:"));
      box.appendChild(effects);
    }
    if (ask.question) {
      box.appendChild(element("div", "margin-top:8px", ask.question));
    }
    var input = null;
    var hint = element("div", "min-height:18px;margin-top:6px;font-size:12px;color:#b6b9c4", ask.field ? ask.field.hint : "");
    if (ask.field) {
      input = element("input", "display:block;width:100%;box-sizing:border-box;margin-top:14px;padding:7px 9px;border:1px solid #55585e;" +
        "border-radius:4px;background:#1f1f1f;color:#f4f5f6;font-size:13px");
      input.type = "text";
      input.name = "unas-s3-text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("aria-label", ask.field.label);
      input.placeholder = ask.field.label;
      box.appendChild(input);
      box.appendChild(hint);
    }
    var cancel = element("button", "padding:8px 16px;border:0;border-radius:4px;background:none;color:#b6b9c4;font-size:14px;cursor:pointer", "Cancel");
    cancel.type = "button";
    var confirm = element("button", "padding:8px 16px;border:0;border-radius:4px;color:#fff;font-size:14px;background:" + (ask.wait ? "#d92d2d" : "#006fff"), ask.label);
    confirm.type = "button";
    var foot = element("div", "display:flex;justify-content:flex-end;gap:8px;margin-top:18px");
    foot.appendChild(cancel);
    foot.appendChild(confirm);
    box.appendChild(foot);
    return { box: box, cross: cross, cancel: cancel, confirm: confirm, input: input, hint: hint };
  }

  // Opens the one dialog of the page. ask gives its title, what the action
  // will do (effects, question), the label of its button, the seconds before
  // the button works (wait, for a removal) and the text to type (field: label,
  // hint, and check, which returns what is wrong with a text, or nothing).
  // confirmed gets the text when the button is pressed; cancelled is called
  // when the dialog is closed another way.
  function dialog(ask, confirmed, cancelled) {
    if (closeDialog) {
      closeDialog();
    }
    var veil = element("div", "position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483003;display:flex;" +
      "align-items:center;justify-content:center;background:rgba(0,0,0,.35)");
    var parts = dialogParts(ask);
    var left = ask.wait || 0;
    veil.appendChild(parts.box);

    // Says whether the button can be pressed: the countdown is over and the text is valid.
    function sync() {
      var wrong = parts.input ? ask.field.check(parts.input.value) : "";
      parts.confirm.textContent = left > 0 ? ask.label + " (" + left + ")" : ask.label;
      parts.confirm.disabled = left > 0 || wrong !== "";
      parts.confirm.style.opacity = parts.confirm.disabled ? ".55" : "1";
      parts.confirm.style.cursor = parts.confirm.disabled ? "default" : "pointer";
      if (parts.input) {
        parts.hint.textContent = parts.input.value && wrong ? wrong : ask.field.hint;
        parts.hint.style.color = parts.input.value && wrong ? "#ff8a80" : "#b6b9c4";
      }
    }
    var timer = window.setInterval(function () {
      left -= 1;
      if (left <= 0) {
        window.clearInterval(timer);
      }
      sync();
    }, 1000);

    // Closes this dialog and stops its countdown, then runs what follows, if anything.
    function close(after) {
      window.clearInterval(timer);
      document.removeEventListener("keydown", onKey);
      veil.remove();
      closeDialog = null;
      if (after) {
        after();
      }
    }

    // Presses the button of the dialog, when it can be pressed.
    function press() {
      if (!parts.confirm.disabled) {
        var text = parts.input ? parts.input.value : "";
        close(function () {
          confirmed(text);
        });
      }
    }

    // Closes the dialog when Escape is pressed, and presses its button on Enter in its field.
    function onKey(event) {
      if (event.key === "Escape") {
        close(cancelled);
      } else if (event.key === "Enter" && event.target === parts.input) {
        press();
      }
    }
    closeDialog = function () {
      close(cancelled);
    };
    document.addEventListener("keydown", onKey);
    parts.cancel.addEventListener("click", closeDialog);
    parts.cross.addEventListener("click", closeDialog);
    veil.addEventListener("click", function (event) {
      if (event.target === veil) {
        close(cancelled);
      }
    });
    parts.confirm.addEventListener("click", press);
    if (parts.input) {
      parts.input.addEventListener("input", sync);
    }
    sync();
    document.body.appendChild(veil);
    (parts.input || parts.cancel).focus();
  }

  // Returns the iSCSI entry of the navigation rail of Drive and its link, or
  // null. They are found by the names Drive gives to the parts of its rail
  // and by the label of the entry, which is "iSCSI" in every language of Drive.
  function findIscsi() {
    var link = document.querySelector(RAIL + " " + RAIL_LINK + '[aria-label="iSCSI"]');
    var entry = link ? link.closest('[data-uic-component="NavigationEntry"]') : null;
    return entry && entry.parentNode ? { link: link, entry: entry } : null;
  }

  // Replaces the drawing of an icon by a bucket, in the colour of the entry.
  function drawIcon(icon) {
    while (icon.firstChild) {
      icon.removeChild(icon.firstChild);
    }
    icon.setAttribute("viewBox", "0 0 " + ICONS.bucket.size + " " + ICONS.bucket.size);
    icon.setAttribute("fill", "none");
    addPaths(icon, ICONS.bucket);
  }

  // Builds the S3 entry as a copy of the iSCSI one, so that it gets the look
  // Drive gives to its entries, with its own icon, label and behaviour. Returns
  // null when the copy has no link or no icon: nothing is added then.
  function makeEntry(iscsi) {
    var entry = iscsi.entry.cloneNode(true);
    var link = entry.querySelector(RAIL_LINK);
    var icon = link ? link.querySelector("svg") : null;
    if (!icon) {
      return null;
    }
    Array.prototype.forEach.call(entry.querySelectorAll("[id]"), function (node) {
      node.removeAttribute("id");
    });
    LINK_STATES.forEach(function (name) {
      link.removeAttribute(name);
    });
    entry.removeAttribute("id");
    entry.setAttribute(MARK, "entry");
    link.setAttribute(MARK, "link");
    link.setAttribute("role", "link");
    link.setAttribute("tabindex", "0");
    link.setAttribute("aria-label", "S3");
    link.setAttribute("title", "S3 (added by unas-pro-kit)");
    if (link.tagName === "A") {
      link.setAttribute("href", HOME);
    }
    drawIcon(icon);

    // Opens the list of the buckets. The press stops here: it is not one of Drive.
    function open(event) {
      event.preventDefault();
      event.stopPropagation();
      go(HOME);
    }
    link.addEventListener("click", function (event) {
      if (isPlainPress(event)) {
        open(event);
      } else {
        // The browser opens the address of the entry in a new tab; Drive has nothing to do with it.
        event.stopPropagation();
      }
    });
    link.addEventListener("keydown", function (event) {
      if (event.key === "Enter" || event.key === " ") {
        open(event);
      }
    });
    link.addEventListener("mouseenter", function () {
      link.setAttribute("data-hovered", "true");
    });
    link.addEventListener("mouseleave", function () {
      link.removeAttribute("data-hovered");
    });
    return entry;
  }

  // Keeps the S3 entry right after the iSCSI entry of the rail. Drive may draw
  // its rail again and drop it: this runs at every tick. Without an iSCSI
  // entry there is no S3 entry.
  function ensureEntry() {
    var ours = document.querySelector("[" + MARK + '="entry"]');
    var iscsi = findIscsi();
    if (iscsi && ours && ours.previousElementSibling === iscsi.entry) {
      return;
    }
    if (ours) {
      ours.remove();
    }
    var made = iscsi ? makeEntry(iscsi) : null;
    if (made) {
      iscsi.entry.parentNode.insertBefore(made, iscsi.entry.nextSibling);
    }
  }

  // Shows on the rail which page is open. While the S3 page is open its entry
  // is the active one, and the entry of the page of Drive below takes the
  // colour of an idle entry, which is read from an entry of Drive that is idle.
  function syncEntry() {
    var link = document.querySelector("[" + MARK + '="link"]');
    var idle = document.querySelector(RAIL + " " + RAIL_LINK + ":not([data-active]):not([data-hovered]):not([data-pressed]):not([" + MARK + "])");
    var open = view !== null;
    document.documentElement.toggleAttribute(MARK + "-open", open);
    if (idle) {
      document.documentElement.style.setProperty("--unas-s3-idle", window.getComputedStyle(idle).color);
    }
    if (link) {
      link.toggleAttribute("data-active", open);
    }
  }

  // A press on another entry of the rail leaves the S3 page. Drive handles the
  // press first: when it goes to another of its pages the address is no longer
  // one of the S3 page, which closes at once; when Drive stays on the page it
  // was on, the S3 page leaves by itself.
  function leaveOnRailPress(event) {
    var link = view && event.target.closest ? event.target.closest(RAIL + " " + RAIL_LINK + "," + RAIL + " a") : null;
    if (link && !link.hasAttribute(MARK)) {
      window.setTimeout(function () {
        leave();
        follow();
      }, 0);
    }
  }

  // Returns where the content of Drive starts, from the left and from the top
  // of the window, or null when the rail is not on the page. The rail is on
  // the left on a wide window and at the top on a narrow one.
  function contentCorner() {
    var nav = document.querySelector(RAIL);
    var box = nav ? nav.getBoundingClientRect() : null;
    if (!box || !box.width || !box.height) {
      return null;
    }
    var vertical = box.height > box.width;
    var rail = nav;
    // The wrapper of the rail holds its border: take the largest ancestor that is still the rail.
    while (rail.parentElement && rail.parentElement !== document.body) {
      var outer = rail.parentElement.getBoundingClientRect();
      if (vertical ? outer.width > box.width + 16 : outer.height > box.height + 16) {
        break;
      }
      rail = rail.parentElement;
    }
    var edge = rail.getBoundingClientRect();
    return vertical ? { left: edge.right, top: edge.top } : { left: edge.left, top: edge.bottom };
  }

  // Puts the page over the content of Drive, beside its rail, in the theme of
  // Drive, light or dark: the page takes the two marks that give an element
  // the design tokens of Drive from the part of Drive that holds the rail.
  // Without a rail the page is hidden.
  function place() {
    var corner = contentCorner();
    var nav = document.querySelector(RAIL);
    var themed = nav ? nav.closest("[data-uids]") : null;
    ["data-uids", "data-theme"].forEach(function (name) {
      if (themed && themed.hasAttribute(name)) {
        view.root.setAttribute(name, themed.getAttribute(name));
      } else {
        view.root.removeAttribute(name);
      }
    });
    view.root.style.display = corner ? "flex" : "none";
    if (corner) {
      view.root.style.left = corner.left + "px";
      view.root.style.top = corner.top + "px";
    }
  }

  // Creates the page, empty, in the layout of the iSCSI screen of Drive: the
  // column of the filters, the content with the strip of the upload that runs
  // below it, and the panel that opens on the right.
  function buildPage() {
    var root = document.createElement("div");
    root.id = PAGE_ID;
    root.setAttribute("role", "region");
    root.setAttribute("aria-label", "S3 storage");
    var column = block("div", "column");
    view = { root: root, side: block("aside", "side"), main: block("main", "main"), strip: block("div", "strip"),
      panel: block("aside", "panel"), status: null, drawing: 0 };
    column.appendChild(view.main);
    column.appendChild(view.strip);
    [view.side, column, view.panel].forEach(function (node) {
      root.appendChild(node);
    });
    document.body.appendChild(root);
  }

  // Removes the page, with its dialog and the upload that runs.
  function removePage() {
    if (closeDialog) {
      closeDialog();
    }
    if (transfer) {
      transfer.abort();
    }
    if (view) {
      view.root.remove();
      view = null;
    }
  }

  // Shows a short message at the top right of the page, where Drive shows its
  // toasts: what was done, or why it was not. One at a time.
  function toast(text, variant) {
    if (!view) {
      return;
    }
    var old = view.root.querySelector(".unas-s3-toast");
    var node = block("div", "toast");
    if (old) {
      old.remove();
    }
    node.setAttribute("role", "status");
    node.appendChild(ball(variant));
    node.appendChild(block("span", "grow", text));
    view.root.appendChild(node);
    window.setTimeout(function () {
      node.remove();
    }, TOAST_TIME);
  }

  // Creates the button that copies a value to the clipboard, with the copy
  // icon of Drive. A toast says that the value was copied, or why it was not.
  function copyButton(label, text) {
    var node = block("button", "copy");
    node.type = "button";
    node.title = "Copy";
    node.setAttribute("aria-label", "Copy " + label);
    node.appendChild(icon("copy"));
    node.addEventListener("click", function () {
      if (!navigator.clipboard) {
        toast("Not copied: this browser gives the page no access to the clipboard.", "danger");
        return;
      }
      navigator.clipboard.writeText(text).then(function () {
        toast(label + " Copied", "success");
      }, function () {
        toast("Not copied: the browser refused access to the clipboard.", "danger");
      });
    });
    return node;
  }

  // Adds a row to a card, as the rows of the cards of the dashboard of Drive:
  // the label on the left, the value on the right, and the copy button after
  // a value a client needs. Returns the node of the value.
  function property(card, label, text, copied) {
    var row = block("div", "property");
    var side = block("div", "property-value");
    var value = block("span", "truncate", text);
    side.appendChild(value);
    if (copied) {
      value.title = text;
      side.appendChild(copyButton(label, text));
    }
    row.appendChild(block("div", "property-label", label));
    row.appendChild(side);
    card.appendChild(row);
    return value;
  }

  // Returns the size of a bucket: the one already measured, or a new measure, which is kept.
  function measureBucket(bucket) {
    if (state.usage[bucket]) {
      return Promise.resolve(state.usage[bucket]);
    }
    return call("GET", bucketPath(bucket) + "/usage").then(function (usage) {
      state.usage[bucket] = usage;
      return usage;
    });
  }

  // Returns the address of the S3 server to give to a client: the one under
  // the name the browser reached the NAS with, or else the first one.
  function endpoint() {
    var mine = state.status.endpoints.filter(function (one) {
      return new URL(one).hostname === window.location.hostname;
    });
    return mine[0] || state.status.endpoints[0];
  }

  // Creates the card of a bucket, in the look of the cards of the dashboard
  // of Drive: its size, then what a client needs to reach it, each with a
  // copy button. measured is the promise of the size of the bucket.
  function bucketCard(where, measured) {
    var card = block("section", "info");
    card.appendChild(block("header", "info-head", "Bucket Details"));
    var size = property(card, "Size", "-");
    var objects = property(card, "Objects", "-");
    property(card, "Endpoint", endpoint(), true);
    property(card, "Bucket", where.bucket, true);
    property(card, "Access Key", state.status.keyIds[0], true);
    measured.then(function (usage) {
      size.textContent = (usage.complete ? "" : "More than ") + formatBytes(usage.bytes);
      objects.textContent = (usage.complete ? "" : "More than ") + usage.objects.toLocaleString("en-US");
    }, function (error) {
      size.textContent = objects.textContent = "Not measured";
      size.title = objects.title = error.message;
    });
    return card;
  }

  // Returns the folder of Drive that holds the buckets: the shared drive, then the folder the S3 server serves in it.
  function rootName() {
    return state.status.share + "/" + state.status.folder;
  }

  // Reads the state of the S3 server, then its buckets when it runs.
  function loadState() {
    return call("GET", "status").then(function (status) {
      state.status = status;
      state.buckets = [];
      state.failure = "";
      if (status.state !== "running") {
        return null;
      }
      return call("GET", "buckets").then(function (data) {
        state.buckets = data.buckets;
      });
    }).catch(function (error) {
      state.failure = error.message;
    });
  }

  // Reads the state again and forgets the sizes measured, then draws what the address names now.
  function reload() {
    state.usage = {};
    treeForget();
    return loadState().then(function () {
      var where = view ? parsePath(window.location.pathname) : null;
      if (where) {
        draw(where);
      }
    });
  }

  // Shows what the search field asks: the tree is drawn again with its matching rows, or the table of the buckets is filtered.
  function applySearch() {
    if (view.tree && view.tree.isConnected) {
      drawTree(view.where);
      return;
    }
    var wanted = state.search.trim().toLowerCase();
    Array.prototype.forEach.call(view.main.querySelectorAll("tbody tr[data-name]"), function (row) {
      row.hidden = row.getAttribute("data-name").toLowerCase().indexOf(wanted) < 0;
    });
  }

  // Creates a group of the column that folds when its title is pressed, as the
  // filter groups of Drive do. The page remembers which groups are folded.
  function group(title, lines) {
    var box = block("section", "group");
    var head = block("button", "group-head");
    var body = block("div", "group-body");
    head.type = "button";
    head.appendChild(block("span", "truncate", title));
    head.appendChild(icon("chevron"));
    lines.forEach(function (line) {
      body.appendChild(line);
    });

    // Shows the group open or folded.
    function sync() {
      head.setAttribute("aria-expanded", String(!state.folded[title]));
      body.hidden = Boolean(state.folded[title]);
    }
    head.addEventListener("click", function () {
      state.folded[title] = !state.folded[title];
      sync();
    });
    sync();
    box.appendChild(head);
    box.appendChild(body);
    return box;
  }

  // Says what an S3 client may hold against the name of a bucket, or nothing.
  // A folder made in Drive is a bucket whatever its name; this page opens it
  // in any case.
  function nameProblem(name) {
    return BUCKET_NAME.test(name) ? "" : "Not a valid S3 bucket name: some S3 clients refuse it. This page can open it.";
  }

  // Creates the dot of a bucket: green, or grey with the reason when S3 clients may refuse its name.
  function bucketBall(name) {
    var problem = nameProblem(name);
    var dot = ball(problem ? "neutral" : "success");
    if (problem) {
      dot.title = problem;
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", problem);
    }
    return dot;
  }

  // Creates the line of one bucket in the column: a radio, the dot of its state
  // and its name, as Drive lists its host groups. Pressing it opens the bucket;
  // pressing the bucket that is open goes back to the list.
  function bucketChoice(bucket, where) {
    var chosen = bucket.name === where.bucket;
    var line = anchor("", chosen ? HOME : pathFor(bucket.name, ""));
    line.className = "unas-s3-choice";
    line.setAttribute("role", "radio");
    line.setAttribute("aria-checked", String(chosen));
    line.title = bucket.name;
    line.appendChild(block("span", "radio"));
    line.appendChild(bucketBall(bucket.name));
    line.appendChild(block("span", "truncate", bucket.name));
    return line;
  }

  // Creates the lines of the group of the server: its state, and the link to the panel that says how to connect.
  function serverLines() {
    var known = state.status ? STATES[state.status.state] || STATES.error : STATES.error;
    var line = block("div", "line");
    var links = block("div", "links");
    var details = button("Connection Details");
    line.appendChild(ball(state.failure ? "danger" : known.ball));
    line.appendChild(block("span", "truncate", state.failure || !state.status ? "Unknown" : known.label));
    details.disabled = !state.status;
    details.addEventListener("click", function () {
      state.panel = !state.panel;
      drawPanel();
    });
    var refresh = button("Refresh");
    refresh.addEventListener("click", reload);
    links.appendChild(details);
    links.appendChild(refresh);
    return [line, links];
  }

  // Draws the column of the filters as the iSCSI screen of Drive has it: the
  // search field, the creation button, the groups, then "Clear Filters".
  function drawSide(where) {
    var side = view.side;
    var running = state.status !== null && state.status.state === "running" && !state.failure;
    var search = block("label", "search");
    var input = document.createElement("input");
    var create = block("button", "create");
    var clear = button("Clear Filters");
    var foot = block("div", "links pad");
    var groups = block("div", "groups");
    side.textContent = "";
    input.type = "search";
    input.name = "unas-s3-search";
    input.placeholder = "Search";
    input.setAttribute("aria-label", "Search");
    input.value = state.search;
    input.addEventListener("input", function () {
      state.search = input.value;
      clear.disabled = !where.bucket && !state.search;
      applySearch();
    });
    search.appendChild(icon("search"));
    search.appendChild(input);
    create.type = "button";
    create.disabled = !running;
    create.appendChild(icon("plus"));
    create.appendChild(document.createTextNode("Create Bucket"));
    create.addEventListener("click", createBucket);
    clear.disabled = !where.bucket && !state.search;
    clear.addEventListener("click", function () {
      state.search = "";
      if (where.bucket) {
        go(HOME);
      } else {
        draw(where);
      }
    });
    foot.appendChild(clear);
    if (state.buckets.length) {
      groups.appendChild(group("Bucket", state.buckets.map(function (bucket) {
        return bucketChoice(bucket, where);
      })));
    }
    groups.appendChild(group("S3 Server", serverLines()));
    [search, create, groups, foot, block("div", "grow"), block("div", "origin", "Added by unas-pro-kit, not by Ubiquiti.")].forEach(function (node) {
      side.appendChild(node);
    });
  }

  // Creates a message of the content, in the place and the look of the one
  // Drive shows when there is no LUN: a title, lines of text, then commands to copy.
  function notice(title, lines, commands) {
    var box = block("div", "notice");
    box.appendChild(block("div", "strong", title));
    lines.forEach(function (text) {
      box.appendChild(block("div", "text", text));
    });
    (commands || []).forEach(function (command) {
      box.appendChild(block("pre", "code", command));
    });
    return box;
  }

  // Adds a table to the content, in the look of the tables of Drive, and
  // returns its body. A column is given as its title and its share of the
  // width; a share of 0 is the narrow column of a state dot or of an icon.
  function table(parent, columns) {
    var grid = block("table", "table");
    var widths = grid.appendChild(document.createElement("colgroup"));
    var head = grid.appendChild(document.createElement("thead")).appendChild(document.createElement("tr"));
    var total = columns.reduce(function (sum, column) {
      return sum + column[1];
    }, 0);
    columns.forEach(function (column) {
      var width = widths.appendChild(document.createElement("col"));
      if (column[1]) {
        width.style.width = (column[1] / total * 100) + "%";
      } else {
        width.className = "unas-s3-narrow";
      }
      head.appendChild(document.createElement("th")).textContent = column[0];
    });
    parent.appendChild(grid);
    return grid.appendChild(document.createElement("tbody"));
  }

  // Adds a row to a table body and returns its cells. The search field looks
  // for the name. A row with an address is pressed to go there, as a row of Drive is pressed to open it.
  function addRow(body, name, address, texts) {
    var row = body.appendChild(document.createElement("tr"));
    row.setAttribute("data-name", name);
    if (address) {
      row.className = "unas-s3-press";
      row.tabIndex = 0;
      row.addEventListener("click", function (event) {
        if (!event.target.closest("a,button")) {
          go(address);
        }
      });
      row.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && event.target === row) {
          go(address);
        }
      });
    }
    return texts.map(function (text) {
      var cell = row.appendChild(document.createElement("td"));
      cell.textContent = text;
      return cell;
    });
  }

  // Fills a cell with a usage bar and a text, as the Usage column of the LUN table. share is 0 to 1.
  function showUsage(cell, share, text) {
    var usage = block("div", "usage");
    var bar = block("span", "bar");
    bar.appendChild(document.createElement("span")).style.width = Math.round(share * 100) + "%";
    cell.textContent = "";
    usage.appendChild(bar);
    usage.appendChild(document.createTextNode(text));
    cell.appendChild(usage);
  }

  // Draws the whole page for what the address names, from the state last read.
  function draw(where) {
    var main = view.main;
    var status = state.status;
    view.drawing += 1;
    view.where = where;
    drawSide(where);
    drawPanel();
    main.textContent = "";
    view.status = block("div", "status");
    view.status.setAttribute("role", "status");
    main.appendChild(view.status);
    if (state.failure) {
      main.appendChild(notice("The S3 Page Cannot Read the State of the Server", [state.failure]));
    } else if (!status) {
      main.appendChild(block("div", "loading", "Loading\u2026"));
    } else if (status.state !== "running") {
      var known = STATES[status.state] || STATES.error;
      main.appendChild(notice("S3 Server: " + known.label, [status.detail, known.steps[0]], known.steps.slice(1)));
    } else if (where.bucket) {
      drawBrowser(main, where);
    } else {
      drawBuckets(main);
    }
  }

  // Draws the list of the buckets as the LUN table of Drive: one row per
  // bucket, pressed to open it. The buckets are measured one after the other;
  // the bar of a bucket is its share of the space all buckets use.
  function drawBuckets(main) {
    if (!state.buckets.length) {
      main.appendChild(notice("No Buckets", ["A bucket is a folder of \"" + rootName() +
        "\" in Drive. Create one with Create Bucket, or with any S3 client."]));
      return;
    }
    var drawing = view.drawing;
    var body = table(main, [["", 0], ["Bucket", 3], ["Objects", 1], ["Usage", 2], ["Created", 2], ["Folder in Drive", 3]]);
    var rows = state.buckets.map(function (bucket) {
      var cells = addRow(body, bucket.name, pathFor(bucket.name, ""),
        ["", bucket.name, "\u2026", "\u2026", new Date(bucket.created).toLocaleString(), rootName() + "/" + bucket.name]);
      cells[0].appendChild(bucketBall(bucket.name));
      cells[1].title = bucket.name;
      return { name: bucket.name, objects: cells[2], usage: cells[3] };
    });
    var waiting = rows.filter(function (row) {
      return !state.usage[row.name];
    });
    body.parentNode.querySelectorAll("th")[3].title = "The bar is the share of the bucket in the space all buckets use";

    // Shows the size of the measured buckets, each with its share of their total.
    function showSizes() {
      var known = rows.filter(function (row) {
        return state.usage[row.name];
      });
      var total = known.reduce(function (sum, row) {
        return sum + state.usage[row.name].bytes;
      }, 0);
      known.forEach(function (row) {
        var usage = state.usage[row.name];
        row.objects.textContent = (usage.complete ? "" : "More than ") + usage.objects.toLocaleString("en-US");
        showUsage(row.usage, total ? usage.bytes / total : 0, (usage.complete ? "" : "More than ") + formatBytes(usage.bytes));
      });
    }

    // Measures the next bucket that has no size yet, as long as this drawing
    // is the one on the page: one bucket at a time, so that a shared drive
    // with many folders does not load the NAS.
    function measureNext() {
      var row = waiting.shift();
      if (!row || !view || view.drawing !== drawing) {
        return;
      }
      measureBucket(row.name).then(function () {
        if (view && view.drawing === drawing) {
          showSizes();
        }
      }, function (error) {
        row.objects.textContent = "-";
        row.usage.textContent = "Not measured";
        row.usage.title = error.message;
      }).then(measureNext);
    }
    showSizes();
    measureNext();
    applySearch();
  }

  // Builds the path of a folder: one link per level, from the list of the buckets down.
  function breadcrumb(where) {
    var trail = block("ol", "crumbs");
    var folders = where.prefix.split("/").filter(Boolean);
    trail.setAttribute("aria-label", "Path");
    trail.appendChild(document.createElement("li")).appendChild(anchor("Buckets", HOME));
    [where.bucket].concat(folders).forEach(function (name, depth) {
      var item = document.createElement("li");
      trail.appendChild(block("li", "sep", "/")).setAttribute("aria-hidden", "true");
      if (depth === folders.length) {
        item.className = "unas-s3-current";
        item.textContent = name;
      } else {
        item.appendChild(anchor(name, pathFor(where.bucket, folders.slice(0, depth).join("/") + (depth ? "/" : ""))));
      }
      item.title = name;
      trail.appendChild(item);
    });
    return trail;
  }

  // Draws the content of a bucket or of one of its folders: its path and the
  // actions on it, the card of the bucket at the top right, then the tree of
  // its folders and objects, where the folders the address names are open.
  function drawBrowser(main, where) {
    var drawing = view.drawing;
    var bar = block("div", "tools");
    var upload = button("Upload");
    var folder = button("New Folder");
    var refresh = button("Refresh");
    var remove = button(where.prefix ? "Delete Folder" : "Delete Bucket", true);
    var picked = button("Delete Selected", true);
    var picker = document.createElement("input");
    var summary = block("div", "summary", where.prefix ? "Measuring\u2026" : "");
    var head = block("div", "head");
    var lead = block("div", "grow");
    var measured = measureBucket(where.bucket);
    // What the folder shown holds. For the bucket itself the card says it.
    var counted = where.prefix ? call("GET", bucketPath(where.bucket) + "/usage?prefix=" + encodeURIComponent(where.prefix)) : measured;
    treeFor(where.bucket);
    if (tree.revealed !== where.prefix) {
      treeReveal(where);
    }
    view.tree = block("ul", "tree");
    view.tree.setAttribute("role", "tree");
    view.tree.setAttribute("aria-multiselectable", "true");
    view.tree.setAttribute("aria-label", where.bucket);
    view.tree.addEventListener("keydown", treeKey);
    view.tree.addEventListener("focusin", treeFocused);
    view.picks = picked;
    picker.type = "file";
    picker.name = "unas-s3-files";
    picker.multiple = true;
    picker.hidden = true;
    upload.disabled = transfer !== null;
    remove.disabled = true;
    picked.disabled = true;
    [breadcrumb(where), upload, folder, refresh, remove, picked, picker].forEach(function (node) {
      bar.appendChild(node);
    });
    lead.appendChild(bar);
    lead.appendChild(summary);
    head.appendChild(lead);
    head.appendChild(bucketCard(where, measured));
    main.appendChild(head);
    main.appendChild(view.tree);
    drawTree(where);
    treeEnsure(where);

    refresh.addEventListener("click", reload);
    folder.addEventListener("click", function () {
      newFolder(where);
    });
    upload.addEventListener("click", function () {
      picker.click();
    });
    picker.addEventListener("change", function () {
      // One upload at a time: the button comes back when the folder is drawn again.
      upload.disabled = picker.files.length > 0;
      uploadFiles(where, Array.prototype.slice.call(picker.files));
    });
    picked.addEventListener("click", function () {
      removeChecked(where);
    });
    counted.then(function (usage) {
      if (!view || view.drawing !== drawing) {
        return;
      }
      if (where.prefix) {
        summary.textContent = (usage.complete ? "" : "More than ") + countObjects(usage.objects) + ", " + formatBytes(usage.bytes) +
          " in this folder and the folders below";
      }
      remove.disabled = where.prefix !== "" && usage.objects === 0;
      remove.addEventListener("click", function () {
        removeAll(where, usage);
      });
    }, function (error) {
      summary.textContent = "Not measured: " + error.message;
    });
  }

  // Starts the tree of a bucket: only the bucket is open and nothing is checked. The tree of another bucket is dropped.
  function treeFor(bucket) {
    if (!tree || tree.bucket !== bucket) {
      tree = { bucket: bucket, lists: {}, open: { "": true }, picked: {}, focus: "", revealed: undefined };
    }
  }

  // Forgets the levels read and the rows checked: the next draw reads them again.
  function treeForget() {
    if (tree) {
      tree.lists = {};
      tree.picked = {};
    }
  }

  // Opens the bucket and each folder down to the folder of the address, once for each address shown.
  function treeReveal(where) {
    var prefix = "";
    tree.open[""] = true;
    where.prefix.split("/").filter(Boolean).forEach(function (name) {
      prefix += name + "/";
      tree.open[prefix] = true;
    });
    tree.revealed = where.prefix;
  }

  // Says whether a path of the tree is a folder: the bucket, or a prefix that ends with a slash.
  function isFolder(path) {
    return path === "" || path.charAt(path.length - 1) === "/";
  }

  // Returns the prefix of the folder above a path, or null above the bucket.
  function parentOf(path) {
    return path === "" ? null : path.slice(0, path.lastIndexOf("/", path.length - 2) + 1);
  }

  // Says whether a row is checked by its own check or by a checked row above it.
  function treeChecked(path) {
    return Object.keys(tree.picked).some(function (pick) {
      return path.indexOf(pick) === 0;
    });
  }

  // Says whether a folder is not checked but holds a checked row below it: its box shows a dash.
  function treeMixed(path) {
    return !treeChecked(path) && Object.keys(tree.picked).some(function (pick) {
      return pick.indexOf(path) === 0;
    });
  }

  // Reads the next page of a level of the tree, then draws the tree when it is still the one shown.
  function treeLoad(where, prefix) {
    var mine = tree;
    var list = tree.lists[prefix] || (tree.lists[prefix] = { folders: [], objects: [], next: "", pending: false, failed: "" });
    var token = list.next ? "&token=" + encodeURIComponent(list.next) : "";
    list.pending = true;
    list.failed = "";
    return call("GET", bucketPath(where.bucket) + "/objects?prefix=" + encodeURIComponent(prefix) + token).then(function (page) {
      if (tree === mine) {
        page.folders.forEach(function (name) {
          if (list.folders.indexOf(name) < 0) {
            list.folders.push(name);
          }
        });
        list.objects = list.objects.concat(page.objects.filter(function (object) {
          return object.key !== prefix;
        }));
        list.next = page.next;
      }
    }, function (error) {
      if (tree === mine) {
        list.failed = error.message;
        report(BAD, "Cannot list this folder: " + error.message);
      }
    }).then(function () {
      list.pending = false;
      if (tree === mine && view && view.tree && view.tree.isConnected) {
        drawTree(where);
      }
    });
  }

  // Reads, one level after the other, the open folders whose level is not read yet, drawing the tree after each.
  function treeEnsure(where) {
    var missing = Object.keys(tree.open).filter(function (prefix) {
      return tree.open[prefix] && !tree.lists[prefix];
    }).sort(function (a, b) {
      return a.length - b.length;
    });
    if (missing.length && view) {
      treeLoad(where, missing[0]).then(function () {
        treeEnsure(where);
      });
    }
  }

  // Opens or closes a folder of the tree, reads the level it opens, and keeps the focus on the folder.
  function treeSetOpen(where, path, open) {
    tree.open[path] = open;
    tree.focus = path;
    drawTree(where);
    treeEnsure(where);
  }

  // Checks a row and the rows below it with it. A folder is opened, so that the rows of its level show checked.
  function treeCheck(path) {
    Object.keys(tree.picked).forEach(function (pick) {
      if (pick.indexOf(path) === 0) {
        delete tree.picked[pick];
      }
    });
    tree.picked[path] = true;
    if (isFolder(path)) {
      tree.open[path] = true;
    }
  }

  // Unchecks a row that a checked row above it holds: that row gives way to the rows beside the path to this one.
  // Returns false, and changes nothing, when a level of that path is not read.
  function treeUncheck(path) {
    var above = Object.keys(tree.picked).filter(function (pick) {
      return path.indexOf(pick) === 0;
    })[0];
    var steps = [];
    for (var cur = path; cur !== above; cur = parentOf(cur)) {
      if (!tree.lists[parentOf(cur)]) {
        report(BAD, "This folder is not read yet: refresh the page and check again.");
        return false;
      }
      steps.push({ path: cur, list: tree.lists[parentOf(cur)] });
    }
    delete tree.picked[above];
    steps.forEach(function (step) {
      step.list.folders.concat(step.list.objects.map(function (object) {
        return object.key;
      })).forEach(function (sibling) {
        if (sibling !== step.path) {
          tree.picked[sibling] = true;
        }
      });
    });
    return true;
  }

  // Checks a row that is not checked, or unchecks one that is, then draws the tree again.
  function treeToggle(where, path) {
    tree.focus = path;
    if (!treeChecked(path)) {
      treeCheck(path);
    } else if (!treeUncheck(path)) {
      return;
    }
    drawTree(where);
    treeEnsure(where);
  }

  // Returns the object of the tree with this key, as it was read.
  function treeObject(key) {
    return tree.lists[parentOf(key)].objects.filter(function (object) {
      return object.key === key;
    })[0];
  }

  // Lists the rows of the tree from the bucket down: the bucket, then the rows of its level when it is open.
  function treeRows(where) {
    var rows = [{ kind: "bucket", path: "", name: where.bucket, level: 1, open: Boolean(tree.open[""]) }];
    if (tree.open[""]) {
      addLevel(rows, "", 2);
    }
    return rows;
  }

  // Adds the rows of a folder's level below it: its folders, each followed by its rows when it is open, then its objects,
  // then the rows that tell the state of the level (loading, a failure, the next page, or that it is empty).
  function addLevel(rows, prefix, level) {
    var list = tree.lists[prefix];
    if (!list || (list.pending && !list.folders.length && !list.objects.length)) {
      rows.push({ kind: "note", text: "Loading\u2026", level: level });
      return;
    }
    list.folders.forEach(function (folder) {
      rows.push({ kind: "folder", path: folder, name: folder.slice(prefix.length, -1), level: level, open: Boolean(tree.open[folder]) });
      if (tree.open[folder]) {
        addLevel(rows, folder, level + 1);
      }
    });
    list.objects.forEach(function (object) {
      rows.push({ kind: "object", path: object.key, name: object.key.slice(prefix.length), size: object.size, modified: object.modified, level: level });
    });
    if (list.failed) {
      rows.push({ kind: "note", text: "Cannot list this folder: " + list.failed, bad: true, level: level });
    }
    if (list.next) {
      rows.push({ kind: "more", prefix: prefix, pending: list.pending, level: level });
    } else if (!list.folders.length && !list.objects.length && !list.failed) {
      rows.push({ kind: "note", text: "Nothing here. In S3 a folder exists only while it holds an object: upload one to create it.", level: level });
    }
  }

  // Keeps the rows whose name holds the text searched, and the folders above them. With no text every row is kept.
  function filterRows(rows, wanted) {
    if (!wanted) {
      return rows;
    }
    var ancestors = [];
    var keep = rows.map(function () {
      return false;
    });
    rows.forEach(function (row, index) {
      ancestors[row.level] = index;
      if (row.name !== undefined && row.name.toLowerCase().indexOf(wanted) >= 0) {
        keep[index] = true;
        for (var level = 1; level < row.level; level++) {
          keep[ancestors[level]] = true;
        }
      }
    });
    return rows.filter(function (row, index) {
      return keep[index];
    });
  }

  // Works out, for each row, its place among its siblings and the row of each folder above it, which the guides of the tree need.
  function layoutRows(rows) {
    var groups = [];
    var ancestors = [];
    rows.forEach(function (row, index) {
      groups.length = row.level + 1;
      groups[row.level] = groups[row.level] || [];
      groups[row.level].push(index);
      row.group = groups[row.level];
      row.pos = row.group.length;
      row.anc = ancestors.slice();
      ancestors[row.level] = index;
    });
  }

  // Draws the rows of the tree from the levels read so far, with the focus, the check of each row and the count of the rows checked.
  function drawTree(where) {
    var ul = view.tree;
    var hadFocus = ul.contains(document.activeElement);
    var rows = filterRows(treeRows(where), state.search.trim().toLowerCase());
    layoutRows(rows);
    ul.textContent = "";
    rows.forEach(function (row, index) {
      ul.appendChild(treeNode(where, rows, index));
    });
    var items = treeItems();
    var current = items.filter(function (item) {
      return item.getAttribute("data-path") === tree.focus;
    })[0] || items[0];
    items.forEach(function (item) {
      item.tabIndex = item === current ? 0 : -1;
    });
    if (current) {
      tree.focus = current.getAttribute("data-path");
      if (hadFocus) {
        current.focus();
      }
    }
    var count = Object.keys(tree.picked).length;
    view.picks.disabled = count === 0;
    view.picks.textContent = count ? "Delete " + count + " Selected" : "Delete Selected";
  }

  // Returns the rows of the tree that are items, in their order.
  function treeItems() {
    return Array.prototype.filter.call(view.tree.children, function (line) {
      return line.getAttribute("role") === "treeitem";
    });
  }

  // Creates a drawing of the guides of the tree: a path in a box of the given width, 32 pixels high.
  function guide(width, d) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.setAttribute("class", "unas-s3-guide");
    svg.setAttribute("width", width);
    svg.setAttribute("height", "32");
    svg.setAttribute("viewBox", "0 0 " + width + " 32");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", d);
    svg.appendChild(path);
    return svg;
  }

  // Creates the guide of an ancestor column of a row: the line of the folder above that ancestor goes on down while the ancestor has a row after it.
  function guideOf(rows, index, level) {
    var ancestor = rows[rows[index].anc[level]];
    return ancestor.pos < ancestor.group.length ? guide(32, "M15.5 0v32") : slot(32);
  }

  // Creates the elbow of a row under its folder: a tee when a row follows it, a corner for the last row.
  function elbowOf(row) {
    return guide(32, row.pos < row.group.length ? "M15.5 0v32M8 16h16" : "M15.5 0v16h16.5");
  }

  // Creates a plain slot of the given width, in the height of a row.
  function slot(width) {
    var node = block("span", "slot");
    node.style.width = width + "px";
    return node;
  }

  // Creates the box that opens or closes a folder, with the plus or the minus of Drive.
  function expanderOf(where, row) {
    var node = block("span", "expander");
    var box = block("span", "box");
    box.setAttribute("aria-hidden", "true");
    box.appendChild(icon(row.open ? "minus" : "add"));
    node.appendChild(box);
    node.addEventListener("click", function () {
      treeSetOpen(where, row.path, !row.open);
    });
    return node;
  }

  // Creates the checkbox of a row: checked when the row or a row above it is checked, dashed when a row below it is.
  function checkboxOf(where, row) {
    var checked = treeChecked(row.path);
    var mixed = treeMixed(row.path);
    var box = block("label", "cb" + (checked ? " on" : ""));
    var input = document.createElement("input");
    input.type = "checkbox";
    input.tabIndex = -1;
    input.checked = checked;
    input.indeterminate = mixed;
    input.setAttribute("aria-checked", mixed ? "mixed" : String(checked));
    input.setAttribute("aria-label", "Select " + row.name);
    input.addEventListener("change", function () {
      treeToggle(where, row.path);
    });
    box.appendChild(input);
    if (checked || mixed) {
      var mark = block("span", "mark");
      mark.appendChild(icon(checked ? "check" : "minus"));
      box.appendChild(mark);
    }
    return box;
  }

  // Creates the icon of a row: a bucket or a folder, or a file for an object.
  function iconOf(row) {
    var holder = block("span", row.kind === "object" ? "tico file" : "tico");
    holder.appendChild(icon(row.kind === "object" ? "file" : row.kind === "folder" ? "folder" : "bucket"));
    return holder;
  }

  // Creates the name of a row: a bucket or a folder is pressed to open its address; an object is only shown.
  function nameOf(where, row) {
    var name = block("span", "tname", row.name);
    name.title = row.name;
    if (row.kind !== "object") {
      name.addEventListener("click", function () {
        var address = pathFor(where.bucket, row.path);
        if (window.location.pathname !== address) {
          go(address);
        }
      });
    }
    return name;
  }

  // Adds to an object row its actions, shown while the row is pointed at or focused, then its size and its date, quiet at
  // the right. The actions take their room from the name, so that they never cover the size or the date.
  function objectParts(where, node, row) {
    var actions = block("div", "actions");
    var download = block("a", "link", "Download");
    var remove = button("Delete", true);
    download.href = API + bucketPath(where.bucket) + "/object?key=" + encodeURIComponent(row.path);
    download.setAttribute("download", "");
    remove.setAttribute("aria-label", "Delete " + row.path);
    remove.addEventListener("click", function () {
      removeObject(where, { key: row.path, size: row.size });
    });
    actions.appendChild(download);
    actions.appendChild(remove);
    actions.appendChild(copyButton("Key", row.path));
    node.appendChild(actions);
    node.appendChild(block("span", "meta", formatBytes(row.size)));
    node.appendChild(block("span", "meta", new Date(row.modified).toLocaleString()));
  }

  // Creates the line of one row of the tree: the guides of its ancestors and its elbow, its box or its dash, its checkbox,
  // its icon and its name. A note or a button of a level is a line without a checkbox.
  function treeNode(where, rows, index) {
    var row = rows[index];
    var line = block("li", "row");
    var node = block("div", "node");
    line.appendChild(node);
    for (var level = 2; level < row.level; level++) {
      node.appendChild(guideOf(rows, index, level));
    }
    if (row.kind === "note" || row.kind === "more") {
      line.setAttribute("role", "none");
      noteParts(where, row, node);
      return line;
    }
    treeItemAttributes(line, row);
    if (row.level > 1) {
      node.appendChild(elbowOf(row));
    }
    if (row.kind === "folder") {
      node.appendChild(expanderOf(where, row));
    } else if (row.kind === "object") {
      node.appendChild(guide(24, "M0 16h24"));
    } else {
      node.appendChild(slot(32));
    }
    node.appendChild(checkboxOf(where, row));
    node.appendChild(iconOf(row));
    node.appendChild(nameOf(where, row));
    if (row.kind === "object") {
      objectParts(where, node, row);
    }
    return line;
  }

  // Completes the line of a note or of a button of a level: the elbow, the space of the boxes, then the text or the button.
  function noteParts(where, row, node) {
    if (row.level > 1) {
      node.appendChild(elbowOf(row));
    }
    node.appendChild(slot(80));
    if (row.kind === "more") {
      var more = button("Load More");
      more.disabled = row.pending;
      more.addEventListener("click", function () {
        if (!tree.lists[row.prefix].pending) {
          treeLoad(where, row.prefix);
        }
      });
      node.appendChild(more);
    } else {
      node.appendChild(block("span", row.bad ? "tname danger" : "tname quiet", row.text));
    }
  }

  // Sets the attributes of a row that is an item: its level, its place among its siblings, its state and its focus.
  function treeItemAttributes(line, row) {
    var checked = treeChecked(row.path);
    line.setAttribute("role", "treeitem");
    line.setAttribute("aria-level", String(row.level));
    line.setAttribute("aria-setsize", String(row.group.length));
    line.setAttribute("aria-posinset", String(row.pos));
    line.setAttribute("aria-selected", String(checked));
    line.setAttribute("data-path", row.path);
    line.setAttribute("data-kind", row.kind);
    if (row.kind !== "object") {
      line.setAttribute("aria-expanded", String(Boolean(row.open)));
    }
    if (checked) {
      line.className += " unas-s3-picked";
    }
  }

  // Moves through the tree: arrows, Home and End move the focus, Right and Left open and close a folder, Space checks a row, Enter opens a folder.
  function treeKey(event) {
    var line = event.target.closest ? event.target.closest('[role="treeitem"]') : null;
    if (!line) {
      return;
    }
    var items = treeItems();
    var at = items.indexOf(line);
    var path = line.getAttribute("data-path");
    var folder = line.getAttribute("data-kind") !== "object";
    var open = line.getAttribute("aria-expanded") === "true";
    var level = Number(line.getAttribute("aria-level"));
    var where = view.where;
    var target = null;
    switch (event.key) {
      case "ArrowDown":
        target = items[at + 1];
        break;
      case "ArrowUp":
        target = items[at - 1];
        break;
      case "Home":
        target = items[0];
        break;
      case "End":
        target = items[items.length - 1];
        break;
      case "ArrowRight":
        if (folder && !open) {
          treeSetOpen(where, path, true);
        } else if (items[at + 1] && Number(items[at + 1].getAttribute("aria-level")) > level) {
          target = items[at + 1];
        }
        break;
      case "ArrowLeft":
        if (folder && open) {
          treeSetOpen(where, path, false);
        } else {
          target = parentItem(items, at, level);
        }
        break;
      case " ":
        treeToggle(where, path);
        break;
      case "Enter":
        if (folder) {
          go(pathFor(where.bucket, path));
        }
        break;
      default:
        return;
    }
    event.preventDefault();
    if (target) {
      target.focus();
    }
  }

  // Returns the item above a row of the tree that is one level up, or undefined at the top.
  function parentItem(items, at, level) {
    for (var index = at - 1; index >= 0; index--) {
      if (Number(items[index].getAttribute("aria-level")) === level - 1) {
        return items[index];
      }
    }
    return undefined;
  }

  // Keeps the row that holds the focus as the one the Tab key reaches: the focus of the tree is roving.
  function treeFocused(event) {
    var line = event.target.closest ? event.target.closest('[role="treeitem"]') : null;
    if (line) {
      tree.focus = line.getAttribute("data-path");
      treeItems().forEach(function (item) {
        item.tabIndex = item === line ? 0 : -1;
      });
    }
  }

  // Deletes the rows checked: the bucket alone through its own dialog, or the rows together after one question.
  function removeChecked(where) {
    var picks = Object.keys(tree.picked).sort();
    if (picks[0] === "") {
      measureBucket(where.bucket).then(function (usage) {
        removeAll({ bucket: where.bucket, prefix: "" }, usage);
      }, function (error) {
        report(BAD, "Not measured: " + error.message);
      });
      return;
    }
    removeRows(where, picks);
  }

  // Measures the folders checked, then asks once before deleting the rows checked. A folder too large for one call is refused.
  function removeRows(where, picks) {
    var folders = picks.filter(isFolder);
    report(MUTED, "Counting the rows checked\u2026");
    Promise.all(folders.map(function (prefix) {
      return call("GET", bucketPath(where.bucket) + "/usage?prefix=" + encodeURIComponent(prefix));
    })).then(function (usages) {
      var usageOf = {};
      folders.forEach(function (prefix, index) {
        usageOf[prefix] = usages[index];
      });
      var large = folders.filter(function (prefix) {
        return !usageOf[prefix].complete || usageOf[prefix].objects > MAX_PURGE;
      });
      if (large.length) {
        report(BAD, "The folder \"" + large[0] + "\" holds more than " + MAX_PURGE.toLocaleString("en-US") +
          " objects: delete it with an S3 client, or delete it in Drive.");
        return;
      }
      askRows(where, picks, usageOf);
    }, function (error) {
      report(BAD, "Not counted: " + error.message);
    });
  }

  // Shows the dialog of the rows checked, with what each one removes, then deletes them when it is confirmed.
  function askRows(where, picks, usageOf) {
    var objects = picks.filter(function (pick) {
      return !isFolder(pick);
    }).map(treeObject);
    var folders = picks.filter(isFolder);
    var objectBytes = objects.reduce(function (sum, object) {
      return sum + object.size;
    }, 0);
    var below = folders.reduce(function (sum, prefix) {
      return sum + usageOf[prefix].objects;
    }, 0);
    var belowBytes = folders.reduce(function (sum, prefix) {
      return sum + usageOf[prefix].bytes;
    }, 0);
    var effects = [];
    if (objects.length) {
      effects.push("Delete " + countObjects(objects.length) + " (" + formatBytes(objectBytes) + ") of the bucket \"" + where.bucket + "\"");
    }
    if (folders.length) {
      effects.push("Remove " + (folders.length === 1 ? "1 folder" : folders.length + " folders") + " and the " + countObjects(below) +
        " (" + formatBytes(belowBytes) + ") below them");
    }
    dialog({
      title: "Delete " + picks.length + (picks.length === 1 ? " row" : " rows") + "?", label: "Delete", wait: REMOVAL_WAIT,
      effects: effects, question: "This page cannot bring them back."
    }, function () {
      purgeRows(where, picks, usageOf);
    });
  }

  // Deletes one row checked with the call of the service for it: an object by its key, a folder by its prefix with the count it was shown.
  function removeRow(where, pick, usage) {
    if (!usage) {
      return call("DELETE", bucketPath(where.bucket) + "/object?key=" + encodeURIComponent(pick));
    }
    return call("DELETE", bucketPath(where.bucket) + "/objects?prefix=" + encodeURIComponent(pick) + "&expect=" + usage.objects);
  }

  // Deletes the rows checked one after the other, and stops at the first refusal.
  function purgeRows(where, picks, usageOf) {
    report(MUTED, "Deleting " + picks.length + (picks.length === 1 ? " row" : " rows") + "\u2026");
    picks.reduce(function (chain, pick) {
      return chain.then(function () {
        return removeRow(where, pick, usageOf[pick]);
      });
    }, Promise.resolve()).then(function () {
      endRemoval(where, GOOD, "The rows checked are deleted.");
    }, function (error) {
      endRemoval(where, BAD, "Not deleted: " + error.message);
    });
  }

  // Ends a removal: the levels are read again, the sizes are measured again, and the page says how it went.
  function endRemoval(where, color, text) {
    treeForget();
    delete state.usage[where.bucket];
    if (view && isAt(where)) {
      draw(where);
      report(color, text);
    }
  }

  // Adds a titled box to the panel, in the look of the boxes of the editor panels of Drive, and returns its body.
  function panelCard(parent, title) {
    var box = block("section", "card");
    box.appendChild(block("div", "card-head", title));
    parent.appendChild(box);
    return box.appendChild(block("div", "card-body"));
  }

  // Adds a labelled value to a box of the panel and returns the node of the value.
  function line(body, label, text) {
    body.appendChild(block("div", "label", label));
    return body.appendChild(block("div", "value", text));
  }

  // Draws the panel that opens on the right, where Drive opens its editors:
  // what the S3 server is doing and how a client connects. It names the key
  // pairs, never their secret.
  function drawPanel() {
    var panel = view.panel;
    var status = state.status;
    panel.textContent = "";
    panel.hidden = !state.panel || !status;
    if (panel.hidden) {
      return;
    }
    var known = STATES[status.state] || STATES.error;
    var head = block("header", "panel-head");
    var close = block("button", "close", "\u00d7");
    var body = block("div", "panel-body");
    close.type = "button";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", function () {
      state.panel = false;
      drawPanel();
    });
    head.appendChild(block("div", "strong truncate", "Connection Details"));
    head.appendChild(close);
    panel.appendChild(head);
    panel.appendChild(body);
    var server = panelCard(body, "S3 Server");
    var value = line(server, "State", "");
    value.className = "unas-s3-line";
    value.appendChild(ball(known.ball));
    value.appendChild(document.createTextNode(known.label));
    if (status.share) {
      line(server, "Shared Drive", status.share);
      line(server, "Folder of the Buckets", rootName() + " (each folder in it is a bucket, each file below is an object; S3 reaches nothing else of the shared drive)");
    }
    if (status.state !== "running") {
      line(server, "Cause", status.detail);
      line(server, "What to Do", known.steps[0]);
      known.steps.slice(1).forEach(function (command) {
        server.appendChild(block("pre", "code", command));
      });
    }
    if (!status.keyIds.length) {
      return;
    }
    var client = panelCard(body, "Client");
    var download = block("a", "link", "Download Certificate");
    line(client, status.endpoints.length > 1 ? "Endpoints" : "Endpoint", status.endpoints.join("\n"));
    line(client, "Addressing", "Path-style (the bucket goes in the path), any region");
    line(client, status.keyIds.length > 1 ? "Access Key IDs" : "Access Key ID", status.keyIds.join("\n"));
    line(client, "Secret Access Key", "Kept on the NAS in /persistent/unas-iscsi/s3/auth.env, next to its ID. This page never shows it.");
    download.href = API + "certificate";
    download.setAttribute("download", "unas-s3.crt");
    line(client, "Certificate", "Self-signed, valid until " + new Date(status.certificateExpires).toLocaleDateString() +
      ". Every client needs it.").appendChild(block("div", "links")).appendChild(download);
    panelCard(body, "AWS CLI Example").appendChild(block("pre", "code", [
      "export AWS_ACCESS_KEY_ID='" + status.keyIds[0] + "' AWS_SECRET_ACCESS_KEY='<secret access key>'",
      "export AWS_CA_BUNDLE=\"$PWD/unas-s3.crt\" AWS_DEFAULT_REGION=us-east-1",
      "export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required",
      "aws --endpoint-url " + status.endpoints[0] + " s3 ls"
    ].join("\n")));
  }

  // Says what is wrong with the name of a folder, or nothing.
  function folderProblem(name) {
    var bad = name === "" || name === "." || name === ".." || name.length > 255 || /[\/\\\u0000-\u001f\u007f]/.test(name);
    return bad ? "1 to 255 characters, without / or \\, and not . or .." : "";
  }

  // Asks the name of a bucket and creates it.
  function createBucket() {
    dialog({
      title: "Create Bucket", label: "Create",
      question: "A bucket is a new folder in \"" + rootName() + "\" of Drive.",
      field: {
        label: "Bucket Name", hint: "3 to 63 lower-case letters, digits or dashes",
        check: function (name) {
          return BUCKET_NAME.test(name) ? "" : "3 to 63 lower-case letters, digits or dashes; a letter or a digit first and last";
        }
      }
    }, function (name) {
      call("POST", "buckets", { name: name }).then(function () {
        return loadState();
      }).then(function () {
        go(pathFor(name, ""));
        report(GOOD, "Bucket \"" + name + "\" created.");
      }, function (error) {
        report(BAD, "Bucket not created: " + error.message);
      });
    });
  }

  // Asks the name of a folder and opens it. Nothing is created: the folder exists once an object is uploaded to it.
  function newFolder(where) {
    dialog({
      title: "New Folder", label: "Open",
      question: "The folder is created by the first object uploaded to it.",
      field: { label: "Folder Name", hint: "It is added below " + where.bucket + "/" + where.prefix, check: folderProblem }
    }, function (name) {
      go(pathFor(where.bucket, where.prefix + name + "/"));
    });
  }

  // Asks before deleting one object, then deletes it.
  function removeObject(where, object) {
    var name = object.key.slice(where.prefix.length);
    dialog({
      title: "Delete \"" + name + "\"?", label: "Delete", wait: REMOVAL_WAIT,
      effects: ["Delete this object of " + formatBytes(object.size) + " from the bucket \"" + where.bucket + "\"",
        "Delete the file from the shared drive: it is the same file"],
      question: "This page cannot bring it back."
    }, function () {
      report(MUTED, "Deleting " + name + "\u2026");
      call("DELETE", bucketPath(where.bucket) + "/object?key=" + encodeURIComponent(object.key)).then(function () {
        treeForget();
        delete state.usage[where.bucket];
        if (view && isAt(where)) {
          draw(where);
          report(GOOD, "\"" + name + "\" deleted.");
        }
      }, function (error) {
        report(BAD, "Not deleted: " + error.message);
      });
    });
  }

  // Asks before deleting a bucket, or a folder with everything below it, then
  // deletes it. The service is told how many objects the user was shown: it
  // refuses when that number has changed.
  function removeAll(where, usage) {
    var what = where.prefix ? "folder \"" + where.prefix + "\"" : "bucket \"" + where.bucket + "\"";
    if (!usage.complete || usage.objects > MAX_PURGE) {
      report(BAD, "This " + (where.prefix ? "folder" : "bucket") + " holds more than " + MAX_PURGE.toLocaleString("en-US") +
        " objects: delete them with an S3 client, or delete the folder in Drive.");
      return;
    }
    var path = bucketPath(where.bucket) + (where.prefix ? "/objects?prefix=" + encodeURIComponent(where.prefix) + "&" : "?") + "expect=" + usage.objects;
    var folders = where.prefix.split("/").filter(Boolean);
    var parent = folders.slice(0, -1);
    var name = folders.length ? folders[folders.length - 1] : where.bucket;
    dialog({
      title: "Delete the " + what + "?", label: "Delete", wait: REMOVAL_WAIT,
      effects: ["Delete " + countObjects(usage.objects) + " (" + formatBytes(usage.bytes) + "), which are files of the shared drive",
        where.prefix ? "Remove the folder and the folders below it" : "Remove the bucket, which is a folder of \"" + rootName() + "\" in Drive"],
      question: "This page cannot bring them back. Type the name of the " + (where.prefix ? "folder" : "bucket") + " to confirm.",
      field: {
        label: where.prefix ? "Folder Name" : "Bucket Name", hint: name,
        check: function (text) {
          return text === name ? "" : "Type the name exactly: " + name;
        }
      }
    }, function () {
      report(MUTED, "Deleting the " + what + "\u2026");
      call("DELETE", path).then(function () {
        treeForget();
        delete state.usage[where.bucket];
        return where.prefix ? null : loadState();
      }).then(function () {
        go(where.prefix ? pathFor(where.bucket, parent.join("/") + (parent.length ? "/" : "")) : HOME);
        report(GOOD, "The " + what + " is deleted.");
      }, function (error) {
        report(BAD, "Not deleted: " + error.message);
      });
    });
  }

  // Shows in the strip of the page the upload that runs, with a button to cancel it.
  function showTransfer(text, share) {
    var strip = view.strip;
    var bar = block("span", "bar wide");
    var cancel = button("Cancel");
    var percent = Math.round(share * 100);
    strip.textContent = "";
    strip.style.display = "flex";
    bar.appendChild(document.createElement("span")).style.width = percent + "%";
    bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-valuenow", String(percent));
    cancel.addEventListener("click", function () {
      if (transfer) {
        transfer.abort();
      }
    });
    strip.appendChild(block("div", "truncate grow", text));
    strip.appendChild(bar);
    strip.appendChild(block("div", "percent", percent + " %"));
    strip.appendChild(cancel);
  }

  // Sends one file as an object and resolves when the service has stored it.
  // The file goes in one request, which the browser reads from the disk as it sends it.
  function sendObject(bucket, key, file, label) {
    return new Promise(function (resolve, reject) {
      var request = new XMLHttpRequest();
      request.open("PUT", API + bucketPath(bucket) + "/object?key=" + encodeURIComponent(key));
      request.setRequestHeader("X-CSRF-Token", csrfToken);
      request.upload.addEventListener("progress", function (event) {
        if (view && event.lengthComputable && event.total) {
          showTransfer(label, event.loaded / event.total);
        }
      });
      request.addEventListener("load", function () {
        csrfToken = request.getResponseHeader("X-Csrf-Token") || csrfToken;
        try {
          resolve(answerOf(request.status, request.responseText));
        } catch (refused) {
          reject(refused);
        }
      });
      request.addEventListener("error", function () {
        reject(new Error("the connection to the NAS failed"));
      });
      request.addEventListener("abort", function () {
        reject(new Error("cancelled"));
      });
      transfer = request;
      showTransfer(label, 0);
      request.send(file);
    });
  }

  // Uploads files to a folder, one after the other, and stops at the first
  // that fails. An object that has the name of a file is replaced only after
  // the user confirmed it.
  function uploadFiles(where, files) {
    var total = files.length;
    var limit = state.status.maxUploadBytes;

    // Ends the uploads: frees the strip, draws the folder again when it is still shown, and says how it went.
    function finish(color, text) {
      transfer = null;
      treeForget();
      delete state.usage[where.bucket];
      if (view) {
        view.strip.style.display = "none";
        if (isAt(where)) {
          draw(where);
        }
        report(color, text);
      }
    }

    // Uploads the next file, after asking when it would replace an object.
    function next() {
      var file = files.shift();
      if (!file) {
        finish(GOOD, countObjects(total) + " uploaded.");
        return;
      }
      var key = where.prefix + file.name;
      var label = "Uploading " + file.name + " (" + (total - files.length) + " of " + total + ")";
      if (file.size > limit) {
        finish(BAD, "Upload stopped: " + file.name + " is larger than " + formatBytes(limit) + ", the most this page sends. Use an S3 client.");
        return;
      }
      call("GET", bucketPath(where.bucket) + "/exists?key=" + encodeURIComponent(key)).then(function (answer) {
        if (!view) {
          throw new Error("the S3 page was closed");
        }
        if (!answer.exists) {
          return sendObject(where.bucket, key, file, label);
        }
        return new Promise(function (resolve, reject) {
          dialog({
            title: "Replace \"" + file.name + "\"?", label: "Replace", wait: REMOVAL_WAIT,
            effects: ["Replace the object that has this name in " + where.bucket + "/" + where.prefix],
            question: "This page cannot bring the replaced object back."
          }, function () {
            resolve(sendObject(where.bucket, key, file, label));
          }, function () {
            reject(new Error("the object that has this name was kept"));
          });
        });
      }).then(next, function (error) {
        finish(BAD, "Upload stopped at " + file.name + ": " + error.message);
      });
    }
    if (!total) {
      return;
    }
    // The upload is taken at once, so that a second one cannot start while the first file is checked.
    transfer = { abort: function () {} };
    next();
  }

  // Opens, updates or removes the page for what the address names, and keeps
  // the S3 entry on the rail. Drive changes page without reloading: the
  // address is the only reliable signal, read at every tick.
  function follow() {
    if (!usable) {
      return;
    }
    adoptCarrier();
    ensureEntry();
    var where = parsePath(window.location.pathname);
    var key = where ? window.location.pathname : null;
    if (!where) {
      under = window.location.pathname + window.location.search + window.location.hash;
    }
    if (key !== shown) {
      shown = key;
      if (!where) {
        removePage();
      } else if (view) {
        draw(where);
      } else {
        buildPage();
        draw(where);
        reload();
      }
    }
    if (view) {
      place();
    }
    syncEntry();
  }

  // Adds the styles of the page. They are the rules of the Drive 4.7.13
  // screens the page is modelled on, copied under the names of this page: the
  // layout, the filter column and the LUN table of the iSCSI screen, and the
  // components of the UniFi design system they are made of (search field,
  // secondary button, inline button, panel card, radio, status ball, table,
  // progress bar, breadcrumbs, side panel). The colours are the design tokens
  // of Drive, with their light values when a token is missing. The last rules
  // show the entry of the page of Drive below as idle while the S3 page is open.
  function addStyles() {
    var page = "#" + PAGE_ID;
    var c = page + " .unas-s3-";
    var style = document.createElement("style");
    style.textContent = [
      // Design tokens of Drive, light values as fallback. The hover colour of a row is a fixed colour in Drive, one per theme.
      page + "{--s3-n0:var(--color-neutral-00,#fff);--s3-n1:var(--color-neutral-01,#f9fafa);--s3-n2:var(--color-neutral-02,#f4f5f6);" +
        "--s3-n3:var(--color-neutral-03,#eeeff1);--s3-n4:var(--color-neutral-04,#dee0e3);--s3-n6:var(--color-neutral-06,#c2c6cb);" +
        "--s3-n7:var(--color-neutral-07,#9fa5ad);--s3-n8:var(--color-neutral-08,#808893);--s3-n9:var(--color-neutral-09,#676f79);" +
        "--s3-n10:var(--color-neutral-10,#50565e);--s3-n11:var(--color-neutral-11,#3b3f45);--s3-n12:var(--color-neutral-12,#212327);" +
        "--s3-divider:var(--color-divider,rgba(33,35,39,.07));--s3-blue1:var(--color-ublue-01,#e5f1ff);--s3-blue3:var(--color-ublue-03,#99c5ff);" +
        "--s3-blue5:var(--color-ublue-05,#338bff);--s3-blue6:var(--color-ublue-06,#006fff);--s3-blue7:var(--color-ublue-07,#0058cc);" +
        "--s3-green:var(--color-green-06,#38cc65);--s3-red:var(--color-red-06,#f0383b);--s3-orange:var(--color-orange-06,#f5a524);--s3-hover:#21232705;" +
        "position:fixed;right:0;bottom:0;z-index:2147483002;display:flex;background:var(--s3-n0);color:var(--s3-n10);" +
        "font:400 13px/20px var(--desktop-font-family-default,Inter,Lato,Arial,sans-serif)}",
      page + "[data-theme=dark]{--s3-hover:#f9fafa05}",
      page + " *{box-sizing:border-box}",
      page + " [hidden]{display:none!important}",
      // Layout of the iSCSI screen: its left sidebar and its right content.
      c + "side{display:flex;flex-direction:column;flex-shrink:0;gap:8px;width:272px;padding:12px;overflow:auto;border-right:1px solid var(--s3-divider)}",
      c + "column{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}",
      c + "main{display:flex;flex-direction:column;flex:1;min-height:0;padding:12px;overflow:auto;background:var(--s3-n0)}",
      c + "grow{flex:1;min-width:0}",
      c + "truncate{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}",
      c + "strong{color:var(--s3-n12);font-weight:600}",
      c + "origin{padding:0 8px;font-size:11px;line-height:16px;color:var(--s3-n8)}",
      // Search field, secondary variant.
      c + "search{display:flex;align-items:center;flex-shrink:0;height:32px;border-radius:4px;background:var(--s3-n2);transition:box-shadow 50ms}",
      c + "search:focus-within{box-shadow:inset 0 0 0 1px var(--s3-blue6)}",
      c + "search svg{flex:none;margin-left:8px;color:var(--s3-n8)}",
      c + "search input{flex:1;min-width:0;margin:0 8px;padding:0;border:0;outline:0;background:none;color:var(--s3-n12);font:inherit;-webkit-appearance:none;appearance:none}",
      c + "search input::placeholder{color:var(--s3-n6)}",
      // Button, secondary variant, medium, full width ("Create LUN").
      c + "create{display:flex;align-items:center;justify-content:center;flex-shrink:0;width:100%;height:36px;padding:0 16px;border:1px solid;" +
        "border-radius:6px;background:transparent;color:var(--s3-blue6);font:inherit;line-height:24px;letter-spacing:.25px;cursor:pointer}",
      c + "create svg{margin-right:4px}",
      c + "create:hover{background:var(--s3-blue1);color:var(--s3-blue5)}",
      c + "create:active{background:transparent;color:var(--s3-blue7)}",
      c + "create:disabled{color:var(--s3-blue3);pointer-events:none}",
      c + "create:focus-visible{outline:none;box-shadow:0 0 0 1px #66a8ff}",
      // Panel card as the filter column styles it, with its trigger and its section.
      c + "groups{display:flex;flex-direction:column}",
      c + "group{border-bottom:1px solid var(--s3-n3)}",
      c + "group-head{display:flex;align-items:center;justify-content:space-between;width:100%;padding:6px 8px;border:0;background:transparent;" +
        "color:var(--s3-n12);font:inherit;font-weight:600;text-align:start;cursor:pointer}",
      c + "group-head svg{flex:none;color:var(--s3-n8)}",
      c + "group-head[aria-expanded=false] svg{transform:rotate(180deg)}",
      c + "group-body{display:flex;flex-direction:column;gap:8px;padding:0 8px 6px;color:var(--s3-n10)}",
      // Radio with its label: the box, the status ball and the truncated text.
      c + "choice," + c + "line{display:flex;align-items:center;gap:8px;min-height:20px;color:var(--s3-n10);text-decoration:none}",
      c + "choice{cursor:pointer}",
      c + "radio{position:relative;flex:0 0 16px;width:16px;height:16px;border:1px solid var(--s3-n6);border-radius:100%}",
      c + "choice:hover .unas-s3-radio{border-color:var(--s3-n7)}",
      c + "choice[aria-checked=true] .unas-s3-radio{border-color:var(--s3-blue6)}",
      c + "choice[aria-checked=true] .unas-s3-radio:after{content:'';position:absolute;top:4px;left:4px;width:6px;height:6px;border-radius:100%;background:var(--s3-blue6)}",
      c + "choice:focus-visible{outline:none}",
      c + "choice:focus-visible .unas-s3-radio{border:2px solid #66a8ff}",
      // Status ball, medium.
      c + "ball{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%}",
      c + "ball.unas-s3-success{background:var(--s3-green)}",
      c + "ball.unas-s3-warning{background:var(--s3-orange)}",
      c + "ball.unas-s3-danger{background:var(--s3-red)}",
      c + "ball.unas-s3-neutral{background:var(--s3-n3)}",
      // Inline button, emphasis and destructive colours.
      c + "links{display:flex;align-items:center;gap:12px}",
      c + "pad{padding:0 8px}",
      c + "link{display:inline-flex;align-items:center;gap:4px;padding:0;border:0;border-radius:4px;background:transparent;color:var(--s3-blue6);" +
        "font:inherit;text-decoration:none;white-space:nowrap;cursor:pointer}",
      c + "link:hover{color:var(--s3-blue7)}",
      c + "link:disabled{color:var(--s3-blue3);cursor:default}",
      c + "link:focus-visible{outline:1px solid #66a8ff;outline-offset:1px}",
      c + "link.unas-s3-danger{color:var(--s3-red)}",
      c + "link.unas-s3-danger:disabled{opacity:.45}",
      // Table: header cells, rows of 32 pixels, the hover colour, the content shown on hover.
      c + "table{width:100%;table-layout:fixed;border-collapse:collapse;border-bottom:1px solid var(--s3-divider)}",
      c + "narrow{width:40px}",
      c + "table th{height:32px;padding:0 32px 0 8px;border-bottom:1px solid var(--s3-divider);color:var(--s3-n12);font-weight:600;line-height:16px;" +
        "text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;user-select:none}",
      c + "table td{height:32px;padding:0 32px 0 8px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      c + "table th:first-child," + c + "table td:first-child{padding:0 8px;text-align:center}",
      c + "table tbody tr{transition:color .1s linear}",
      c + "table tbody tr:not(:first-child) td{border-top:1px solid var(--s3-divider)}",
      c + "table tbody tr:hover{background:var(--s3-hover)}",
      c + "table tr.unas-s3-press{cursor:pointer}",
      c + "table tr.unas-s3-press:focus-visible{outline:1px solid #66a8ff;outline-offset:-1px}",
      // Tree of the bucket, as the tree of the source of a backup in Drive: rows of 32 pixels, guides in columns of 32,
      // a box that opens a folder, a checkbox of 24 pixels, the icon, the name, and the size and date of an object at the right.
      c + "tree{margin:0;padding:0;list-style:none}",
      c + "row{margin:0;padding:0;outline:0}",
      c + "node{position:relative;display:flex;align-items:center;height:32px;border-bottom:1px solid var(--s3-n3)}",
      c + "row.unas-s3-picked>.unas-s3-node{background:var(--s3-blue1)}",
      c + "row:focus-visible>.unas-s3-node{outline:1px solid #66a8ff;outline-offset:-1px}",
      c + "row:hover .unas-s3-tname{color:var(--s3-n12)}",
      c + "guide{display:block;flex:none}",
      c + "guide path{fill:none;stroke:var(--s3-n3);stroke-width:1;shape-rendering:crispEdges}",
      c + "slot{flex:none;height:32px}",
      c + "expander{display:flex;align-items:center;justify-content:center;flex:none;width:32px;height:32px;cursor:pointer}",
      c + "box{display:flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;border:1px solid var(--s3-n3);" +
        "border-radius:4px;background:var(--s3-n0);color:var(--s3-n8)}",
      c + "box svg{width:20px;height:20px}",
      c + "cb{position:relative;flex:none;width:24px;height:32px;cursor:pointer}",
      c + "cb input{position:absolute;left:2px;top:8px;width:16px;height:16px;margin:0;-webkit-appearance:none;appearance:none;" +
        "border:1px solid var(--s3-n6);border-radius:4px;background:var(--s3-n0);cursor:pointer}",
      c + "cb:hover input{border-color:var(--s3-n7)}",
      c + "cb.unas-s3-on input," + c + "cb input:indeterminate{background:var(--s3-blue6);border-color:var(--s3-blue6)}",
      c + "cb .unas-s3-mark{position:absolute;left:2px;top:8px;width:16px;height:16px;color:#fff;pointer-events:none}",
      c + "cb .unas-s3-mark svg{width:16px;height:16px}",
      c + "tico{display:flex;flex:none;margin-right:4px;color:var(--s3-blue5)}",
      c + "tico svg{width:20px;height:20px}",
      c + "tico.unas-s3-file{color:var(--s3-n8)}",
      c + "tname{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--s3-n10);line-height:24px;font-size:13px}",
      c + "tname.unas-s3-quiet{color:var(--s3-n8);white-space:normal}",
      c + "tname.unas-s3-danger{color:var(--s3-red);white-space:normal}",
      c + "meta{flex:none;margin-left:16px;color:var(--s3-n8);font-size:12px;line-height:16px;white-space:nowrap}",
      c + "actions{display:none;flex:none;align-items:center;gap:12px;margin-left:16px}",
      c + "row:hover>.unas-s3-node>.unas-s3-actions," + c + "row:focus-within>.unas-s3-node>.unas-s3-actions{display:flex}",
      // Progress bar, medium, as the Usage column of the LUN table has it: 72 pixels wide.
      c + "usage{display:flex;align-items:center;gap:4px}",
      c + "bar{flex:none;width:72px;height:4px;margin:8px 0;border-radius:16px;background:var(--s3-n4);overflow:hidden}",
      c + "bar span{display:block;height:100%;border-radius:16px;background:var(--s3-blue6)}",
      c + "bar.unas-s3-wide{width:160px}",
      // Breadcrumbs, and the actions beside them.
      c + "tools{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;min-height:32px;padding:0 8px}",
      c + "crumbs{display:flex;flex:1;align-items:baseline;gap:4px;min-width:160px;margin:0;padding:0;list-style:none}",
      c + "crumbs li{flex-shrink:1;min-width:2ch;max-width:152px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      c + "crumbs li.unas-s3-sep{flex:none;min-width:0;color:var(--s3-n8)}",
      c + "crumbs a{border-radius:4px;color:var(--s3-n9);text-decoration:none}",
      c + "crumbs a:hover{color:var(--s3-n10)}",
      c + "crumbs li.unas-s3-current{color:var(--s3-n11)}",
      c + "summary{padding:0 8px 8px;color:var(--s3-n8)}",
      c + "status{flex:none;min-height:20px;padding:0 8px}",
      c + "loading{padding:8px;color:var(--s3-n8)}",
      // Card of the dashboard of Drive ("File Services"): the card, its header, its rows, the copy button.
      c + "head{display:flex;flex:none;flex-wrap:wrap;align-items:flex-start;gap:12px;margin-bottom:8px}",
      c + "info{display:flex;flex-direction:column;flex:none;width:320px;max-width:100%;padding:12px;gap:8px;border-radius:4px;border:1px solid var(--s3-n3)}",
      c + "info-head{display:flex;align-items:center;min-height:24px;color:var(--s3-n12);font-weight:700}",
      c + "property{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:20px}",
      c + "property-label{flex:none;color:var(--s3-n10)}",
      c + "property-value{display:flex;align-items:center;gap:2px;min-width:0;color:var(--s3-n8)}",
      c + "copy{display:inline-flex;flex:none;padding:0;border:0;border-radius:4px;background:transparent;color:var(--s3-blue6);cursor:pointer}",
      c + "copy:hover{color:var(--s3-blue7)}",
      c + "copy:focus-visible{outline:1px solid #66a8ff}",
      // Toast of Drive, at the top right of its content.
      c + "toast{position:absolute;top:20px;right:20px;z-index:1;display:flex;align-items:center;gap:8px;max-width:337px;padding:12px 16px;" +
        "border-radius:8px;background:#383838;color:#fff}",
      // The message Drive shows when there is no LUN.
      c + "notice{display:flex;flex-direction:column;gap:4px;padding:20px 4px 0;max-width:560px}",
      c + "text{white-space:pre-wrap}",
      c + "code{margin:4px 0 0;padding:8px;border-radius:4px;background:var(--s3-n2);color:var(--s3-n12);" +
        "font:12px/18px ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;word-break:break-all;user-select:all}",
      // The strip of the upload that runs.
      c + "strip{display:none;flex:none;align-items:center;gap:12px;padding:8px 20px;border-top:1px solid var(--s3-divider)}",
      c + "percent{flex:none;width:40px;text-align:right}",
      // Side panel with its header, and the secondary panel card for its boxes.
      c + "panel{display:flex;flex-direction:column;flex:none;width:384px;max-width:100%;background:var(--s3-n1);" +
        "box-shadow:-4px 0 48px #2123271f,0 0 1px #21232714}",
      c + "panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:40px;padding:8px 16px}",
      c + "close{padding:0 4px;border:0;border-radius:4px;background:transparent;color:var(--s3-n8);font-size:20px;line-height:20px;cursor:pointer}",
      c + "close:hover{color:var(--s3-n10)}",
      c + "panel-body{flex:1;padding:0 8px 16px 16px;overflow:hidden auto;scrollbar-gutter:stable}",
      c + "card{margin-bottom:16px;border-radius:4px;background:var(--s3-n0);box-shadow:0 0 0 1px var(--s3-n3) inset}",
      c + "card-head{padding:6px 8px;color:var(--s3-n12);font-weight:600}",
      c + "card-body{display:flex;flex-direction:column;gap:4px;padding:0 8px 6px}",
      c + "label{margin-top:4px;color:var(--s3-n8);font-size:11px;line-height:16px}",
      c + "value{color:var(--s3-n12);white-space:pre-wrap;word-break:break-word}",
      "@media (max-width:760px){" + page + "{flex-direction:column}" + c + "side{width:auto;max-height:40%;border-right:0;border-bottom:1px solid var(--s3-divider)}" +
        c + "panel{width:auto;max-height:50%}}",
      "html[" + MARK + "-open] " + RAIL + " " + RAIL_LINK + "[data-active]:not([" + MARK + "]):not([data-hovered]):not([data-pressed])" +
        "{color:var(--unas-s3-idle)!important}",
      // Drive paints the icon of its open page on the icon itself, in two tones. The icon of the S3 entry, copied from
      // the iSCSI one, takes the colour of its link instead, and so does the icon of the page of Drive below while the
      // S3 page is open, without its second tone.
      "[" + MARK + "=link] svg," + "html[" + MARK + "-open] " + RAIL + " " + RAIL_LINK + "[data-active]:not([" + MARK + "]):not([data-hovered]):not([data-pressed]) svg" +
        "{color:inherit!important}",
      "html[" + MARK + "-open] " + RAIL + " " + RAIL_LINK + "[data-active]:not([" + MARK + "]) svg [class*=twoTone]{display:none!important}",
      "[" + MARK + "=link]:focus-visible{outline:1px solid #66a8ff}"
    ].join("\n");
    document.head.appendChild(style);
  }

  // Starts the page when the guard of the loader is set and the service lets
  // this user use the S3 page. Without the guard, or on a refusal, Drive stays
  // as it is: no entry, no page. Any other failure is shown on the page.
  function start() {
    if (window[GUARD] !== true) {
      console.error("unas-pro-kit: the S3 page is not added, because the loader of the extension did not set its history guard. " +
        "Install the current platform/nas/nginx/shared-runnable-iscsi-ext.conf on the NAS.");
      return;
    }
    call("GET", "status").then(function (status) {
      state.status = status;
      usable = true;
    }, function (error) {
      usable = error.status !== 403 && error.status !== 501;
      state.failure = error.message;
    }).then(function () {
      if (!usable) {
        return;
      }
      addStyles();
      document.addEventListener("click", leaveOnRailPress, true);
      // A move in the history that ends on a page of Drive comes as popstate; one that ends on the S3 page comes from the guard.
      window.addEventListener("popstate", follow);
      window.addEventListener(GUARD_EVENT, follow);
      window.addEventListener("hashchange", follow);
      window.setInterval(follow, 500);
      follow();
    });
  }

  start();
})();
