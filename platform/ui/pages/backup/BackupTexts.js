// Piece of the backup page: its address, and how it writes a size, a date, a schedule, the destination and the state of a task.
// Address of the page: /drive/lun-backups, and the addresses under it (the screen of a task).
// Used by: every file of pages/backup/ that writes one of these.
kit.define("pages/backup/BackupTexts", function () {
  var HOME = "/lun-backups";
  var LUN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
  var UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];
  var WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  // The states of a task, as the page names them and as the status ball of Drive shows them.
  var STATES = {
    running: { name: "Running", ball: "warning" }, successful: { name: "Successful", ball: "success" },
    failed: { name: "Failed", ball: "danger" }, cancelled: { name: "Cancelled", ball: "neutral" }, never: { name: "Never Run", ball: "neutral" },
  };

  // Returns a number on two digits.
  function two(number) {
    return (number < 10 ? "0" : "") + number;
  }

  // Writes a size in bytes with the largest unit that keeps it above one.
  function size(bytes) {
    var unit = 0;
    while (bytes >= 1024 && unit < UNITS.length - 1) {
      bytes /= 1024;
      unit++;
    }
    return (unit === 0 ? String(bytes) : bytes.toFixed(1)) + " " + UNITS[unit];
  }

  // Writes the moment of a date the API gives, or nothing when it gives none.
  function moment(date) {
    return date ? new Date(date).toLocaleString() : "";
  }

  // Writes the schedule of a task in a few words.
  function schedule(task) {
    if (!task.enabled) return "Off";
    if (task.frequency === "hourly") return "Every hour at minute " + two(task.minute);
    var at = " at " + two(task.hour) + ":" + two(task.minute);
    return (task.frequency === "daily" ? "Every day" : "Every " + WEEKDAYS[task.weekday]) + at;
  }

  // Writes where the copies of a task go: its shared drive, then its folder when it has one.
  function place(task) {
    return task.share + (task.folder ? "/" + task.folder : "");
  }

  // Says what is wrong with the name of a LUN, or nothing.
  function lunNameProblem(name) {
    return LUN_NAME.test(name) ? "" : "Letters, digits, \".\", \"_\" or \"-\", starting with a letter or a digit, up to 63 characters.";
  }

  // Returns the state of a task: "running" while it copies, else how its last run ended, else "never".
  function stateOf(task) {
    if (task.running) return "running";
    return task.last && STATES[task.last.state] ? task.last.state : "never";
  }

  // Writes the state of a task, with how far its copy is or when its last run ended.
  function status(task) {
    var state = stateOf(task);
    if (state === "running") return STATES.running.name + " (" + size(task.running.copiedBytes) + " of " + size(task.running.totalBytes) + ")";
    return STATES[state].name + (task.last ? " (" + moment(task.last.at) + ")" : "");
  }

  return { HOME: HOME, WEEKDAYS: WEEKDAYS, STATES: STATES, two: two, size: size, moment: moment, schedule: schedule, place: place, lunNameProblem: lunNameProblem, stateOf: stateOf, status: status };
});
