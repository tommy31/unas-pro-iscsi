package main

// framePages are the templates of the view, edit, saved and message frames.
// The script and the style carry the nonce of their response; no value is ever
// placed inside the script, and the values in the markup are escaped by html/template.
const framePages = `
{{define "head"}}<!DOCTYPE html>
<html lang="en" data-theme="{{.Theme}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="{{.Nonce}}">
:root { --bg: #fff; --fg: #212327; --muted: #6b7077; --line: #dfe2e6; --accent: #006fff; --danger: #c62828; }
[data-theme="dark"] { --bg: #1c1e21; --fg: #f4f5f6; --muted: #9aa0a6; --line: #3a3d42; --accent: #4797ff; --danger: #ff7b72; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--fg); }
body { padding: 10px; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.path { font-weight: 600; margin-bottom: 8px; word-break: break-all; }
.muted, .message { color: var(--muted); }
.error { color: var(--danger); margin: 0 0 8px; }
.row { display: flex; flex-wrap: wrap; gap: 6px; align-items: flex-start; padding: 6px 0; border-bottom: 1px solid var(--line); }
.key { flex: 0 0 100%; font-weight: 600; word-break: break-all; }
.value { flex: 1 1 auto; min-width: 0; font-family: ui-monospace, Menlo, Consolas, monospace; word-break: break-all; }
.buttons { display: flex; gap: 4px; }
.row input, .row textarea { flex: 1 1 100%; }
.row button[data-action="remove"] { flex: 0 0 auto; }
button { font: inherit; color: var(--accent); background: none; border: 1px solid var(--line); border-radius: 4px; padding: 2px 8px; cursor: pointer; }
button[type="submit"] { background: var(--accent); border-color: var(--accent); color: #fff; }
input, textarea { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 4px 6px; }
textarea { font-family: ui-monospace, Menlo, Consolas, monospace; resize: vertical; }
.actions { display: flex; gap: 6px; margin-top: 10px; }
.spacer { flex: 1 1 auto; }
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
  function control(row, action) { return row.querySelector('[data-action="' + action + '"]'); }
  function hideValue(row) {
    clearTimeout(row.revealTimer);
    row.querySelector(".real").hidden = true;
    row.querySelector(".mask").hidden = false;
    control(row, "reveal").hidden = false;
    control(row, "hide").hidden = true;
    sendHeight();
  }
  function revealValue(row) {
    row.querySelector(".real").hidden = false;
    row.querySelector(".mask").hidden = true;
    control(row, "reveal").hidden = true;
    control(row, "hide").hidden = false;
    row.revealTimer = setTimeout(function () { hideValue(row); }, HIDE_AFTER_MS);
    sendHeight();
  }
  function copyValue(button, row) {
    navigator.clipboard.writeText(row.querySelector(".real").textContent).catch(function () {
      button.textContent = "Copy failed";
    });
  }
  function addRow() {
    var template = document.getElementById("row-template");
    document.getElementById("rows").appendChild(template.content.cloneNode(true));
    sendHeight();
  }
  document.addEventListener("click", function (event) {
    var button = event.target.closest("button[data-action]");
    if (!button) { return; }
    var action = button.getAttribute("data-action");
    var row = button.closest(".row");
    if (action === "reveal") { revealValue(row); }
    else if (action === "hide") { hideValue(row); }
    else if (action === "copy") { copyValue(button, row); }
    else if (action === "add") { addRow(); }
    else if (action === "remove") { row.remove(); sendHeight(); }
    else if (action === "cancel") { post("cancelled", {}); }
  });
  window.addEventListener("load", sendHeight);
  new ResizeObserver(sendHeight).observe(document.body);
  var marker = document.querySelector("[data-event]");
  if (marker) { post(marker.getAttribute("data-event"), {}); }
})();
</script>
</body>
</html>
{{end}}

{{define "view"}}{{template "head" .}}
<div class="path">{{.Path}}</div>
{{range .Rows}}<div class="row">
  <span class="key">{{.Key}}</span>
  <span class="value"><span class="mask">••••••••</span><code class="real" hidden>{{.Value}}</code></span>
  <span class="buttons">
    <button type="button" data-action="reveal">Reveal</button>
    <button type="button" data-action="hide" hidden>Hide</button>
    <button type="button" data-action="copy">Copy</button>
  </span>
</div>
{{else}}<p class="muted">This secret has no key.</p>
{{end}}{{template "foot" .}}{{end}}

{{define "edit"}}{{template "head" .}}
<form method="post" action="frame">
<input type="hidden" name="ticket" value="{{.Ticket}}">
<input type="hidden" name="theme" value="{{.Theme}}">
<div class="path">{{.Path}}</div>
{{if .Error}}<p class="error" role="alert">{{.Error}}</p>{{end}}
<div id="rows">{{range .Rows}}
<div class="row">
  <input name="key" value="{{.Key}}" placeholder="key" maxlength="64" aria-label="Key">
  <textarea name="value" rows="3" aria-label="Value">{{.Value}}</textarea>
  <button type="button" data-action="remove">Remove</button>
</div>{{end}}
</div>
<template id="row-template">
<div class="row">
  <input name="key" placeholder="key" maxlength="64" aria-label="Key">
  <textarea name="value" rows="3" aria-label="Value"></textarea>
  <button type="button" data-action="remove">Remove</button>
</div>
</template>
<div class="actions">
  <button type="button" data-action="add">Add Key</button>
  <span class="spacer"></span>
  <button type="button" data-action="cancel">Cancel</button>
  <button type="submit">Save</button>
</div>
</form>
{{template "foot" .}}{{end}}

{{define "saved"}}{{template "head" .}}
<p class="message" data-event="saved">Saved.</p>
{{template "foot" .}}{{end}}

{{define "message"}}{{template "head" .}}
<p class="message">{{.Message}}</p>
{{template "foot" .}}{{end}}
`
