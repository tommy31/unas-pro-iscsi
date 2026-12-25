// Screen of Drive: the dashboard (/drive/dashboard). Not a source file of Drive: what the kit adds to
// the dashboard about iSCSI all reads here.
// Reads: ext/metrics of the API of the kit, which gives { hosts: { connected, expected },
// throughput: { intervalSeconds, points: [{ at, readBytesPerSecond, writeBytesPerSecond }] },
// space: { lunBytes, lunUsedBytes, snapshotBytes, volumeBytes, freeBytes, luns: [...] } }.
// It is read once for all that is drawn, again every 5 seconds while something is drawn, and no
// more when the NAS does not serve it.
// Used by: drive/dashboard/StorageInfo.js, drive/dashboard/MainGraph.js, drive/dashboard/AllDrivesAndSnapshots.js.
kit.define("drive/dashboard/IscsiMetrics", function (drive) {
  var React = drive.React;
  // The units of a size, each 1024 times the one before, as Drive writes a throughput.
  var UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];
  // The time between two reads: the NAS adds one point of throughput in that time.
  var EVERY = 5000;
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

  // Reads the metrics once. A NAS that does not serve them is not asked again.
  function read() {
    drive.api.read("ext/metrics").then(function (value) {
      if (value === null) stop();
      publish({ value: value, failed: "" });
    }, function (error) {
      drive.report("metrics not read", error);
      publish({ value: null, failed: error.message });
    });
  }

  // Returns the last metrics read, as { value, failed }, and null before the first answer. The value
  // is null on a NAS that does not serve the metrics.
  function useMetrics() {
    var held = React.useState(last);
    var set = held[1];
    React.useEffect(function () {
      listeners.push(set);
      if (listeners.length === 1) {
        read();
        timer = setInterval(read, EVERY);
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

  return { useMetrics: useMetrics, rate: rate, bytes: bytes };
});
