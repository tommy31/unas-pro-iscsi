// Screen of Drive: the dashboard (/drive/dashboard), card "File Services".
// Source file of Drive: FileServices (classes "FileServices__Property", "…PropertyLabel", "…PropertyValue").
// Place: the card, a "styles__DashboardCard", when its children hold rows "FileServices__Property".
// Adds: two rows after the last row of Drive, "S3" (state of the S3 server) and "iSCSI" (hosts
// connected to the LUNs). Each row is a copy of a row of Drive with another text.
// Reads: the state of the S3 server and the LUNs, from the API of the kit.
kit.override("drive/dashboard/FileServices", function (drive) {
  var React = drive.React;
  var create = drive.create;
  // The names Drive gives its styled components: they come from its source files and stay in production.
  var CARD = "styles__DashboardCard";
  var ROW = "FileServices__Property";
  var S3_TEXTS = { running: "Running", stopped: "Stopped", absent: "Not Installed", unavailable: "Unavailable" };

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

  // Returns the text of the two rows.
  function readRows() {
    return drive.api.s3().then(function (found) {
      if (!found.kit) return { s3: S3_TEXTS.absent, iscsi: "Not Installed" };
      return drive.api.read("luns").then(function (answer) {
        if (answer === null) throw new Error("the kit answers for S3 and not for the LUNs");
        return { s3: S3_TEXTS[found.s3], iscsi: hostsText(answer.luns) };
      });
    }).catch(function (error) {
      drive.report("rows not read", error);
      return { s3: S3_TEXTS.unavailable, iscsi: "Unavailable" };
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
    var values = drive.useRead(readRows);
    if (!values) return null;
    var template = props.template;
    var row = function (key, label, value) {
      return React.cloneElement(template.row, { key: key, "data-unas-kit": drive.id },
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
      drive.fence("rows not drawn", create(KitRows, { template: template }), "unas-kit"));
    return next;
  }

  // Returns the children of a card with the rows of the kit added, or null when the card is not
  // "File Services". Drive puts the rows in the card itself or in a fragment of the card.
  function extend(children) {
    var list = drive.listOf(children);
    var direct = withKitRows(list);
    if (direct) return direct;
    for (var index = 0; index < list.length; index++) {
      var child = list[index];
      if (!child || child.type !== React.Fragment || !child.props) continue;
      var inner = withKitRows(drive.listOf(child.props.children));
      if (!inner) continue;
      var next = list.slice();
      next[index] = React.cloneElement.apply(null, [child, undefined].concat(inner));
      return next;
    }
    return null;
  }

  return {
    applies: function (type) { return type.displayName === CARD; },
    change: function (props, children) {
      var next = extend(children);
      return next ? { children: next } : null;
    },
  };
});
