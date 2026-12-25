// Screen of Drive: the dashboard (/drive/dashboard), card "Disk Throughput".
// Source file of Drive: MainGraph (a card, its title, and the chart of what the disks read and write).
// Gives: the card "iSCSI Throughput", which drive/dashboard/Dashboard.js puts after "Disk Throughput":
// what the hosts read and write through iSCSI over the last hour, day or week, in the colours of
// Drive, with the choice "1H 1D 1W" of that card at the same place.
// Drawn with: the card of the dashboard, the choice of a range and the chart of Drive, which draws
// the grid and the labels; the two lines are drawn here. Drive loads its chart with the dashboard: it is found when the card
// is first drawn.
// Reads: the metrics of drive/dashboard/IscsiMetrics.js.
kit.define("drive/dashboard/MainGraph", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var data = drive.use("drive/dashboard/IscsiMetrics");
  var ui = drive.use("drive/dashboard/styles");
  var HEIGHT = 180;
  var MINUTE = 60000;
  var HOUR = 60 * MINUTE;
  var DAY = 24 * HOUR;
  // The ranges of the API of the kit: the label Drive gives each, the time the chart shows, the
  // time between two labels and what a label tells, as on the card "Disk Throughput" of Drive.
  var CLOCK = { hour: "numeric", minute: "2-digit" };
  var VIEWS = {
    "1h": { label: "1H", span: HOUR, step: 20 * MINUTE, write: CLOCK },
    "1d": { label: "1D", span: DAY, step: 4 * HOUR, write: CLOCK },
    "1w": { label: "1W", span: 7 * DAY, step: DAY, write: { weekday: "short" } },
  };
  var TABS = Object.keys(VIEWS).map(function (id) { return { id: id, label: VIEWS[id].label }; });
  // The parts of the scale of the throughput, and its least top.
  var PARTS = 4;
  var LEAST = 1024;
  var Chart = null;

  // Returns the chart of Drive: the one source file that names the lines of a grid.
  function chart() {
    if (!Chart) Chart = drive.exportBeside("the chart of Drive", '"x-grid-lines"');
    return Chart;
  }

  // Returns the points as the chart places them: { x, read, write }, x in milliseconds.
  function placed(points) {
    return points.map(function (point) {
      return { x: Date.parse(point.at), read: point.readBytesPerSecond, write: point.writeBytesPerSecond };
    });
  }

  // Returns the view of the range the NAS answered with.
  function viewOf(throughput) {
    var view = VIEWS[throughput.range];
    if (!view) throw new Error("unknown range of the throughput: " + throughput.range);
    return view;
  }

  // Returns the labels of the time, from the start of the range to the last point: a time of the
  // day or a day of the week, written as the browser writes them.
  function timeAxis(view, end) {
    var axis = [];
    for (var back = view.span; back >= 0; back -= view.step) {
      axis.push({ label: back ? new Date(end - back).toLocaleString(undefined, view.write) : "Now", value: end - back });
    }
    return axis;
  }

  // Returns the top of the scale: the first power of two at or over the most, which each part of
  // the scale then writes without a long fraction.
  function topOf(most) {
    var top = LEAST;
    while (top < most) top *= 2;
    return top;
  }

  // Returns the labels of the throughput, from the top of the scale down to nothing: the chart of
  // Drive draws the first one at the top.
  function rateAxis(points) {
    var top = topOf(points.reduce(function (most, point) { return Math.max(most, point.read, point.write); }, 0));
    var axis = [];
    for (var part = PARTS; part >= 0; part--) axis.push({ label: data.rate(top * part / PARTS), value: top * part / PARTS });
    return axis;
  }

  // Returns the path of one line of the chart, through the place the chart gives each point.
  function pathOf(points, part, getCoordinates) {
    return points.map(function (point, rank) {
      var at = getCoordinates(point.x, point[part]);
      return (rank ? "L" : "M") + at.x.toFixed(1) + " " + at.y.toFixed(1);
    }).join(" ");
  }

  // Returns the width of what "box" points at, which the chart of Drive must be told: nothing
  // before it is drawn, then its width each time it changes.
  function useWidth(box, shown) {
    var width = React.useState(0);
    var set = width[1];
    React.useEffect(function () {
      if (!box.current) return undefined;
      var observer = new ResizeObserver(function (entries) { set(Math.floor(entries[0].contentRect.width)); });
      observer.observe(box.current);
      return function () { observer.disconnect(); };
    }, [shown]);
    return width[0];
  }

  // Draws the card. A NAS without the kit gets no card.
  function Card() {
    var metrics = data.useMetrics();
    var box = React.useRef(null);
    var value = metrics && metrics.value;
    var width = useWidth(box, Boolean(value));
    if (!metrics || (!value && !metrics.failed)) return null;
    var title = create(ui.Title, null, create(ui.Text, { variant: "heading-medium" }, "iSCSI Throughput"));
    if (!value) {
      return create(ui.Card, { "data-unas-kit": drive.id }, create(ui.Header, null, title),
        create(ui.Text, { variant: "body-primary", color: "text-3" }, "The NAS does not give the iSCSI throughput: " + metrics.failed));
    }
    var view = viewOf(value.throughput);
    var points = placed(value.throughput.points);
    var last = points[points.length - 1];
    var lines = function (getCoordinates) {
      if (points.length < 2) return null;
      return create(React.Fragment, null,
        create(ui.Line, { $color: ui.READ, d: pathOf(points, "read", getCoordinates) }),
        create(ui.Line, { $color: ui.WRITE, d: pathOf(points, "write", getCoordinates) }));
    };
    return create(ui.Card, { "data-unas-kit": drive.id },
      create(ui.Header, null, title,
        create(ui.Aside, null,
          create(ui.Row, null,
            create(ui.ReadText, { size: "medium" }, "Read " + data.rate(last ? last.read : 0)),
            create(ui.WriteText, { size: "medium" }, "Write " + data.rate(last ? last.write : 0))),
          create(ui.Tabs, { tabs: TABS, selectedTabs: new Set([data.shown()]), onTabSelect: data.choose }))),
      create(ui.ChartBox, { ref: box },
        width > 0 ? create(chart(), { height: HEIGHT, width: width, xAxis: timeAxis(view, last ? last.x : Date.now()), yAxis: rateAxis(points) }, lines) : null));
  }

  return { Card: Card };
});
