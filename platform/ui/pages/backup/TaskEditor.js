// Piece of the backup page: the screen that creates a backup task, or edits one.
// Addresses: /drive/lun-backups/new, and /drive/lun-backups/edit/<id of the task>.
// Screen of Drive it follows: "Create Backup Task", /drive/backup-tasks/local/new (source files of Drive:
// BackupTasksNew, BackupTaskLocalEditor, BackupTypeCard, EditorColumn).
// Draws three columns. The first holds the name of the task with "Create" (or "Save") and "Cancel", then
// the types of backup: "Off-Site Backup" and "Protected Cloud Backup", pale because a LUN is only copied to
// this NAS, and between them "Local Backup", chosen, with what it does, its drawing and the box "Schedule"
// that, checked, shows when the task occurs. The second, "Source", holds the LUNs, one to choose. The
// third, "Destination", holds the chosen folder, the tree that chooses it (pages/backup/FolderPicker.js)
// and how many copies are kept. "Create" can always be pressed: with a field missing, it shows which.
// Drawn with: styled-components, the text field, the radio, the checkbox, the button and the alert of
// Drive. The rules are those of the source files above: they are in the code of Drive itself, which gives
// none of them out, so they are written again here.
// Reads: GET luns, GET ext/backup-destinations and, to edit, GET ext/backup-tasks.
// Writes: POST ext/backup-tasks, or PATCH ext/backup-tasks/<id>, through the API of the kit.
// Used by: pages/backup/BackupPage.js.
kit.define("pages/backup/TaskEditor", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var layout = drive.use("pages/s3/Layout");
  var texts = drive.use("pages/backup/BackupTexts");
  var FolderPicker = drive.use("pages/backup/FolderPicker");
  var styled = parts.styled;
  var NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}$/;
  var LEVEL = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
  var FREQUENCIES = [{ id: "hourly", label: "Hourly" }, { id: "daily", label: "Daily" }, { id: "weekly", label: "Weekly" }];

  // Returns the rule that reads a colour of the theme of Drive.
  function token(name) {
    return function (props) { return props.theme.designToken(name); };
  }

  var Grid = styled.div.withConfig({ displayName: "UnasKitBackupEditor__Container" })(
    ["display:grid;width:100%;height:100%;box-sizing:border-box;overflow:auto;gap:var(--spacing-small);" +
      "grid-template-columns:minmax(452px,1fr) minmax(452px,1fr) minmax(452px,1fr);grid-template-rows:minmax(0,100%);padding:var(--spacing-compact-medium);"]);
  var Basics = styled.div.withConfig({ displayName: "UnasKitBackupEditor__BasicSettingsColumn" })(
    ["display:flex;flex-direction:column;gap:var(--spacing-small);min-width:0;overflow:auto;"]);
  var NameRow = styled.div.withConfig({ displayName: "UnasKitBackupEditor__TaskNameRow" })(
    ["display:flex;align-items:flex-start;gap:var(--spacing-small);> label,> div:first-child{flex:1;min-width:0;}"]);
  // A type of backup: its border is blue when it is the chosen one, and it is pale when it cannot be chosen.
  var TypeCard = styled.div.withConfig({ displayName: "UnasKitBackupEditor__TypeCard" })(
    ["display:flex;flex-direction:column;gap:8px;padding:var(--spacing-compact-medium);border-radius:var(--radius-small);border:1px solid ", ";opacity:", ";cursor:", ";"],
    function (props) { return props.$selected ? "var(--color-ublue-06)" : props.theme.designToken("color-neutral-03"); },
    function (props) { return props.$selected ? "1" : "0.5"; },
    function (props) { return props.$selected ? "default" : "not-allowed"; });
  var TypeRadio = styled.div.withConfig({ displayName: "UnasKitBackupEditor__TypeRadio" })(["pointer-events:none;"]);
  var TypeContent = styled.div.withConfig({ displayName: "UnasKitBackupEditor__TypeContent" })(
    ["display:grid;grid-template-columns:1fr 224px;gap:var(--spacing-compact-medium);"]);
  var Diagram = styled.div.withConfig({ displayName: "UnasKitBackupEditor__Diagram" })(
    ["display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px;height:fit-content;border-radius:var(--radius-small);color:var(--color-ublue-03);background:", ";"],
    token("color-neutral-01"));
  var DiagramEnd = styled.div.withConfig({ displayName: "UnasKitBackupEditor__DiagramEnd" })(
    ["display:flex;align-items:center;gap:4px;padding:4px 6px;border-radius:var(--radius-small);border:1px solid ", ";"], token("color-neutral-03"));
  var Schedule = styled.div.withConfig({ displayName: "UnasKitBackupEditor__ScheduleContainer" })(
    ["display:flex;flex-direction:column;gap:var(--spacing-small);border-top:1px solid var(--color-neutral-03);padding-top:var(--spacing-small);"]);
  var Check = styled.label.withConfig({ displayName: "UnasKitBackupEditor__ScheduleCheck" })(["display:flex;align-items:center;gap:8px;cursor:pointer;"]);
  var Column = styled.div.withConfig({ displayName: "UnasKitBackupEditor__EditorColumn" })(
    ["display:flex;flex-direction:column;gap:var(--spacing-compact-medium);padding:var(--spacing-compact-medium);min-width:0;overflow:auto;border-radius:var(--radius-base);box-shadow:0 0 0 1px ", ";"],
    token("color-neutral-03"));
  var ColumnHeader = styled.div.withConfig({ displayName: "UnasKitBackupEditor__EditorColumnHeader" })(["display:flex;align-items:center;gap:var(--spacing-small);"]);
  // The blue square that starts the header of a column, and the line between its title and what it stands for.
  var HeaderIcon = styled.span.withConfig({ displayName: "UnasKitBackupEditor__HeaderIcon" })(
    ["display:flex;align-items:center;justify-content:center;flex-shrink:0;width:24px;height:24px;border-radius:6px;color:#fff;background:var(--color-ublue-06);"]);
  var Divider = styled.span.withConfig({ displayName: "UnasKitBackupEditor__Divider" })(["flex-shrink:0;width:1px;height:20px;background:", ";"], token("color-neutral-03"));
  // The box of the column "Destination", and the box of the LUNs, whose lines are those of the tree of Drive.
  var Box = styled.div.withConfig({ displayName: "UnasKitBackupEditor__Box" })(
    ["display:flex;flex-direction:column;gap:8px;padding:8px;border-radius:var(--radius-small);border:1px solid ", ";"], token("color-neutral-03"));
  var Item = styled.label.withConfig({ displayName: "UnasKitBackupEditor__ItemWrapper" })(
    ["display:flex;align-items:center;gap:4px;width:100%;height:32px;min-width:0;cursor:pointer;border-bottom:1px solid ", ";"], token("color-neutral-03"));
  var Chosen = styled.div.withConfig({ displayName: "UnasKitBackupEditor__Chosen" })(
    ["display:flex;align-items:center;gap:8px;min-height:32px;padding:0 8px;border-radius:var(--radius-small);background:", ";"], token("color-neutral-01"));
  var Options = styled.div.withConfig({ displayName: "UnasKitBackupEditor__Options" })(["display:flex;flex-direction:column;gap:8px;"]);
  var OptionsRow = styled.div.withConfig({ displayName: "UnasKitBackupEditor__OptionsRow" })(["display:flex;flex-wrap:wrap;gap:8px 16px;"]);

  // Says what is wrong with a folder: 1 to 4 plain names joined by "/"; "" when it is fine.
  function folderProblem(folder) {
    var levels = folder.split("/");
    var fine = levels.length <= 4 && levels.every(function (level) { return LEVEL.test(level); });
    return fine ? "" : "1 to 4 names joined by /, each of letters, digits, \".\", \"_\" or \"-\", starting with a letter or a digit.";
  }

  // Reads what the screen needs: the LUNs, the shared drives and, to edit, the task with this identifier.
  function readNeeds(id) {
    return Promise.all([drive.api.read("luns"), drive.api.read("ext/backup-destinations"), id ? drive.api.read("ext/backup-tasks") : { tasks: [] }]).then(function (answers) {
      if (answers[0] === null || answers[1] === null || answers[2] === null) throw new Error("the kit on this NAS does not list its LUNs, its shared drives or its backup tasks");
      return { luns: answers[0].luns, shares: answers[1].shares, task: answers[2].tasks.filter(function (task) { return task.id === id; })[0] || null };
    });
  }

  // Draws a list to choose one option from, in a row under its title: { title, name, value, options: [{ id, label }], onChange(id) }.
  function Choices(props) {
    return create(Options, null,
      create(parts.Text, { variant: "body-secondary" }, props.title),
      create(OptionsRow, null, props.options.map(function (option) {
        return create(layout.Choice, {
          key: option.id, id: "unas-kit-backup-" + props.name + "-" + option.id, checked: option.id === props.value,
          onClick: function () { props.onChange(option.id); },
        }, create(parts.Text, { size: "medium", isTruncated: true }, option.label));
      })));
  }

  // Draws one type of backup: { id, title, selected } around what the chosen type shows under its title.
  function Type(props) {
    return create(TypeCard, { $selected: props.selected, "aria-disabled": !props.selected, title: props.selected ? undefined : "A LUN is only copied to this NAS." },
      create(TypeRadio, null, create(parts.Radio, { id: "unas-kit-backup-type-" + props.id, checked: props.selected, onClick: function () {} },
        create(parts.Text, { variant: "heading-medium" }, props.title))),
      props.selected ? props.children : null);
  }

  // Draws where a local backup goes: a LUN, an arrow, a shared drive.
  function LocalDiagram() {
    return create(Diagram, null,
      create(DiagramEnd, null, create(parts.Text, { variant: "body-secondary" }, "LUN")),
      create("svg", { width: "25", height: "6", viewBox: "0 0 25 6", fill: "none", "aria-hidden": true },
        create("path", { d: "M25 3L20 0V6L25 3ZM0 2.5H20.5V3.5H0Z", fill: "currentColor" })),
      create(DiagramEnd, null, create(parts.FolderIcon, { variant: "fill", size: "original" }), create(parts.Text, { variant: "body-secondary" }, "Shared Drive")));
  }

  // Draws the header of a column: the square of a storage, its title, a line, then what it stands for.
  function Header(props) {
    return create(ColumnHeader, null,
      create(HeaderIcon, null, create("svg", { width: "14", height: "14", viewBox: "0 0 14 14", fill: "currentColor", "aria-hidden": true },
        create("ellipse", { cx: "7", cy: "3.5", rx: "4.5", ry: "2" }),
        create("path", { d: "M2.5 5.5c0 1.100 2 2 4.500 2s4.500-.900 4.500-2v2.500c0 1.100-2 2-4.500 2s-4.500-.900-4.500-2zM2.500 9c0 1.100 2 2 4.500 2s4.500-.900 4.500-2v1.500c0 1.100-2 2-4.500 2s-4.500-.900-4.500-2z" }))),
      create(parts.Text, { variant: "heading-medium" }, props.title),
      create(Divider, null),
      create(parts.Text, { variant: "body-primary" }, props.detail));
  }

  // Returns what the screen holds at first: the task to edit, or what a new task proposes, with no LUN
  // and no destination chosen.
  function startOf(task) {
    var from = task || { name: "", lunId: "", share: "", folder: "", enabled: false, frequency: "daily", weekday: 0, hour: 0, minute: 0, keep: 7 };
    return {
      name: from.name, lunId: from.lunId, share: from.share, folder: from.folder, scheduled: from.enabled, frequency: from.frequency,
      weekday: String(from.weekday), time: texts.two(from.hour) + ":" + texts.two(from.minute), minute: String(from.minute), keep: String(from.keep),
    };
  }

  // Returns what is wrong with each field, by its name; a field that is fine has no entry.
  function problemsOf(form) {
    var problems = {};
    if (!form.name) problems.name = "Enter a task name.";
    else if (!NAME.test(form.name)) problems.name = "Letters, digits, spaces, \".\", \"_\" or \"-\", starting with a letter or a digit, up to 63 characters.";
    if (!form.lunId) problems.lun = "Select 1 LUN";
    if (!form.share) problems.destination = "Select a destination folder";
    if (!/^([1-9]\d?|100)$/.test(form.keep)) problems.keep = "A number from 1 to 100.";
    if (form.scheduled && form.frequency === "hourly" && !/^[0-5]?\d$/.test(form.minute)) problems.minute = "A minute from 0 to 59.";
    if (form.scheduled && form.frequency !== "hourly" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(form.time)) problems.time = "A time as HH:MM, from 00:00 to 23:59.";
    return problems;
  }

  // Returns the task as the API takes it, from a form with nothing wrong. A schedule that is off keeps
  // the instant the task had, so that turning it on again proposes it.
  function taskOf(form, before) {
    var task = { name: form.name, lunId: form.lunId, share: form.share, folder: form.folder, keep: Number(form.keep) };
    if (!form.scheduled) {
      return Object.assign(task, { enabled: false, frequency: before ? before.frequency : "daily", weekday: before ? before.weekday : 0, hour: before ? before.hour : 0, minute: before ? before.minute : 0 });
    }
    var hourly = form.frequency === "hourly";
    return Object.assign(task, {
      enabled: true, frequency: form.frequency, weekday: Number(form.weekday),
      hour: hourly ? 0 : Number(form.time.slice(0, 2)), minute: hourly ? Number(form.minute) : Number(form.time.slice(3)),
    });
  }

  // Draws the schedule of the task, inside the chosen type: { now, problems, set(field) }. Its fields show
  // only while the box "Schedule" is checked.
  function ScheduleFields(props) {
    var now = props.now;
    var hourly = now.frequency === "hourly";
    var wrong = props.problems.minute || props.problems.time;
    return create(Schedule, null,
      create(Check, { htmlFor: "unas-kit-backup-schedule" },
        create(parts.Checkbox, { id: "unas-kit-backup-schedule", checked: now.scheduled, inputClassName: "inputClassName", onChange: function () { props.set("scheduled")(!now.scheduled); } }),
        create(parts.Text, { variant: "body-primary" }, "Schedule")),
      now.scheduled ? create(Choices, { title: "Occurs", name: "frequency", value: now.frequency, onChange: props.set("frequency"), options: FREQUENCIES }) : null,
      now.scheduled && now.frequency === "weekly" ? create(Choices, {
        title: "Day", name: "weekday", value: now.weekday, onChange: props.set("weekday"),
        options: texts.WEEKDAYS.map(function (day, index) { return { id: String(index), label: day }; }),
      }) : null,
      now.scheduled && hourly ? create(parts.Input, { label: "Minute of the Hour", variant: "secondary", width: "100%", value: now.minute, isInvalid: Boolean(props.problems.minute), helpMessage: props.problems.minute || "", onChange: props.set("minute") }) : null,
      now.scheduled && !hourly ? create(parts.Input, { label: "Time", variant: "secondary", width: "100%", value: now.time, isInvalid: Boolean(props.problems.time), helpMessage: props.problems.time || "", onChange: props.set("time") }) : null,
      now.scheduled ? create(parts.Text, { variant: "caption" }, "*Local time of this NAS") : null,
      now.scheduled && !wrong ? create(parts.Alert, { type: "info", text: "This task will occur e" + texts.schedule(taskOf(now, null)).slice(1) + "." }) : null);
  }

  // Draws the column "Source": the LUNs, one to choose: { luns, value, problem, onChange(id) }.
  function Source(props) {
    return create(Column, null,
      create(Header, { title: "Source", detail: "This NAS" }),
      create(parts.Text, { variant: "body-secondary" }, "Select LUN to Back Up"),
      props.problem ? create(parts.Text, { size: "small", color: "destructive" }, props.problem) : null,
      props.luns.length
        ? create(Box, null, create("div", null, props.luns.map(function (lun) {
          return create(Item, { key: lun.id },
            create(parts.Radio, { id: "unas-kit-backup-lun-" + lun.id, checked: lun.id === props.value, onClick: function () { props.onChange(lun.id); } }),
            create(parts.Text, { variant: "body-primary", isTruncated: true }, lun.name));
        })))
        : create(parts.Text, { variant: "body-primary" }, "This NAS has no LUN. Create one in iSCSI first."));
  }

  // Draws the column "Destination": { now, lun, shares, problems, tried, set(field), onPlace(share, folder) }.
  // The tree is open while no folder is chosen, and after "Select Destination Folder".
  function Destination(props) {
    var now = props.now;
    var picking = React.useState(!now.share);
    var place = texts.place(now);
    return create(Column, null,
      create(Header, { title: "Destination", detail: "This NAS" }),
      props.shares.length ? create(Box, null,
        create(parts.Text, { variant: "caption" }, "Destination"),
        now.share
          ? create(Chosen, null, create(parts.FolderIcon, { variant: "fill", size: "original" }), create(parts.Text, { variant: "body-primary", isTruncated: true }, place))
          : create(parts.Alert, { type: "info", text: "Select a destination folder" }),
        create(parts.Link, { fontSize: "medium", isDisabled: picking[0], onClick: function () { picking[1](true); } }, "Select Destination Folder"),
        props.tried && props.problems.destination ? create(parts.Text, { size: "small", color: "destructive" }, props.problems.destination) : null,
        picking[0] ? create(FolderPicker, {
          shares: props.shares, share: now.share, folder: now.folder,
          onSelect: function (share, folder) { props.onPlace(share, folder); picking[1](false); },
          onClose: function () { picking[1](false); },
        }) : null) : create(parts.Text, { variant: "body-primary" }, "This NAS has no shared drive. Create one in Drive first."),
      create(parts.Input, {
        label: "Copies to Keep", variant: "secondary", width: "100%", value: now.keep, isInvalid: Boolean(props.problems.keep), onChange: props.set("keep"),
        helpMessage: props.problems.keep || "The oldest copies beyond this number are deleted after each run.",
      }),
      now.share ? create(parts.Text, { variant: "caption" }, "The copies go to " + place + "/" + (props.lun ? props.lun.name : "<name of the LUN>") + ".") : null);
  }

  // Draws the three columns: { task, luns: [{ id, name }], shares: [name], onDone() }. task is the task to
  // edit, or nothing for a new one; onDone leaves the screen, after a save or on "Cancel".
  function Form(props) {
    var form = React.useState(function () { return startOf(props.task); });
    // tried tells that "Create" was pressed with a field missing: from then on, what is missing is shown.
    var run = React.useState({ busy: false, failed: "", tried: false });
    var now = form[0];
    var problems = problemsOf(now);
    var shown = run[0].tried ? problems : {};
    // Returns the function that takes the new value of one field.
    function set(field) {
      return function (value) { form[1](function (old) { var next = Object.assign({}, old); next[field] = value; return next; }); };
    }
    // Asks the API for the task as the screen shows it, once, or shows what is missing.
    function save() {
      if (Object.keys(problems).length) {
        run[1]({ busy: false, failed: "", tried: true });
        return;
      }
      run[1]({ busy: true, failed: "", tried: true });
      var task = taskOf(now, props.task);
      var asked = props.task ? drive.api.send("PATCH", "ext/backup-tasks/" + props.task.id, task) : drive.api.send("POST", "ext/backup-tasks", task);
      asked.then(props.onDone, function (error) { run[1]({ busy: false, failed: error.message, tried: true }); });
    }
    var nameWrong = shown.name || (now.name && problems.name) || "";
    return create(Grid, { "data-unas-kit": drive.id },
      create(Basics, null,
        create(NameRow, null,
          create(parts.Input, {
            "aria-label": "Task Name", placeholder: "Enter Task Name", variant: "secondary", width: "100%", value: now.name,
            isInvalid: Boolean(nameWrong), helpMessage: nameWrong, onChange: set("name"),
          }),
          create(parts.Button, { variant: "primary", disabled: run[0].busy, onClick: save }, props.task ? "Save" : "Create"),
          create(parts.Button, { variant: "tertiary", disabled: run[0].busy, onClick: props.onDone }, "Cancel")),
        run[0].failed ? create(parts.Alert, { type: "danger", text: run[0].failed }) : null,
        create(Type, { id: "offsite", title: "Off-Site Backup", selected: false }),
        create(Type, { id: "local", title: "Local Backup", selected: true },
          create(TypeContent, null,
            create(parts.Text, { variant: "body-primary" }, "Copy a LUN to a folder of a shared drive of this NAS, for a fast and reliable recovery."),
            create(LocalDiagram, null)),
          create(ScheduleFields, { now: now, problems: problems, set: set })),
        create(Type, { id: "cloud", title: "Protected Cloud Backup", selected: false }),
        create(layout.Origin, null, create(parts.Text, { variant: "body-secondary" }, "Added by unas-pro-kit, not by Ubiquiti."))),
      create(Source, { luns: props.luns, value: now.lunId, problem: shown.lun, onChange: set("lunId") }),
      create(Destination, {
        now: now, shares: props.shares, problems: problems, tried: run[0].tried, set: set,
        lun: props.luns.filter(function (candidate) { return candidate.id === now.lunId; })[0],
        onPlace: function (share, folder) { form[1](function (old) { return Object.assign({}, old, { share: share, folder: folder }); }); },
      }));
  }

  // Draws the screen: { id, onDone() }. id is the identifier of the task to edit, or nothing for a new one.
  return function TaskEditor(props) {
    var needs = drive.useLoad(function () { return readNeeds(props.id); }, props.id || "");
    var back = create(parts.Link, { onClick: props.onDone }, "Back to the backup tasks");
    if (needs.failed) {
      return create(layout.Notice, { file: drive.id, title: props.id ? "Edit Backup Task" : "Create Backup Task" },
        create(parts.Alert, { type: "danger", text: "A task cannot be " + (props.id ? "edited" : "created") + ": " + needs.failed }), back);
    }
    if (!needs.value) return create(parts.Loading, null);
    if (props.id && !needs.value.task) {
      return create(layout.Notice, { file: drive.id, title: "Edit Backup Task" }, create(parts.Text, { variant: "body-primary" }, "This address names no backup task."), back);
    }
    return create(Form, { task: needs.value.task, luns: needs.value.luns, shares: needs.value.shares, onDone: props.onDone });
  };
});
