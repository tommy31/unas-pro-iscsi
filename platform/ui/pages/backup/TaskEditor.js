// Piece of the backup page: what the side panel shows to create a backup task, or to edit one.
// Address: /drive/lun-backups, in the panel that slides in from the right.
// Screen of Drive it follows: the panel "Create LUN", /drive/iscsi/luns (source file of Drive: CreateLunPanel).
// Draws: a card with the name, the LUN and where its copies go (a shared drive and a folder in it); a card
// "Schedule" with how often, when on the clock of the NAS, and how many copies are kept; and, in the footer
// of the panel, "Cancel" and "Create" or "Save", which stays pale until every field is valid.
// Drawn with: the panel card, the text field, the radio, the buttons and the footer of the side panel of Drive.
// Writes: POST ext/backup-tasks, or PATCH ext/backup-tasks/<id>, through the API of the kit.
// Used by: pages/backup/BackupBrowser.js.
kit.define("pages/backup/TaskEditor", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var texts = drive.use("pages/backup/BackupTexts");
  var NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}$/;
  var LEVEL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
  var FREQUENCIES = [{ id: "off", label: "Off" }, { id: "hourly", label: "Every Hour" }, { id: "daily", label: "Every Day" }, { id: "weekly", label: "Every Week" }];
  // The fields of a card, one under the other, as "Create LUN" spaces its own.
  var FIELDS = { display: "flex", flexDirection: "column", gap: "16px" };
  var CHOICES = { display: "flex", flexDirection: "column", gap: "8px" };
  var STACK = { display: "flex", flexDirection: "column", gap: "16px" };
  var BUTTONS = { display: "flex", justifyContent: "flex-end", gap: "8px" };

  // Says what is wrong with a folder: 1 to 4 plain names joined by "/"; "" when it is fine.
  function folderProblem(folder) {
    var levels = folder.split("/");
    var fine = levels.length <= 4 && levels.every(function (level) { return LEVEL.test(level); });
    return fine ? "" : "1 to 4 names joined by /, each of letters, digits, \".\", \"_\" or \"-\", starting with a letter or a digit.";
  }

  // Draws a list to choose one option from, under its title: { title, name, value, options: [{ id, label }], onChange(id) }.
  function Choices(props) {
    return create("div", { style: CHOICES },
      create(parts.Text, { variant: "body-secondary" }, props.title),
      props.options.map(function (option) {
        return create(layout.Choice, {
          key: option.id, id: "unas-kit-backup-" + props.name + "-" + option.id, checked: option.id === props.value,
          onClick: function () { props.onChange(option.id); },
        }, create(parts.Text, { size: "medium", isTruncated: true }, option.label));
      }));
  }

  // Returns what the editor holds at first: the task to edit, or what a new task proposes.
  function startOf(props) {
    var task = props.task || { name: "", lunId: "", share: props.shares[0] || "", folder: "lun-backups", enabled: false, frequency: "daily", weekday: 0, hour: 2, minute: 0, keep: 7 };
    return {
      name: task.name, lunId: task.lunId, share: task.share, folder: task.folder, frequency: task.enabled ? task.frequency : "off",
      weekday: String(task.weekday), time: texts.two(task.hour) + ":" + texts.two(task.minute), minute: String(task.minute), keep: String(task.keep),
    };
  }

  // Returns the task as the API takes it, or null while a field is not valid. A schedule that is off
  // keeps the instant the task had, so that turning it on again proposes it.
  function taskOf(form, before) {
    var hourly = form.frequency === "hourly";
    var at = hourly ? /^()([0-5]?\d)$/.exec(form.minute) : /^([01]\d|2[0-3]):([0-5]\d)$/.exec(form.time);
    var keep = /^\d{1,3}$/.test(form.keep) ? Number(form.keep) : 0;
    if (!NAME.test(form.name) || !form.lunId || !form.share || folderProblem(form.folder) || keep < 1 || keep > 100) return null;
    var task = { name: form.name, lunId: form.lunId, share: form.share, folder: form.folder, keep: keep };
    if (form.frequency === "off") {
      return Object.assign(task, { enabled: false, frequency: before ? before.frequency : "daily", weekday: before ? before.weekday : 0, hour: before ? before.hour : 2, minute: before ? before.minute : 0 });
    }
    if (!at) return null;
    return Object.assign(task, { enabled: true, frequency: form.frequency, weekday: Number(form.weekday), hour: Number(at[1]), minute: Number(at[2]) });
  }

  // Draws the editor: { task, luns: [{ id, name }], shares: [name], onSaved(task), onClose() }. task is the
  // task to edit, or nothing for a new one.
  return function TaskEditor(props) {
    var form = React.useState(function () { return startOf(props); });
    var run = React.useState({ busy: false, failed: "" });
    var now = form[0];
    var task = taskOf(now, props.task);
    var on = now.frequency !== "off";
    var hourly = now.frequency === "hourly";
    // Returns the function that takes the new value of one field.
    function set(field) {
      return function (value) { form[1](function (old) { var next = Object.assign({}, old); next[field] = value; return next; }); };
    }
    // Asks the API for the task as the editor shows it, once.
    function save() {
      run[1]({ busy: true, failed: "" });
      var asked = props.task ? drive.api.send("PATCH", "ext/backup-tasks/" + props.task.id, task) : drive.api.send("POST", "ext/backup-tasks", task);
      asked.then(props.onSaved, function (error) { run[1]({ busy: false, failed: error.message }); });
    }
    var keepWrong = Boolean(now.keep) && !/^([1-9]\d?|100)$/.test(now.keep);
    return create("div", { "data-unas-kit": drive.id, style: STACK },
      create(parts.Card, null, create("div", { style: FIELDS },
        create(parts.Input, {
          label: "Name*", value: now.name, isInvalid: Boolean(now.name) && !NAME.test(now.name), onChange: set("name"),
          helpMessage: now.name && !NAME.test(now.name) ? "Letters, digits, spaces, \".\", \"_\" or \"-\", starting with a letter or a digit, up to 63 characters." : "",
        }),
        create(Choices, { title: "LUN*", name: "lun", value: now.lunId, onChange: set("lunId"), options: props.luns.map(function (lun) { return { id: lun.id, label: lun.name }; }) }),
        create(Choices, { title: "Shared Drive*", name: "share", value: now.share, onChange: set("share"), options: props.shares.map(function (share) { return { id: share, label: share }; }) }),
        create(parts.Input, {
          label: "Folder*", value: now.folder, isInvalid: Boolean(folderProblem(now.folder)), onChange: set("folder"),
          helpMessage: folderProblem(now.folder) || "The copies go to this folder of the shared drive, under the name of the LUN.",
        }))),
      create(parts.Card, { header: "Schedule" }, create("div", { style: FIELDS },
        create(Choices, { title: "Frequency", name: "frequency", value: now.frequency, onChange: set("frequency"), options: FREQUENCIES }),
        now.frequency === "weekly" ? create(Choices, {
          title: "Day", name: "weekday", value: now.weekday, onChange: set("weekday"),
          options: texts.WEEKDAYS.map(function (day, index) { return { id: String(index), label: day }; }),
        }) : null,
        hourly ? create(parts.Input, { label: "Minute of the Hour (0 to 59)", value: now.minute, isInvalid: !/^[0-5]?\d$/.test(now.minute), onChange: set("minute") }) : null,
        on && !hourly ? create(parts.Input, { label: "Time on the Clock of the NAS (HH:MM)", value: now.time, isInvalid: !/^([01]\d|2[0-3]):[0-5]\d$/.test(now.time), onChange: set("time") }) : null,
        create(parts.Input, {
          label: "Copies to Keep (1 to 100)", value: now.keep, isInvalid: keepWrong, onChange: set("keep"),
          helpMessage: "The oldest copies beyond this number are deleted after each run.",
        }),
        run[0].failed ? create(parts.Alert, { type: "danger", text: run[0].failed }) : null)),
      create(parts.SidePanel.Footer, null, create("footer", { style: BUTTONS },
        create(parts.Button, { variant: "tertiary", disabled: run[0].busy, onClick: props.onClose }, "Cancel"),
        create(parts.Button, { variant: "primary", disabled: !task || run[0].busy, onClick: save }, props.task ? "Save" : "Create"))));
  };
});
