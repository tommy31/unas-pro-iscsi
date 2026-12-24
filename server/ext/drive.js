// unas-pro-iscsi extension of the UniFi Drive web UI. Not shipped by Ubiquiti.
// Shows a CHAP panel while the Host Group Editor of Drive is open. The panel
// floats above the page instead of living inside the form of Drive: it depends
// on the address of the editor only, not on the markup of a Drive version.
(function () {
  "use strict";
  if (window.unasIscsiExtension) {
    return;
  }
  window.unasIscsiExtension = true;

  var API = "/proxy/drive/api/v2/iscsi/";
  var EDITOR = /\/iscsi\/host-groups\/([0-9a-f]{16})(?:\/|$)/;
  var PANEL_ID = "unas-iscsi-chap";
  var csrfToken = "";
  var shownGroup = "";

  // Calls the iSCSI API with the session of the user and returns its answer.
  // UniFi OS gives the CSRF token of the session in a header of each answer.
  function call(method, path, body) {
    var options = { method: method, credentials: "same-origin", headers: { Accept: "application/json" } };
    if (body) {
      options.headers["Content-Type"] = "application/json";
      options.headers["X-CSRF-Token"] = csrfToken;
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

  // Removes the panel, if it is shown.
  function removePanel() {
    var panel = document.getElementById(PANEL_ID);
    if (panel) {
      panel.remove();
    }
  }

  // Builds the panel of one host group from its current CHAP setting.
  function showPanel(group, setting) {
    var panel = element("aside", "position:fixed;right:24px;bottom:24px;width:300px;z-index:2147483000;padding:16px;" +
      "border-radius:8px;background:#fff;color:#212327;box-shadow:0 8px 24px rgba(0,0,0,.25);" +
      "font:13px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif");
    panel.id = PANEL_ID;
    panel.appendChild(element("div", "font-weight:600;font-size:14px", "CHAP authentication"));
    panel.appendChild(element("div", "color:#50565e;word-break:break-all", group.name + " - " + group.targetIqn));

    var toggleRow = element("label", "display:flex;align-items:center;gap:8px;margin-top:12px", "");
    var toggle = element("input", "margin:0");
    toggle.type = "checkbox";
    toggle.checked = setting.enabled;
    toggleRow.appendChild(toggle);
    toggleRow.appendChild(element("span", "", "Require CHAP from every host"));
    panel.appendChild(toggleRow);

    var user = field("User name", "text");
    user.input.value = setting.username;
    var secret = field("Secret (12 to 32 characters, always asked again)", "password");
    panel.appendChild(user.row);
    panel.appendChild(secret.row);

    var apply = element("button", "margin-top:14px;padding:6px 14px;border:0;border-radius:4px;background:#006fff;" +
      "color:#fff;font-size:13px;cursor:pointer", "Apply");
    apply.type = "button";
    var status = element("div", "margin-top:10px;min-height:18px;font-size:12px", "");
    status.setAttribute("role", "status");
    panel.appendChild(apply);
    panel.appendChild(status);
    panel.appendChild(element("div", "margin-top:8px;font-size:11px;color:#8a9099", "Added by unas-pro-iscsi, not by Ubiquiti."));

    // Grey out the credentials when CHAP is not required.
    function syncFields() {
      user.input.disabled = secret.input.disabled = !toggle.checked;
    }
    toggle.addEventListener("change", syncFields);
    syncFields();

    apply.addEventListener("click", function () {
      var body = { enabled: toggle.checked, username: toggle.checked ? user.input.value : "", secret: toggle.checked ? secret.input.value : "" };
      apply.disabled = true;
      status.style.color = "#50565e";
      status.textContent = "Applying...";
      call("PATCH", "ext/host-groups/" + group.id + "/chap", body).then(function (saved) {
        secret.input.value = "";
        status.style.color = "#1f8a4c";
        status.textContent = saved.enabled ? "CHAP is required. Connected hosts keep their session until they log in again." : "CHAP is not required.";
      }).catch(function (error) {
        status.style.color = "#c62d2d";
        status.textContent = error.message;
      }).then(function () {
        apply.disabled = false;
      });
    });
    document.body.appendChild(panel);
  }

  // Loads the host group and its CHAP setting, then shows the panel if the editor is still open on it.
  function load(id) {
    Promise.all([call("GET", "host-groups"), call("GET", "ext/host-groups/" + id + "/chap")]).then(function (answers) {
      var group = answers[0].hostGroups.filter(function (g) { return g.id === id; })[0];
      if (group && shownGroup === id) {
        showPanel(group, answers[1]);
      }
    }).catch(function (error) {
      console.error("unas-iscsi extension: CHAP setting not loaded:", error);
    });
  }

  // Shows the panel of the host group whose editor is open, and removes it elsewhere.
  // Drive changes page without reloading: the address is the only reliable signal.
  function follow() {
    var match = EDITOR.exec(window.location.pathname);
    var id = match ? match[1] : "";
    if (id === shownGroup) {
      return;
    }
    shownGroup = id;
    removePanel();
    if (id) {
      load(id);
    }
  }

  // Drive 4.6.4 cuts every host group name in the LUN panel ("chap-t..."): the label of its checkbox
  // is 4 pixels narrower than its text. The class is the one Drive gives to that checkbox.
  function fixHostGroupNames() {
    var style = document.createElement("style");
    style.textContent = ".sc-1hglcmf-0 > div.label[class*='selectorLabel']{max-width:none !important}";
    document.head.appendChild(style);
  }

  fixHostGroupNames();
  window.setInterval(follow, 500);
  follow();
})();
