// unas-pro-kit: appended by nginx to the main script of UniFi Drive. This line is expendable: it joins the last line of that script when that line has no end.
// Test of the React override. Drive describes its pages to React through createElement and the jsx
// functions of React: this script wraps them and changes what Drive describes, so that Drive itself
// draws the additions with its own components. Two parts, each one left out alone when it fails:
// - rows: two rows, S3 and iSCSI, in the card "File Services" of the dashboard;
// - s3: an entry "S3" in the menu on the left, and the page it opens at the address /s3 of Drive.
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
  // The states the API of the kit gives the S3 server, as the rows and the page tell them.
  var S3_STATES = { running: "running", stopped: "stopped", not_installed: "absent", not_configured: "absent", error: "unavailable" };
  var S3_ROW = { running: "Running", stopped: "Stopped", absent: "Not Installed", unavailable: "Unavailable" };
  var S3_PAGE = {
    running: "The S3 server is running.",
    stopped: "The S3 server is stopped.",
    absent: "The S3 server is not installed on this NAS.",
    unavailable: "The state of the S3 server is not available.",
  };
  // The S3 entry of the menu: its address in the router of Drive, and the entries of Drive it follows,
  // the first one the menu holds.
  var S3_ENTRY = "UnasKitS3";
  var S3_ADDRESS = "/s3";
  var S3_AFTER = ["Iscsi", "Home"];
  var BUCKET_RIM = "M4.5 6.5C4.5 5.1 7.9 4 12 4s7.5 1.1 7.5 2.5S16.1 9 12 9 4.5 7.9 4.5 6.5Z";
  var BUCKET_SIDES = "M4.5 6.5 6.4 17.6C6.7 19 9.1 20 12 20s5.3-1 5.6-2.4L19.5 6.5";
  var BUCKET_BODY = "M4.5 6.5C4.5 7.9 7.9 9 12 9s7.5-1.1 7.5-2.5L17.6 17.6C17.3 19 14.9 20 12 20s-5.3-1-5.6-2.4Z";
  // Read from the console of the browser to check the override: window.unasProKit.
  var state = {
    installed: false,
    waiting: false,
    error: "",
    rows: { on: false, cards: 0, hits: 0, error: "" },
    s3: { on: false, menus: 0, error: "" },
  };
  window.unasProKit = state;

  // Keeps the cause of a failure where the console and the state show it: on the part that failed,
  // or on the state itself when nothing is installed.
  function report(part, what, error) {
    part.error = what + ": " + String(error && error.message ? error.message : error);
    console.error("unas-pro-kit: " + part.error);
  }

  // Returns the source of a function, which stays the same from one version of Drive to the next
  // when the numbers and the short names webpack gives do not.
  function sourceOf(code) {
    return Function.prototype.toString.call(code);
  }

  // Returns the internal "require" of Drive, which webpack hands to the code of each chunk it registers.
  function driveRequire() {
    var found = null;
    window[CHUNKS].push([[Symbol("unas-pro-kit")], {}, function (require) { found = require; }]);
    if (typeof found !== "function" || !found.m) throw new Error("webpack did not hand over its require");
    return found;
  }

  // Returns the one module of Drive whose source passes the test.
  function moduleWhere(require, label, test) {
    var ids = Object.keys(require.m).filter(function (id) { return test(sourceOf(require.m[id])); });
    if (ids.length !== 1) throw new Error("expected one module for " + label + ", found " + ids.length);
    return require(ids[0]);
  }

  // Returns the one thing that passes the test among what the modules whose source passes theirs give out.
  function exportWhere(require, label, moduleTest, exportTest) {
    var found = [];
    Object.keys(require.m).forEach(function (id) {
      if (!moduleTest(sourceOf(require.m[id]))) return;
      var exports = require(id);
      Object.keys(exports).forEach(function (name) {
        if (exportTest(exports[name]) && found.indexOf(exports[name]) === -1) found.push(exports[name]);
      });
    });
    if (found.length !== 1) throw new Error("expected one export for " + label + ", found " + found.length);
    return found[0];
  }

  // Reads one address of the API of the kit. Null means that this NAS does not serve it: the kit is not installed.
  function read(path) {
    return fetch(API + path, { credentials: "same-origin", headers: { Accept: "application/json" } }).then(function (answer) {
      if (answer.status === 404) return null;
      if (!answer.ok) throw new Error(path + " answers HTTP " + answer.status);
      return answer.json();
    });
  }

  // Returns the state of the S3 server, and whether this NAS has the kit at all.
  function readS3() {
    return read("ext/s3/status").then(function (status) {
      if (status === null) return { kit: false, s3: "absent" };
      if (!S3_STATES[status.state]) throw new Error("unknown state of the S3 server: " + status.state);
      return { kit: true, s3: S3_STATES[status.state] };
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

  // Returns the text of the two rows of the dashboard.
  function readRows() {
    return readS3().then(function (found) {
      if (!found.kit) return { s3: S3_ROW.absent, iscsi: "Not Installed" };
      return read("luns").then(function (answer) {
        if (answer === null) throw new Error("the kit answers for S3 and not for the LUNs");
        return { s3: S3_ROW[found.s3], iscsi: hostsText(answer.luns) };
      });
    }).catch(function (error) {
      report(state.rows, "rows not read", error);
      return { s3: S3_ROW.unavailable, iscsi: "Unavailable" };
    });
  }

  // Returns the text of the S3 page.
  function readPage() {
    return readS3().then(function (found) {
      return S3_PAGE[found.s3];
    }).catch(function (error) {
      report(state.s3, "page not read", error);
      return S3_PAGE.unavailable;
    });
  }

  // Returns one child or several as a list.
  function listOf(children) {
    return Array.isArray(children) ? children : [children];
  }

  // Returns what the parts share: a way to read once what a component shows, and a fence around
  // what the kit draws.
  function shared(React) {
    // Returns what this reads once the component is shown, and null before.
    function useRead(readOnce) {
      var loaded = React.useState(null);
      var set = loaded[1];
      React.useEffect(function () {
        var shown = true;
        readOnce().then(function (value) { if (shown) set(value); });
        return function () { shown = false; };
      }, []);
      return loaded[0];
    }

    // Keeps a failure of what the kit draws inside it: around it, the page stays as Drive drew it.
    function Fence(props) {
      React.Component.call(this, props);
      this.state = { failed: false };
    }
    Fence.prototype = Object.create(React.Component.prototype);
    Fence.prototype.constructor = Fence;
    Fence.getDerivedStateFromError = function () { return { failed: true }; };
    Fence.prototype.componentDidCatch = function (error) { report(this.props.part, this.props.what, error); };
    Fence.prototype.render = function () { return this.state.failed ? null : this.props.children; };

    return { useRead: useRead, Fence: Fence };
  }

  // Returns the override of the dashboard: the card "File Services" gets the rows of the kit.
  function rowsOverride(React, create, kit) {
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

    // Draws the two rows of the kit as copies of a row of Drive, once their text is read.
    function KitRows(props) {
      var values = kit.useRead(readRows);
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
        create(kit.Fence, { key: "unas-kit", part: state.rows, what: "rows not drawn" }, create(KitRows, { template: template })));
      return next;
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

    return {
      part: state.rows,
      applies: function (type) { return type.displayName === CARD; },
      change: function (props, children) {
        state.rows.cards++;
        var next = extend(children);
        if (!next) return null;
        state.rows.hits++;
        return { children: next };
      },
    };
  }

  // Returns the two overrides of the S3 part. Drive gives its menu a list of entries, and its layout
  // the menu and the page: the list gets one entry more, and the page gives way to the S3 page at
  // the address of that entry.
  function s3Overrides(React, create, kit, require) {
    var useLocation = exportWhere(require, "the location of the router of Drive", function (source) {
      return source.indexOf("v7_relativeSplatPath") !== -1 && /useContext\([\w$]+\)\.location\}/.test(source);
    }, function (value) {
      return typeof value === "function" && /useContext\([\w$]+\)\.location\}$/.test(sourceOf(value));
    });
    var EmptyPage = exportWhere(require, "the empty page of Drive", function (source) {
      return source.indexOf('"data-uic-component":"EmptyResult.Root"') !== -1;
    }, function (value) {
      return Boolean(value && value.displayName === "EmptyResult_Default");
    });
    // The lists of Drive already extended: Drive keeps a list while its entries do not change, and so does this.
    var extended = new WeakMap();
    // The icon of the S3 entry for each icon of Drive it takes its look from.
    var icons = new WeakMap();

    // Draws the bucket as Drive draws its icons: an outline, the shape that the two-tone variant
    // tints, and the shape of the filled variant. Drive gives each shape its class, or none to leave it out.
    function Bucket(props) {
      var line = { fill: "none", stroke: "currentColor", strokeWidth: 1, strokeLinecap: "round", strokeLinejoin: "round" };
      return create("svg", Object.assign({ "data-icon": "UnasKitBucketIcon", viewBox: "0 0 24 24", fill: "none", xmlns: "http://www.w3.org/2000/svg", width: "1em", height: "1em" }, props),
        props.baseclassname !== undefined && create("path", Object.assign({ d: BUCKET_RIM + BUCKET_SIDES, className: props.baseclassname }, line)),
        props.twotonedclassname !== undefined && create("path", { d: BUCKET_BODY, fill: "currentColor", className: props.twotonedclassname }),
        props.fillclassname !== undefined && create("path", { d: BUCKET_RIM + BUCKET_BODY, fill: "currentColor", className: props.fillclassname }));
    }

    // Returns the icon of the S3 entry, which takes its look from this icon of Drive. An icon of
    // Drive computes the classes and the size of its drawing, then hands them to it: run as a part
    // of the S3 icon, it hands them to the bucket. Drive holds two functions that make such icons,
    // with the same source and different styles, so the one behind the menu cannot be looked up.
    function iconLike(driveIcon) {
      if (typeof driveIcon !== "function") throw new Error("the icon of the entry before the S3 entry is not a component the S3 icon can take its look from");
      if (!icons.has(driveIcon)) {
        var Drawn = function (props) {
          var drawing = driveIcon(props);
          if (!React.isValidElement(drawing)) throw new Error("an icon of Drive did not return its drawing");
          return create(Bucket, drawing.props);
        };
        icons.set(driveIcon, function (props) {
          return create(kit.Fence, { part: state.s3, what: "icon not drawn" }, create(Drawn, props));
        });
      }
      return icons.get(driveIcon);
    }

    // Tells whether this is an entry of the menu, as Drive describes one.
    function isEntry(item) {
      return Boolean(item && typeof item.id === "string" && typeof item.to === "string" &&
        Array.isArray(item.match) && item.icon && item.icon.type && item.label !== undefined);
    }

    // Returns where the S3 entry goes: after the first of the entries of Drive it follows that the
    // menu holds. Minus one for a menu that holds none: the menu Drive shows when it could not sign in.
    function placeOf(items) {
      var ids = items.map(function (item) { return item.id; });
      for (var index = 0; index < S3_AFTER.length; index++) {
        if (ids.indexOf(S3_AFTER[index]) !== -1) return ids.indexOf(S3_AFTER[index]) + 1;
      }
      return -1;
    }

    // Tells whether these properties are those of the menu that gets the S3 entry: a list of entries
    // with a place for it.
    function isMenu(props) {
      return Array.isArray(props.items) && props.items.every(isEntry) && placeOf(props.items) !== -1;
    }

    // Tells whether this is the menu with the S3 entry in it.
    function hasS3(menu) {
      return Boolean(menu && menu.props && Array.isArray(menu.props.items) &&
        menu.props.items.some(function (item) { return item && item.id === S3_ENTRY; }));
    }

    // Returns the entries of the menu with the S3 entry among them.
    function withS3(items) {
      if (!extended.has(items)) {
        var next = items.slice();
        var place = placeOf(items);
        var before = items[place - 1].icon;
        next.splice(place, 0, { id: S3_ENTRY, to: S3_ADDRESS, match: [S3_ADDRESS], icon: create(iconLike(before.type), before.props), label: "S3" });
        extended.set(items, next);
        state.s3.menus++;
      }
      return extended.get(items);
    }

    // Draws the S3 page with the component Drive draws its empty pages with.
    function S3Page() {
      var text = kit.useRead(readPage);
      return create("div", { "data-unas-kit": "s3-page", style: { display: "flex", height: "100%", alignItems: "center", justifyContent: "center" } },
        create(EmptyPage, { title: "S3", description: text || "" }));
    }

    // Shows the S3 page at its address, and the page of Drive everywhere else. Drive knows no page
    // at that address: its own answer, which is then not drawn, is to leave for another page.
    function Pages(props) {
      var path = useLocation().pathname;
      if (path !== S3_ADDRESS && path.indexOf(S3_ADDRESS + "/") !== 0) return props.children;
      return create(kit.Fence, { part: state.s3, what: "page not drawn" }, create(S3Page));
    }

    return [{
      part: state.s3,
      applies: function (type, props) { return Boolean(props) && isMenu(props); },
      change: function (props) { return { props: Object.assign({}, props, { items: withS3(props.items) }) }; },
    }, {
      part: state.s3,
      applies: function (type, props) { return Boolean(props) && hasS3(props.sideNav); },
      change: function (props, children) { return { children: [create.apply(null, [Pages, null].concat(listOf(children)))] }; },
    }];
  }

  // Returns one function of React, wrapped: the first override that applies to an element changes
  // its properties or its children, and everything else goes to React as Drive wrote it.
  // createElement takes the children as arguments, the jsx functions take them in the properties.
  // An override that fails switches its part off: the wrapper then passes the calls on.
  function wrap(original, childrenAreArguments, overrides) {
    return function (type, props) {
      if (!type || typeof type === "string") return original.apply(this, arguments);
      for (var index = 0; index < overrides.length; index++) {
        var override = overrides[index];
        if (!override.part.on) continue;
        try {
          if (!override.applies(type, props)) continue;
          var given = childrenAreArguments ? Array.prototype.slice.call(arguments, 2) : [];
          var change = override.change(props, given.length ? given : props && props.children);
          if (!change) break;
          var changed = change.props || props;
          if (childrenAreArguments) return original.apply(this, [type, changed].concat(change.children || given));
          if (change.children) changed = Object.assign({}, changed, { children: change.children });
          return original.call(this, type, changed, arguments[2]);
        } catch (error) {
          override.part.on = false;
          report(override.part, "override switched off", error);
        }
      }
      return original.apply(this, arguments);
    };
  }

  // Prepares one part of the override and switches it on. A part that cannot be prepared is left
  // out, and the others stay.
  function setUp(part, prepare) {
    try {
      var overrides = prepare();
      part.on = true;
      return overrides;
    } catch (error) {
      report(part, "not set up", error);
      return [];
    }
  }

  // Wraps the functions of React with the overrides of the parts that could be prepared.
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
    var kit = shared(React);
    var overrides = setUp(state.rows, function () { return [rowsOverride(React, create, kit)]; })
      .concat(setUp(state.s3, function () { return s3Overrides(React, create, kit, require); }));
    React.createElement = wrap(React.createElement, true, overrides);
    jsx.jsx = wrap(jsx.jsx, false, overrides);
    jsx.jsxs = wrap(jsx.jsxs, false, overrides);
    state.installed = true;
  }

  // Installs the override and keeps the cause of a failure: Drive then starts as Ubiquiti wrote it.
  function start() {
    state.waiting = false;
    try {
      install();
    } catch (error) {
      report(state, "override not installed", error);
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
    report(state, "override not installed", error);
  }
})();
