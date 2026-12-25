// unas-pro-kit: appended by nginx to the main script of UniFi Drive. This line is expendable: it joins the last line of that script when that line has no end.
// Test of the React override. Drive describes its pages to React through createElement and the jsx
// functions of React: this script wraps them and adds two rows, S3 and iSCSI, to the card
// "File Services" of the dashboard, made of the components of Drive itself.
// It starts with ";" and catches its own errors: it stays valid whatever ends the script of Drive,
// and it can never stop Drive from starting.
;(function () {
  "use strict";

  // The list where webpack registers the chunks of Drive. Its name ends with the version of Drive:
  // apply.sh reads it in the main script of Drive and writes it here.
  var CHUNKS = "@DRIVE_CHUNKS@";
  // The names Drive gives its styled components: they come from its source files and stay in production.
  var CARD = "styles__DashboardCard";
  var ROW = "FileServices__Property";
  var API = "/proxy/drive/api/v2/iscsi/";
  var S3_STATES = { running: "Running", stopped: "Stopped", not_installed: "Not Installed", not_configured: "Not Installed", error: "Unavailable" };
  // Read from the console of the browser to check the override: window.unasProKit.
  var state = { installed: false, waiting: false, off: false, error: "", cards: 0, hits: 0 };
  window.unasProKit = state;

  // Keeps the cause of a failure where the console and the state show it.
  function report(what, error) {
    state.error = what + ": " + String(error && error.message ? error.message : error);
    console.error("unas-pro-kit: " + state.error);
  }

  // Returns the internal "require" of Drive, which webpack hands to the code of each chunk it registers.
  function driveRequire() {
    var found = null;
    window[CHUNKS].push([[Symbol("unas-pro-kit")], {}, function (require) { found = require; }]);
    if (typeof found !== "function" || !found.m) throw new Error("webpack did not hand over its require");
    return found;
  }

  // Returns the one module of Drive whose source passes the test: the numbers of the modules change
  // with each version of Drive, their content does not.
  function moduleWhere(require, label, test) {
    var ids = Object.keys(require.m).filter(function (id) {
      return test(Function.prototype.toString.call(require.m[id]));
    });
    if (ids.length !== 1) throw new Error("expected one module for " + label + ", found " + ids.length);
    return require(ids[0]);
  }

  // Reads one address of the API of the kit. Null means that this NAS does not serve it: the kit is not installed.
  function read(path) {
    return fetch(API + path, { credentials: "same-origin", headers: { Accept: "application/json" } }).then(function (answer) {
      if (answer.status === 404) return null;
      if (!answer.ok) throw new Error(path + " answers HTTP " + answer.status);
      return answer.json();
    });
  }

  // Returns the text of the iSCSI row: the number of hosts connected to the LUNs.
  function hostsText(luns) {
    var hosts = {};
    luns.forEach(function (lun) {
      lun.activeHostInitiators.forEach(function (iqn) { hosts[iqn] = true; });
    });
    var count = Object.keys(hosts).length;
    if (count === 0) return "No Host Connected";
    return count === 1 ? "1 Host Connected" : count + " Hosts Connected";
  }

  // Returns the text of the two rows, read from the API of the kit.
  function readValues() {
    return read("ext/s3/status").then(function (status) {
      if (status === null) return { s3: "Not Installed", iscsi: "Not Installed" };
      if (!S3_STATES[status.state]) throw new Error("unknown state of the S3 server: " + status.state);
      return read("luns").then(function (answer) {
        if (answer === null) throw new Error("the kit answers for S3 and not for the LUNs");
        return { s3: S3_STATES[status.state], iscsi: hostsText(answer.luns) };
      });
    }).catch(function (error) {
      report("rows not read", error);
      return { s3: "Unavailable", iscsi: "Unavailable" };
    });
  }

  // Tells whether an element is a chain of single children that ends on a text or on an element
  // without children: Drive draws a label as a few wrappers around one message.
  function isChain(element) {
    for (var depth = 0; depth < 6; depth++) {
      if (typeof element === "string") return true;
      if (!element || typeof element !== "object" || Array.isArray(element) || !element.props) return false;
      var child = element.props.children;
      if (child === undefined || child === null) return depth > 0;
      element = child;
    }
    return false;
  }

  // Wraps the functions of React and adds the rows of the kit to the card of Drive.
  function install() {
    var require = driveRequire();
    var React = moduleWhere(require, "React 18", function (source) {
      return /version="18\.\d+\.\d+"/.test(source) && source.indexOf("useState") !== -1 &&
        source.indexOf("createElement") !== -1 && source.indexOf("__reactContainer$") === -1;
    });
    var jsx = moduleWhere(require, "the jsx functions of React", function (source) {
      return /\.jsx=/.test(source) && /\.jsxs=/.test(source);
    });
    var create = React.createElement;

    // Returns a copy of a chain with this text at its end, in place of the message of Drive.
    function withText(element, text) {
      if (typeof element === "string") return text;
      var child = element.props.children;
      if (child === undefined || child === null) return text;
      return React.cloneElement(element, undefined, withText(child, text));
    }

    // Tells whether an element is a row of the card "File Services".
    function isRow(element) {
      return Boolean(element && element.type && element.type.displayName === ROW);
    }

    // Returns the last row of Drive made of a label and a value, to copy for the rows of the kit.
    function templateOf(rows) {
      for (var index = rows.length - 1; index >= 0; index--) {
        var parts = rows[index].props && rows[index].props.children;
        if (Array.isArray(parts) && parts.length === 2 && isChain(parts[0]) && isChain(parts[1])) {
          return { row: rows[index], label: parts[0], value: parts[1] };
        }
      }
      return null;
    }

    // Keeps a failure of the rows of the kit inside them: the card stays as Drive drew it.
    function Boundary(props) {
      React.Component.call(this, props);
      this.state = { failed: false };
    }
    Boundary.prototype = Object.create(React.Component.prototype);
    Boundary.prototype.constructor = Boundary;
    Boundary.getDerivedStateFromError = function () { return { failed: true }; };
    Boundary.prototype.componentDidCatch = function (error) { report("rows not drawn", error); };
    Boundary.prototype.render = function () { return this.state.failed ? null : this.props.children; };

    // Draws the two rows of the kit as copies of a row of Drive, once their text is read.
    function KitRows(props) {
      var loaded = React.useState(null);
      var values = loaded[0];
      var setValues = loaded[1];
      React.useEffect(function () {
        var shown = true;
        readValues().then(function (read) { if (shown) setValues(read); });
        return function () { shown = false; };
      }, []);
      if (!values) return null;
      var template = props.template;
      var row = function (key, label, value) {
        return React.cloneElement(template.row, { key: key, "data-unas-kit": key },
          withText(template.label, label), withText(template.value, value));
      };
      return create(React.Fragment, null, row("s3", "S3", values.s3), row("iscsi", "iSCSI", values.iscsi));
    }

    // Returns these children with the rows of the kit after the last row of Drive, or null when
    // they hold no row to copy.
    function withKitRows(children) {
      var rows = children.filter(isRow);
      var template = templateOf(rows);
      if (!template) return null;
      var next = children.slice();
      next.splice(children.lastIndexOf(rows[rows.length - 1]) + 1, 0,
        create(Boundary, { key: "unas-kit" }, create(KitRows, { template: template })));
      return next;
    }

    // Returns one child or several as a list.
    function listOf(children) {
      return Array.isArray(children) ? children : [children];
    }

    // Returns the children of a card with the rows of the kit added, or null when the card is not
    // "File Services". Drive puts the rows in the card itself or in a fragment of the card.
    function extend(children) {
      var list = listOf(children);
      var direct = withKitRows(list);
      if (direct) return direct;
      for (var index = 0; index < list.length; index++) {
        var child = list[index];
        if (!child || child.type !== React.Fragment || !child.props) continue;
        var inner = withKitRows(listOf(child.props.children));
        if (!inner) continue;
        var next = list.slice();
        next[index] = React.cloneElement.apply(null, [child, undefined].concat(inner));
        return next;
      }
      return null;
    }

    // Returns one function of React, wrapped: a card of the dashboard gets the rows of the kit, and
    // everything else goes to React as Drive wrote it. createElement takes the children as
    // arguments, the jsx functions take them in the properties. After a failure the wrapper only
    // passes the calls on.
    function wrap(original, childrenAreArguments) {
      return function (type, props) {
        if (!state.off && type && type.displayName === CARD) {
          try {
            state.cards++;
            var given = childrenAreArguments ? Array.prototype.slice.call(arguments, 2) : [];
            var next = extend(given.length ? given : props && props.children);
            if (next) {
              state.hits++;
              if (childrenAreArguments) return original.apply(this, [type, props].concat(next));
              return original.call(this, type, Object.assign({}, props, { children: next }), arguments[2]);
            }
          } catch (error) {
            state.off = true;
            report("override switched off", error);
          }
        }
        return original.apply(this, arguments);
      };
    }

    React.createElement = wrap(React.createElement, true);
    jsx.jsx = wrap(jsx.jsx, false);
    jsx.jsxs = wrap(jsx.jsxs, false);
    state.installed = true;
  }

  // Installs the override and keeps the cause of a failure: Drive then starts as Ubiquiti wrote it.
  function start() {
    state.waiting = false;
    try {
      install();
    } catch (error) {
      report("override not installed", error);
    }
  }

  // Runs the installation once the code of Drive has run, and before Drive draws its first page.
  // A browser that loads the script alone runs that code at once. The UniFi OS portal runs it after
  // the script, when the script is loaded: webpack then creates its list, which this watches for.
  function whenDriveRuns(run) {
    if (window[CHUNKS]) {
      run();
      return;
    }
    var chunks;
    Object.defineProperty(window, CHUNKS, {
      configurable: true,
      enumerable: true,
      get: function () { return chunks; },
      set: function (list) {
        var created = chunks === undefined;
        chunks = list;
        // webpack creates its list, then makes it hand over its require, in one run of code: the
        // installation waits for the end of that run. Drive draws later, on a task of its own.
        if (created) queueMicrotask(run);
      },
    });
    state.waiting = true;
  }

  try {
    whenDriveRuns(start);
  } catch (error) {
    report("override not installed", error);
  }
})();
