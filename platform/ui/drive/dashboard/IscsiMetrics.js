// Screen of Drive: the dashboard (/drive/dashboard). Not a source file of Drive: what the kit adds to
// the dashboard about iSCSI all reads here.
// Reads: ext/metrics?range=1h|1d|1w of the API of the kit, which gives { hosts: { connected, expected },
// throughput: { range, intervalSeconds, points: [{ at, readBytesPerSecond, writeBytesPerSecond }] },
// space: { lunBytes, lunUsedBytes, snapshotBytes, volumeBytes, freeBytes, luns: [...] } }.
// The range only chooses the throughput: one read serves all that is drawn. It is read again from
// time to time while something is drawn, at once when the range changes, and no more when the NAS
// does not serve it.
// Used by: drive/dashboard/StorageInfo.js, drive/dashboard/MainGraph.js, drive/dashboard/AllDrivesAndSnapshots.js.
kit.define("drive/dashboard/IscsiMetrics", function (drive) {
  var React = drive.React;
  // The units of a size, each 1024 times the one before, as Drive writes a throughput.
  var UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];
  // The ranges of the throughput, and the time between two reads of each. The NAS reads the
  // throughput every 5 seconds, and one point of a day or of a week moves little in that time.
  var EVERY = { "1h": 5000, "1d": 30000, "1w": 60000 };
  // The range shown: the last day at first, as the card "Disk Throughput" of Drive.
  var range = "1d";
  var last = null;
  var listeners = [];
  var timer = null;

  // Stops reading.
  function stop() {
    clearInterval(timer);
    timer = null;
  }

  // Gives what was read to all that is drawn.
  function publish(next) {
    last = next;
    listeners.slice().forEach(function (listener) { listener(next); });
  }

  // Reads the metrics once. A NAS that does not serve them is not asked again. An answer that
  // comes after the range changed is left: the read of the new range gives what is drawn.
  function read() {
    var asked = range;
    drive.api.read("ext/metrics?range=" + asked).then(function (value) {
      if (asked !== range) return;
      if (value === null) stop();
      publish({ value: value, failed: "" });
    }, function (error) {
      if (asked !== range) return;
      drive.report("metrics not read", error);
      publish({ value: null, failed: error.message });
    });
  }

  // Reads the metrics now, then again at the pace of the range shown.
  function start() {
    read();
    timer = setInterval(read, EVERY[range]);
  }

  // Returns the range shown: "1h", "1d" or "1w".
  function shown() {
    return range;
  }

  // Shows another range: what is drawn learns it at once, and the metrics are read again.
  function choose(next) {
    if (next === range) return;
    if (!EVERY[next]) throw new Error("unknown range of the throughput: " + next);
    range = next;
    stop();
    // What is drawn was told something before a range can be chosen.
    publish({ value: last.value, failed: last.failed });
    start();
  }

  // Returns the last metrics read, as { value, failed }, and null before the first answer. The value
  // is null on a NAS that does not serve the metrics.
  function useMetrics() {
    var held = React.useState(last);
    var set = held[1];
    React.useEffect(function () {
      listeners.push(set);
      if (listeners.length === 1) {
        start();
      } else {
        set(last);
      }
      return function () {
        listeners.splice(listeners.indexOf(set), 1);
        if (listeners.length === 0) stop();
      };
    }, []);
    return held[0];
  }

  // Writes a size, with two decimals at most.
  function bytes(count) {
    var rank = 0;
    var value = count;
    while (value >= 1024 && rank < UNITS.length - 1) {
      value /= 1024;
      rank += 1;
    }
    return Number(value.toFixed(2)) + " " + UNITS[rank];
  }

  // Writes a throughput.
  function rate(bytesPerSecond) {
    return bytes(bytesPerSecond) + "/s";
  }

  return { useMetrics: useMetrics, shown: shown, choose: choose, rate: rate, bytes: bytes };
});
