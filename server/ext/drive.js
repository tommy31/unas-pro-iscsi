// unas-pro-iscsi extension of the UniFi Drive web UI. Not shipped by Ubiquiti.
// Shows a panel while an iSCSI editor of Drive is open: CHAP for a host group;
// for a LUN, the CHAP of its host groups, then its snapshots and their
// schedule. The panel floats above the page instead of living inside
// the form of Drive: it depends on the address of the editor only, not on the
// markup of a Drive version.
(function () {
  "use strict";
  if (window.unasIscsiExtension) {
    return;
  }
  window.unasIscsiExtension = true;

  var API = "/proxy/drive/api/v2/iscsi/";
  var PANEL_ID = "unas-iscsi-panel";
  var PANEL_WIDTH = 300;
  var MARGIN = 24;
  var DIALOG_FONT = "font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif";
  // Seconds before the button of a removal dialog works, as in the dialogs of Drive.
  var REMOVAL_WAIT = 5;
  var closeDialog = null;
  var MUTED = "#50565e";
  var GOOD = "#1f8a4c";
  var BAD = "#c62d2d";
  var csrfToken = "";
  var shown = "";

  // Calls the iSCSI API with the session of the user and returns its answer.
  // UniFi OS gives the CSRF token of the session in a header of each answer.
  function call(method, path, body) {
    var options = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (method !== "GET") {
      options.headers["X-CSRF-Token"] = csrfToken;
    }
    if (body) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    return fetch(API + path, options).then(function (response) {
      csrfToken = response.headers.get("X-Csrf-Token") || csrfToken;
      return response.json().then(function (data) {
        if (!response.ok) {
          throw new Error((data.err && data.err.msg) || "HTTP " + response.status);
        }
        return data;
      });
    });
  }

  // Creates one element with its inline style and text.
  function element(tag, style, text) {
    var node = document.createElement(tag);
    node.style.cssText = style;
    if (text) {
      node.textContent = text;
    }
    return node;
  }

  // Creates a labelled input and returns both.
  function field(label, type) {
    var row = element("label", "display:block;margin:10px 0 0;font-size:12px;color:#50565e", label);
    var input = element("input", "display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:6px 8px;" +
      "border:1px solid #c5cbd3;border-radius:4px;font-size:13px;color:#212327;background:#fff");
    input.type = type;
    input.autocomplete = type === "password" ? "new-password" : "off";
    row.appendChild(input);
    return { row: row, input: input };
  }

  // Creates a labelled list of choices, each given as [value, text], and returns both.
  function choice(label, options) {
    var row = element("label", "display:block;margin:10px 0 0;font-size:12px;color:#50565e", label);
    var select = element("select", "display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:6px 8px;" +
      "border:1px solid #c5cbd3;border-radius:4px;font-size:13px;color:#212327;background:#fff");
    options.forEach(function (option) {
      var node = element("option", "", option[1]);
      node.value = option[0];
      select.appendChild(node);
    });
    row.appendChild(select);
    return { row: row, input: select };
  }

  // Creates a button; the main action of a panel stands out.
  function button(label, main) {
    var node = element("button", "padding:6px 14px;border-radius:4px;font-size:13px;cursor:pointer;" +
      (main ? "border:1px solid #006fff;background:#006fff;color:#fff" : "border:1px solid #c5cbd3;background:#fff;color:#212327"), label);
    node.type = "button";
    return node;
  }

  // Creates the floating panel, empty. placePanel says where it goes.
  function newPanel() {
    var panel = element("aside", "position:fixed;width:" + PANEL_WIDTH + "px;z-index:2147483000;padding:16px;" +
      "overflow:auto;box-sizing:border-box;" +
      "border-radius:8px;background:#fff;color:#212327;box-shadow:0 8px 24px rgba(0,0,0,.25);" +
      "font:13px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif");
    panel.id = PANEL_ID;
    return panel;
  }

  // Starts a part of a panel with its title and the object it is about, and
  // returns the part. A line sets it apart from the part above.
  function section(panel, title, about) {
    var part = element("section", panel.children.length ? "margin-top:16px;padding-top:14px;border-top:1px solid #e3e6ea" : "");
    part.appendChild(element("div", "font-weight:600;font-size:14px", title));
    part.appendChild(element("div", "color:" + MUTED + ";word-break:break-all", about));
    panel.appendChild(part);
    return part;
  }

  // Creates the line where a part of a panel shows the progress or the outcome of a change.
  function statusLine() {
    var status = element("div", "margin-top:10px;min-height:18px;font-size:12px", "");
    status.setAttribute("role", "status");
    return status;
  }

  // Ends a panel with its origin and shows it.
  function finishPanel(panel) {
    panel.appendChild(element("div", "margin-top:12px;font-size:11px;color:#8a9099", "Added by unas-pro-iscsi, not by Ubiquiti."));
    document.body.appendChild(panel);
    placePanel();
  }

  // Shows the progress or the outcome of a change in a status line.
  function report(status, color, text) {
    status.style.color = color;
    status.textContent = text;
  }

  // Returns where the editor of Drive starts, from the left and from the top
  // of the page, or null when none is found. Drive opens its editors in a tall
  // column on the right: it is found by its place on the page, not by its markup.
  function editorCorner() {
    var corner = null;
    document.elementsFromPoint(window.innerWidth - 8, window.innerHeight / 2).forEach(function (node) {
      var box = node.getBoundingClientRect();
      var tall = box.left > window.innerWidth / 2 && box.height > window.innerHeight / 2;
      if (node.id !== PANEL_ID && tall && (!corner || box.left < corner.left)) {
        corner = { left: box.left, top: Math.max(box.top, 0) };
      }
    });
    return corner;
  }

  // Puts the panel beside the editor of Drive, level with its top, so that it
  // hides none of it. The panel stays in the bottom corner of the page when no
  // editor is found, or when the page is too narrow to hold both.
  function placePanel() {
    var panel = document.getElementById(PANEL_ID);
    if (!panel) {
      return;
    }
    var corner = editorCorner();
    var beside = corner && corner.left - PANEL_WIDTH - MARGIN >= MARGIN;
    var top = beside ? corner.top + MARGIN : null;
    panel.style.right = (beside ? window.innerWidth - corner.left + MARGIN : MARGIN) + "px";
    panel.style.top = top === null ? "auto" : top + "px";
    panel.style.bottom = top === null ? MARGIN + "px" : "auto";
    panel.style.maxHeight = window.innerHeight - (top === null ? MARGIN : top) - MARGIN + "px";
  }

  // Removes the panel, if it is shown, and the dialog it may have opened.
  function removePanel() {
    var panel = document.getElementById(PANEL_ID);
    if (panel) {
      panel.remove();
    }
    if (closeDialog) {
      closeDialog();
    }
  }

  // Asks to confirm a removal in a dialog like those of Drive: what it will
  // do, then a button that only works after a few seconds. ask holds the
  // title, the effects, the question and the label of that button. confirmed
  // is called when it is pressed. A dialog that is still open is closed first:
  // there is never more than one.
  function confirmRemoval(ask, confirmed) {
    if (closeDialog) {
      closeDialog();
    }
    var veil = element("div", "position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483001;display:flex;" +
      "align-items:center;justify-content:center;background:rgba(0,0,0,.35)");
    var box = element("div", "width:400px;max-width:calc(100vw - 48px);box-sizing:border-box;padding:20px;border-radius:8px;" +
      "background:#2b2b2b;color:#f4f5f6;box-shadow:0 12px 32px rgba(0,0,0,.45);" + DIALOG_FONT);
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-modal", "true");
    var head = element("div", "display:flex;align-items:flex-start;gap:12px");
    var cross = element("button", "margin:-4px -4px 0 0;padding:0 4px;border:0;background:none;color:#c8cace;font-size:20px;line-height:1;cursor:pointer", "\u00d7");
    cross.type = "button";
    cross.setAttribute("aria-label", "Close");
    head.appendChild(element("div", "flex:1;font-weight:600;font-size:14px;word-break:break-word", ask.title));
    head.appendChild(cross);
    var effects = element("ul", "margin:4px 0;padding-left:20px");
    ask.effects.forEach(function (effect) {
      effects.appendChild(element("li", "margin:2px 0", effect));
    });
    var cancel = element("button", "padding:8px 16px;border:0;border-radius:4px;background:none;color:#b6b9c4;font-size:14px;cursor:pointer", "Cancel");
    cancel.type = "button";
    var remove = element("button", "padding:8px 16px;border:0;border-radius:4px;background:#d92d2d;color:#fff;font-size:14px;" +
      "cursor:default;opacity:.55", ask.label + " (" + REMOVAL_WAIT + ")");
    remove.type = "button";
    remove.disabled = true;
    var foot = element("div", "display:flex;justify-content:flex-end;gap:8px;margin-top:18px");
    foot.appendChild(cancel);
    foot.appendChild(remove);
    [head, element("div", "margin-top:12px", "This action will:"), effects, element("div", "", ask.question), foot].forEach(function (node) {
      box.appendChild(node);
    });
    veil.appendChild(box);

    var left = REMOVAL_WAIT;
    var timer = window.setInterval(function () {
      left -= 1;
      remove.textContent = left > 0 ? ask.label + " (" + left + ")" : ask.label;
      if (left <= 0) {
        window.clearInterval(timer);
        remove.disabled = false;
        remove.style.opacity = "1";
        remove.style.cursor = "pointer";
      }
    }, 1000);

    // Closes this dialog and stops its countdown.
    function close() {
      window.clearInterval(timer);
      document.removeEventListener("keydown", onKey);
      veil.remove();
      closeDialog = null;
    }

    // Closes the dialog when Escape is pressed.
    function onKey(event) {
      if (event.key === "Escape") {
        close();
      }
    }
    closeDialog = close;
    document.addEventListener("keydown", onKey);
    cancel.addEventListener("click", close);
    cross.addEventListener("click", close);
    veil.addEventListener("click", function (event) {
      if (event.target === veil) {
        close();
      }
    });
    remove.addEventListener("click", function () {
      close();
      confirmed();
    });
    document.body.appendChild(veil);
    cancel.focus();
  }

  // Fills a part of a panel with the CHAP setting of one host group.
  function chapPart(part, group, setting) {
    var toggleRow = element("label", "display:flex;align-items:center;gap:8px;margin-top:12px", "");
    var toggle = element("input", "margin:0");
    toggle.type = "checkbox";
    toggle.checked = setting.enabled;
    toggleRow.appendChild(toggle);
    toggleRow.appendChild(element("span", "", "Require CHAP from every host"));
    var user = field("User name", "text");
    user.input.value = setting.username;
    var secret = field("Secret (12 to 32 characters, always asked again)", "password");
    var apply = button("Apply", true);
    apply.style.marginTop = "14px";
    var status = statusLine();
    [toggleRow, user.row, secret.row, apply, status].forEach(function (node) {
      part.appendChild(node);
    });

    var required = setting.enabled;

    // Shows the credentials only when CHAP is asked for, and lets Apply work
    // only when there is something to apply: both credentials to require
    // CHAP, or CHAP that is required to stop requiring it.
    function sync() {
      user.row.style.display = secret.row.style.display = toggle.checked ? "block" : "none";
      apply.disabled = toggle.checked ? !(user.input.value && secret.input.value) : !required;
    }
    toggle.addEventListener("change", sync);
    user.input.addEventListener("input", sync);
    secret.input.addEventListener("input", sync);
    sync();

    apply.addEventListener("click", function () {
      var body = { enabled: toggle.checked, username: toggle.checked ? user.input.value : "", secret: toggle.checked ? secret.input.value : "" };
      apply.disabled = true;
      report(status, MUTED, "Applying...");
      call("PATCH", "ext/host-groups/" + group.id + "/chap", body).then(function (saved) {
        required = saved.enabled;
        secret.input.value = "";
        report(status, GOOD, saved.enabled ? "CHAP is required. Connected hosts keep their session until they log in again." : "CHAP is not required.");
      }).catch(function (error) {
        report(status, BAD, error.message);
      }).then(sync);
    });
  }

  // Shows the panel of one host group: its CHAP setting.
  function showHostGroup(group, setting) {
    var panel = newPanel();
    chapPart(section(panel, "CHAP authentication", group.name + " - " + group.targetIqn), group, setting);
    finishPanel(panel);
  }

  // Loads the host group and its CHAP setting, then shows the panel if the editor is still open on it.
  function loadHostGroup(id, key) {
    Promise.all([call("GET", "host-groups"), call("GET", "ext/host-groups/" + id + "/chap")]).then(function (answers) {
      var group = answers[0].hostGroups.filter(function (g) { return g.id === id; })[0];
      if (group && shown === key) {
        showHostGroup(group, answers[1]);
      }
    }).catch(function (error) {
      console.error("unas-iscsi extension: panel of the host group not loaded:", error);
    });
  }

  // Writes a number on two digits.
  function twoDigits(value) {
    return (value < 10 ? "0" : "") + value;
  }

  // Builds the schedule of one LUN: when its snapshots are taken without
  // anyone asking, and how many of those are kept.
  function scheduleBlock(lun) {
    var path = "ext/luns/" + lun.id + "/snapshot-schedule";
    var block = element("div", "margin-top:12px;padding-top:10px;border-top:1px solid #e3e6ea");
    var toggleRow = element("label", "display:flex;align-items:center;gap:8px", "");
    var toggle = element("input", "margin:0");
    toggle.type = "checkbox";
    toggleRow.appendChild(toggle);
    toggleRow.appendChild(element("span", "", "Take snapshots on a schedule"));
    var frequency = choice("Frequency", [["hourly", "Every hour"], ["daily", "Every day"], ["weekly", "Every week"]]);
    var weekday = choice("Day", [["1", "Monday"], ["2", "Tuesday"], ["3", "Wednesday"], ["4", "Thursday"],
      ["5", "Friday"], ["6", "Saturday"], ["0", "Sunday"]]);
    var time = field("Time, on the clock of the NAS", "time");
    var minute = field("Minute of each hour (0 to 59)", "number");
    var keep = field("Scheduled snapshots to keep (1 to 100)", "number");
    var save = button("Save schedule", false);
    save.style.marginTop = "10px";
    var outcome = element("div", "margin-top:8px;font-size:12px", "");
    var status = statusLine();
    [toggleRow, frequency.row, weekday.row, time.row, minute.row, keep.row, save, outcome, status].forEach(function (node) {
      block.appendChild(node);
    });

    // Shows the fields the chosen frequency uses, and none when the schedule is off.
    function sync() {
      var on = toggle.checked;
      var hourly = frequency.input.value === "hourly";
      frequency.row.style.display = keep.row.style.display = on ? "block" : "none";
      weekday.row.style.display = on && frequency.input.value === "weekly" ? "block" : "none";
      time.row.style.display = on && !hourly ? "block" : "none";
      minute.row.style.display = on && hourly ? "block" : "none";
    }

    // Shows a schedule as the service holds it, with its next snapshot or its last failure.
    function fill(setting) {
      toggle.checked = setting.enabled;
      frequency.input.value = setting.frequency;
      weekday.input.value = String(setting.weekday);
      time.input.value = twoDigits(setting.hour) + ":" + twoDigits(setting.minute);
      minute.input.value = setting.minute;
      keep.input.value = setting.keep;
      outcome.style.color = setting.lastError ? BAD : MUTED;
      outcome.textContent = setting.lastError ? "The last scheduled snapshot failed: " + setting.lastError :
        setting.enabled ? "Next snapshot: " + new Date(setting.next).toLocaleString() : "";
      sync();
    }

    toggle.addEventListener("change", sync);
    frequency.input.addEventListener("change", sync);
    save.addEventListener("click", function () {
      var hourly = frequency.input.value === "hourly";
      var clock = time.input.value.split(":");
      var body = {
        enabled: toggle.checked, frequency: frequency.input.value, weekday: Number(weekday.input.value),
        hour: hourly ? 0 : Number(clock[0]), minute: hourly ? Number(minute.input.value) : Number(clock[1]),
        keep: Number(keep.input.value)
      };
      save.disabled = true;
      report(status, MUTED, "Saving the schedule...");
      call("PATCH", path, body).then(function (saved) {
        fill(saved);
        report(status, GOOD, saved.enabled ? "Schedule saved." : "Schedule turned off. The snapshots already taken are kept.");
      }).catch(function (error) {
        report(status, BAD, error.message);
      }).then(function () {
        save.disabled = false;
      });
    });
    call("GET", path).then(fill).catch(function (error) {
      block.textContent = "";
      block.appendChild(element("div", "font-size:12px;color:" + BAD, "Schedule not available: " + error.message));
    });
    return block;
  }

  // Fills a part of a panel with the snapshots of one LUN: take one, delete
  // one or all, get one back as a new LUN, which leaves the original as it
  // is, or set a schedule.
  // Writes a size the way Drive does: decimal units, two decimals.
  function formatBytes(bytes) {
    var units = ["B", "kB", "MB", "GB", "TB", "PB"];
    var rank = 0;
    var value = bytes;
    while (value >= 1000 && rank < units.length - 1) {
      value /= 1000;
      rank += 1;
    }
    return (rank ? value.toFixed(2) : String(value)) + " " + units[rank];
  }

  // Writes the share of a volume that a size is.
  function formatShare(bytes, volume) {
    var share = bytes / volume * 100;
    return share > 0 && share < 0.01 ? "under 0.01 %" : share.toFixed(2) + " %";
  }

  // Builds the space block of a LUN: what its snapshots take, drawn against
  // the rest of their volume. measure reads the space again, and gives the
  // space of each snapshot to sized.
  function usageBlock(lun, sized) {
    var block = element("div", "margin-top:12px");
    var total = element("div", "display:flex;justify-content:space-between;gap:8px;font-size:12px");
    var amount = element("span", "font-weight:600", "");
    total.appendChild(element("span", "color:" + MUTED, "Space taken by these snapshots"));
    total.appendChild(amount);
    total.title = "What deleting every snapshot of this LUN would free. Data the LUN still holds is not counted.";
    var bar = element("div", "display:flex;gap:2px;height:8px;margin-top:6px;border-radius:4px;overflow:hidden");
    bar.setAttribute("role", "img");
    var legend = element("div", "margin-top:6px;font-size:12px");
    var status = element("div", "font-size:11px", "");
    status.setAttribute("role", "status");
    [total, bar, legend, status].forEach(function (node) {
      block.appendChild(node);
    });
    var asked = 0;

    // Draws one measure: the bar, and under it one line per part.
    function draw(usage) {
      var parts = [
        { name: "Snapshots of this LUN", color: "#257de0", bytes: usage.snapshotBytes },
        { name: "Other data on the volume", color: "#f47230", bytes: Math.max(0, usage.volumeBytes - usage.freeBytes - usage.snapshotBytes) },
        { name: "Free", color: "#d3d8de", bytes: usage.freeBytes }
      ];
      amount.textContent = formatBytes(usage.snapshotBytes);
      bar.textContent = legend.textContent = "";
      bar.setAttribute("aria-label", parts.map(function (one) {
        return one.name + ": " + formatBytes(one.bytes);
      }).join(", "));
      parts.forEach(function (one) {
        var share = formatShare(one.bytes, usage.volumeBytes) + " of the volume";
        if (one.bytes > 0) {
          var piece = element("div", "flex:" + (one.bytes / usage.volumeBytes * 1000).toFixed(6) + " 1 0px;min-width:4px;background:" + one.color);
          piece.title = one.name + ": " + formatBytes(one.bytes) + " (" + share + ")";
          bar.appendChild(piece);
        }
        var row = element("div", "display:flex;align-items:center;gap:6px;padding:1px 0");
        row.title = share;
        row.appendChild(element("span", "flex:none;width:8px;height:8px;border-radius:50%;background:" + one.color));
        row.appendChild(element("span", "flex:1;color:" + MUTED, one.name));
        row.appendChild(element("span", "", formatBytes(one.bytes)));
        legend.appendChild(row);
      });
    }

    // Reads the space again. Only the answer to the last request is drawn.
    function measure() {
      var mine = ++asked;
      report(status, "#8a9099", "Measuring the space...");
      call("GET", "ext/luns/" + lun.id + "/snapshot-usage").then(function (usage) {
        if (mine !== asked) {
          return;
        }
        status.textContent = "";
        draw(usage);
        sized(usage.snapshots);
      }).catch(function (error) {
        if (mine === asked) {
          amount.textContent = bar.textContent = legend.textContent = "";
          report(status, BAD, "Space not measured: " + error.message);
        }
      });
    }
    return { node: block, measure: measure };
  }

  function snapshotPart(part, lun, snapshots) {
    var path = "ext/luns/" + lun.id + "/snapshots";
    var chosen = "";
    var sizes = {};
    var list = element("div", "margin-top:10px;max-height:200px;overflow:auto");
    var usage = usageBlock(lun, function (measured) {
      measured.forEach(function (one) {
        if (sizes[one.id]) {
          sizes[one.id].textContent = formatBytes(one.heldBytes) + " \u00b7 own " + formatBytes(one.ownBytes);
        }
      });
    });
    var take = button("Take snapshot", true);
    var removeAll = button("Delete all", false);
    removeAll.style.color = BAD;
    var main = element("div", "display:flex;gap:8px;margin-top:12px");
    main.appendChild(take);
    main.appendChild(removeAll);
    var form = element("div", "display:none;margin-top:12px;padding-top:10px;border-top:1px solid #e3e6ea");
    var formTitle = element("div", "font-size:12px;color:" + MUTED, "");
    var name = field("Name of the new LUN", "text");
    var create = button("Create LUN", true);
    var cancel = button("Cancel", false);
    var actions = element("div", "display:flex;gap:8px;margin-top:10px");
    actions.appendChild(create);
    actions.appendChild(cancel);
    form.appendChild(formTitle);
    form.appendChild(name.row);
    form.appendChild(actions);
    var status = statusLine();
    part.appendChild(element("div", "margin-top:6px;font-size:11px;color:#8a9099",
      "A snapshot keeps what the disk held at that instant, as after a power cut."));
    [list, usage.node, main, form, status, scheduleBlock(lun)].forEach(function (node) {
      part.appendChild(node);
    });

    // Blocks every button of the part while a change runs.
    function setBusy(busy) {
      Array.prototype.forEach.call(part.querySelectorAll("button"), function (node) {
        node.disabled = busy;
      });
    }

    // Runs one change, shows its outcome, then reads the snapshots again.
    function change(doing, request, done) {
      setBusy(true);
      report(status, MUTED, doing);
      request.then(function (answer) {
        report(status, GOOD, done(answer));
        return call("GET", path).then(function (fresh) {
          draw(fresh.snapshots);
        });
      }).catch(function (error) {
        report(status, BAD, error.message);
      }).then(function () {
        setBusy(false);
      });
    }

    // Lists the snapshots, newest first, each with its two actions.
    function draw(all) {
      list.textContent = "";
      sizes = {};
      removeAll.style.display = all.length ? "" : "none";
      removeAll.onclick = function () {
        confirmRemoval({
          title: "Delete all snapshots of " + lun.name,
          effects: ["Permanently delete the " + all.length + " snapshot(s) of this LUN, scheduled ones included. This action cannot be undone.",
            "Leave the LUN and its schedule as they are."],
          question: "Are you sure you want to delete all snapshots of " + lun.name + "?",
          label: "Delete"
        }, function () {
          change("Deleting...", call("DELETE", path), function (answer) {
            return answer.deleted + " snapshot(s) deleted.";
          });
        });
      };
      if (!all.length) {
        list.appendChild(element("div", "color:#8a9099", "No snapshot yet."));
      }
      all.slice().reverse().forEach(function (snapshot) {
        var when = new Date(snapshot.createdAt).toLocaleString();
        var row = element("div", "display:flex;align-items:center;gap:6px;padding:4px 0");
        var restore = button("Restore", false);
        var remove = button("Delete", false);
        restore.style.padding = remove.style.padding = "3px 8px";
        restore.style.fontSize = remove.style.fontSize = "12px";
        restore.addEventListener("click", function () {
          chosen = snapshot.id;
          formTitle.textContent = "Restore the snapshot of " + when + " as a new LUN. " + lun.name + " stays as it is.";
          name.input.value = (lun.name + "-restored").slice(0, 63);
          form.style.display = "block";
        });
        remove.addEventListener("click", function () {
          confirmRemoval({
            title: "Delete a snapshot of " + lun.name,
            effects: ["Permanently delete the snapshot of " + when + ". This action cannot be undone.",
              "Leave the LUN and its other snapshots as they are."],
            question: "Are you sure you want to delete this snapshot?",
            label: "Delete"
          }, function () {
            change("Deleting...", call("DELETE", path + "/" + snapshot.id), function () {
              return "Snapshot deleted.";
            });
          });
        });
        var label = element("span", "flex:1", when);
        if (snapshot.scheduled) {
          label.appendChild(element("span", "display:block;font-size:11px;color:#8a9099", "scheduled"));
        }
        sizes[snapshot.id] = element("span", "display:block;font-size:11px;color:#8a9099", "");
        sizes[snapshot.id].title = "Data this snapshot holds, then the part only it holds: what deleting it alone would free.";
        label.appendChild(sizes[snapshot.id]);
        row.appendChild(label);
        row.appendChild(restore);
        row.appendChild(remove);
        list.appendChild(row);
      });
      usage.measure();
    }

    take.addEventListener("click", function () {
      change("Taking a snapshot...", call("POST", path), function () {
        return "Snapshot taken.";
      });
    });
    create.addEventListener("click", function () {
      change("Creating the LUN...", call("POST", path + "/" + chosen + "/restore", { name: name.input.value, hostGroupIds: [] }), function (created) {
        form.style.display = "none";
        return "LUN " + created.name + " created. It is mapped to no host group yet: map it from the LUN list.";
      });
    });
    cancel.addEventListener("click", function () {
      form.style.display = "none";
    });
    draw(snapshots);
  }

  // Shows the panel of one LUN: the CHAP setting of each host group it is
  // mapped to, then its snapshots. settings holds one CHAP setting per group.
  function showLUN(lun, snapshots, groups, settings) {
    var panel = newPanel();
    groups.forEach(function (group, index) {
      chapPart(section(panel, "CHAP authentication", group.name + " - " + group.targetIqn), group, settings[index]);
    });
    if (!groups.length) {
      section(panel, "CHAP authentication", "This LUN is mapped to no host group: there is no CHAP to set.");
    }
    snapshotPart(section(panel, "Snapshots", lun.name), lun, snapshots);
    finishPanel(panel);
  }

  // Loads the LUN, its snapshots and the CHAP setting of its host groups, then
  // shows the panel if the editor is still open on it.
  function loadLUN(id, key) {
    Promise.all([call("GET", "luns"), call("GET", "ext/luns/" + id + "/snapshots"), call("GET", "host-groups")]).then(function (answers) {
      var lun = answers[0].luns.filter(function (l) { return l.id === id; })[0];
      if (!lun) {
        return null;
      }
      var groups = answers[2].hostGroups.filter(function (g) { return lun.hostGroupIds.indexOf(g.id) >= 0; });
      return Promise.all(groups.map(function (g) { return call("GET", "ext/host-groups/" + g.id + "/chap"); })).then(function (settings) {
        if (shown === key) {
          showLUN(lun, answers[1].snapshots, groups, settings);
        }
      });
    }).catch(function (error) {
      console.error("unas-iscsi extension: panel of the LUN not loaded:", error);
    });
  }

  // The editors of Drive that get a panel, by their address.
  var PANELS = [
    { address: /\/iscsi\/host-groups\/([0-9a-f]{16})(?:\/|$)/, load: loadHostGroup },
    { address: /\/iscsi\/luns\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/, load: loadLUN }
  ];

  // Shows the panel of the editor that is open, and removes it elsewhere.
  // Drive changes page without reloading: the address is the only reliable signal.
  // The panel is placed again each time: the editor of Drive slides in, and the window may be resized.
  function follow() {
    var open = null;
    var match = null;
    PANELS.forEach(function (panel) {
      var found = panel.address.exec(window.location.pathname);
      if (found) {
        open = panel;
        match = found;
      }
    });
    var key = match ? match[0] : "";
    if (key === shown) {
      placePanel();
      return;
    }
    shown = key;
    removePanel();
    if (open) {
      open.load(match[1], key);
    }
  }

  // Drive 4.6.4 cuts every host group name in the LUN panel ("chap-t..."): the label of its checkbox
  // is 4 pixels narrower than its text. The class is the one Drive gives to that checkbox.
  // The second rule greys a button of the panel that cannot be pressed.
  function addStyles() {
    var style = document.createElement("style");
    style.textContent = ".sc-1hglcmf-0 > div.label[class*='selectorLabel']{max-width:none !important}" +
      "#" + PANEL_ID + " button:disabled{opacity:.45;cursor:default}";
    document.head.appendChild(style);
  }

  addStyles();
  document.head.appendChild(document.createElement("script")).src = API + "ext/s3.js"; // the S3 page, a script of its own
  window.setInterval(follow, 500);
  follow();
})();
