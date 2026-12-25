package main

// framePages are the templates of the view, edit, saved and message frames.
// The script and the style carry the nonce of their response; no value is ever
// placed inside the script, and the values in the markup are escaped by html/template.
// The value field posts to "frame/save", which resolves from the frame address "frame?ticket=...".
// The field holds no ticket and no button: the page sends its save ticket in a message.
const framePages = `
{{define "head"}}<!DOCTYPE html>
<html lang="en" data-theme="{{.Theme}}" class="{{.Class}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="{{.Nonce}}">
:root { --bg: #fff; --fg: #212327; --text: #50565e; --muted: #808893; --line: #dfe2e6; --accent: #006fff; --danger: #f0383b; --field: rgba(33, 35, 39, 0.04); }
[data-theme="dark"] { --bg: #1c1e21; --fg: #f4f5f6; --text: #c3c7cc; --muted: #9aa0a6; --line: #3a3d42; --accent: #4797ff; --danger: #ff7b72; --field: rgba(249, 250, 250, 0.06); }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--fg); }
body { padding: 10px; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.message { color: var(--muted); }
.error { color: var(--danger); margin: 0 0 8px; }
.value-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: flex-start; }
.value { flex: 1 1 auto; min-width: 0; font-family: ui-monospace, Menlo, Consolas, monospace; word-break: break-all; }
.buttons { display: flex; gap: 4px; }
button { font: inherit; color: var(--accent); background: none; border: 1px solid var(--line); border-radius: 4px; padding: 2px 8px; cursor: pointer; }
button[type="submit"] { background: var(--accent); border-color: var(--accent); color: #fff; }
textarea { font: inherit; font-family: ui-monospace, Menlo, Consolas, monospace; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 4px 6px; width: 100%; resize: vertical; }
.actions { display: flex; gap: 6px; margin-top: 10px; }
.spacer { flex: 1 1 auto; }
html.field, html.line, html.field body, html.line body { background: transparent; margin: 0; padding: 0; }
html.field body, html.line body { font: 13px/20px Inter, Lato, Arial, sans-serif; }
html.field .label { display: block; font-size: 11px; line-height: 16px; color: var(--muted); margin: 0 0 4px; }
html.field textarea { display: block; border: 0; border-radius: 4px; padding: 6px 8px; background: var(--field); color: var(--fg); min-height: 32px; max-height: 160px; resize: none; font: inherit; box-sizing: border-box; }
html.field .error { font-size: 11px; line-height: 16px; margin: 2px 0 0; }
html.line .value-row { flex-wrap: nowrap; gap: 8px; color: var(--text); }
html.line .label { min-width: 33%; white-space: nowrap; }
html.line .value { text-align: right; }
html.line .buttons { gap: 12px; flex-shrink: 0; }
html.line button { border: 0; border-radius: 0; padding: 0; line-height: 20px; }
</style>
</head>
<body>
{{end}}

{{define "foot"}}
<script nonce="{{.Nonce}}">
(function () {
  "use strict";
  var HIDE_AFTER_MS = 30000;
  function post(event, extra) {
    var message = { source: "unas-secrets", event: event };
    for (var key in extra) { message[key] = extra[key]; }
    parent.postMessage(message, "*");
  }
  function sendHeight() { post("height", { height: document.documentElement.scrollHeight }); }
  function hideValue(row) {
    clearTimeout(row.revealTimer);
    row.querySelector(".real").hidden = true;
    row.querySelector(".mask").hidden = false;
    row.querySelector('[data-action="reveal"]').hidden = false;
    row.querySelector('[data-action="hide"]').hidden = true;
    sendHeight();
  }
  function revealValue(row) {
    row.querySelector(".real").hidden = false;
    row.querySelector(".mask").hidden = true;
    row.querySelector('[data-action="reveal"]').hidden = true;
    row.querySelector('[data-action="hide"]').hidden = false;
    row.revealTimer = setTimeout(function () { hideValue(row); }, HIDE_AFTER_MS);
    sendHeight();
  }
  function copyValue(button, row) {
    navigator.clipboard.writeText(row.querySelector(".real").textContent).catch(function () {
      button.textContent = "Copy failed";
    });
  }
  document.addEventListener("click", function (event) {
    var button = event.target.closest("button[data-action]");
    if (!button) { return; }
    var action = button.getAttribute("data-action");
    var row = button.closest(".value-row");
    if (action === "reveal") { revealValue(row); }
    else if (action === "hide") { hideValue(row); }
    else if (action === "copy") { copyValue(button, row); }
  });
  window.addEventListener("load", sendHeight);
  new ResizeObserver(sendHeight).observe(document.body);
  var field = document.getElementById("field");
  if (field) {
    var value = document.getElementById("value");
    var reportFilled = function () { post("filled", { filled: value.value.length > 0 }); };
    // The field is as high as a one-line field of Drive and grows with what is typed, up to its limit.
    var fit = function () { value.style.height = "auto"; value.style.height = value.scrollHeight + "px"; };
    value.addEventListener("input", reportFilled);
    // A file field tells of its file with "change".
    value.addEventListener("change", reportFilled);
    value.addEventListener("input", fit);
    fit();
    reportFilled();
    window.addEventListener("message", function (event) {
      if (event.source !== window.parent) { return; }
      var data = event.data;
      if (!data || data.source !== "unas-secrets-page" || data.event !== "save") { return; }
      if (typeof data.ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.ticket)) { return; }
      var input = document.createElement("input");
      input.type = "hidden";
      input.name = "ticket";
      input.value = data.ticket;
      field.appendChild(input);
      field.submit();
    });
  }
  var marker = document.querySelector("[data-event]");
  if (marker) { post(marker.getAttribute("data-event"), {}); }
})();
</script>
</body>
</html>
{{end}}

{{define "view"}}{{template "head" .}}
<div class="value-row">
  <span class="label">Value</span>
  <span class="value"><span class="mask">••••••••</span><code class="real" hidden>{{.Value}}</code></span>
  <span class="buttons">
    <button type="button" data-action="reveal">Reveal</button>
    <button type="button" data-action="hide" hidden>Hide</button>
    <button type="button" data-action="copy">Copy</button>
  </span>
</div>
{{template "foot" .}}{{end}}

{{define "edit"}}{{template "head" .}}
<form id="field" method="post" action="frame/save">
<input type="hidden" name="theme" value="{{.Theme}}">
<label class="label" for="value">Value*</label>
<textarea id="value" name="value" rows="1" aria-label="Value">{{.Value}}</textarea>
{{if .Error}}<p class="error" role="alert" data-event="refused">{{.Error}}</p>{{end}}
</form>
{{template "foot" .}}{{end}}

{{define "restore"}}{{template "head" .}}
<form id="field" method="post" action="frame/save" enctype="multipart/form-data">
<input type="hidden" name="theme" value="{{.Theme}}">
<label class="label" for="value">Backup file*</label>
<input id="value" name="bundle" type="file" accept="application/json,.json" aria-label="Backup file">
{{if .Error}}<p class="error" role="alert" data-event="refused">{{.Error}}</p>{{end}}
</form>
{{template "foot" .}}{{end}}

{{define "saved"}}{{template "head" .}}
<p class="message" data-event="saved">Saved.</p>
{{template "foot" .}}{{end}}

{{define "message"}}{{template "head" .}}
<p class="message">{{.Message}}</p>
{{template "foot" .}}{{end}}
`
