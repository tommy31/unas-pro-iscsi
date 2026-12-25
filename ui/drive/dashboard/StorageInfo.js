// Screen of Drive: the dashboard (/drive/dashboard), card of the storage pool, on the left.
// Source file of Drive: StorageInfo (classes "StorageInfo__Property", "…PropertyLabel", "…PropertyValue").
// Place: the fragment that holds the rows "StorageInfo__Property" (Status, RAID, Usage, …), which
// Drive draws above the row "Throughput" of the same card.
// Adds: one row after the row "Usage", "iSCSI Hosts": the hosts connected, of those the host groups
// allow. The row is a copy of the row "Usage" with other texts.
// Reads: the metrics of drive/dashboard/IscsiMetrics.js.
// Drive creates a great many fragments: each one is looked at here, so "seen" counts them all.
kit.override("drive/dashboard/StorageInfo", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var data = drive.use("drive/dashboard/IscsiMetrics");
  // The name Drive gives the row, and the message it gives the label of the row "Usage".
  var ROW = "StorageInfo__Property";
  var USAGE = "dashboard.pool.label.usage";

  // Tells whether an element is a row of the card.
  function isRow(element) {
    return Boolean(element && element.type && element.type.displayName === ROW);
  }

  // Tells whether what an element holds shows this message of Drive.
  function shows(node, message, depth) {
    if (!node || typeof node !== "object" || depth > 6) return false;
    if (Array.isArray(node)) return node.some(function (child) { return shows(child, message, depth + 1); });
    if (!node.props) return false;
    return node.props.id === message || shows(node.props.children, message, depth + 1);
  }

  // Tells whether a value is one element of React.
  function isElement(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value) && Boolean(value.props);
  }

  // Returns the parts of a row to copy, or null when the row is not made of a label and a value
  // that each hold one text.
  function templateOf(row) {
    var parts = row.props.children;
    if (!Array.isArray(parts) || parts.length !== 2 || !isElement(parts[0]) || !isElement(parts[1])) return null;
    if (!isElement(parts[0].props.children) || !isElement(parts[1].props.children)) return null;
    return { row: row, label: parts[0], labelText: parts[0].props.children, value: parts[1], valueText: parts[1].props.children };
  }

  // Writes the hosts connected, of those expected.
  function hostsText(hosts) {
    return hosts.connected + " / " + hosts.expected + " Connected";
  }

  // Draws the row of the kit as a copy of a row of Drive, once the metrics are read. A NAS without
  // the kit gets no row.
  function HostsRow(props) {
    var metrics = data.useMetrics();
    if (!metrics || (!metrics.value && !metrics.failed)) return null;
    var template = props.template;
    var text = metrics.value ? hostsText(metrics.value.hosts) : "Unavailable";
    return React.cloneElement(template.row, { "data-unas-kit": drive.id },
      React.cloneElement(template.label, undefined, React.cloneElement(template.labelText, undefined, "iSCSI Hosts")),
      React.cloneElement(template.value, undefined, React.cloneElement(template.valueText, { color: "tertiary", onClick: undefined, $clickable: false }, text)));
  }

  return {
    applies: function (type) { return type === React.Fragment; },
    change: function (props, children) {
      if (!children) return null;
      // createElement gets the rows as one list, the jsx functions get the list itself.
      var nested = children.length === 1 && Array.isArray(children[0]);
      var list = nested ? children[0] : drive.listOf(children);
      var rows = list.filter(isRow);
      if (rows.length === 0) return null;
      var usage = rows.filter(function (row) { return shows(row.props.children, USAGE, 0); })[0];
      var template = usage ? templateOf(usage) : null;
      if (!template) return null;
      var next = list.slice();
      next.splice(list.indexOf(usage) + 1, 0, drive.fence("row not drawn", create(HostsRow, { template: template }), "unas-kit-hosts"));
      return { children: nested ? [next] : next };
    },
  };
});
