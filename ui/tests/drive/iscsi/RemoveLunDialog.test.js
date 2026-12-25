// Tests of drive/iscsi/RemoveLunDialog.js: the warning the kit adds to the dialog of Drive that
// removes a LUN, about the snapshots removed with it.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { React, load, render, marks } = require("../../stand-ins.js");
const { ALL, without, text } = require("./stand-ins.js");

const FILE = "drive/iscsi/RemoveLunDialog";
const WARNING = "The snapshots of this LUN and their schedule are removed with it. A removed snapshot cannot be restored.";

// The dialog of Drive, as far as the kit sees it: it draws its title and its text.
const Dialog = (props) => React.createElement("section", null, props.title, props.body);

// Draws a dialog as Drive creates it, with the title of this identifier of its translations.
function dialog(id) {
  return React.createElement(Dialog, {
    buttonColor: "danger", onConfirm: () => {}, onCancel: () => {},
    title: React.createElement("h2", { id }, "Remove"),
    body: React.createElement(React.Fragment, null, React.createElement("p", null, "The data of the LUN is lost.")),
  });
}

test("the dialog that removes a LUN warns that its snapshots go with it, after the text of Drive", async () => {
  const { state, errors } = load({ modules: ALL });
  const drawn = await render(dialog("iscsi.editLunPanel.removeLun.dialog.title"));
  assert.equal(text(drawn), "Remove The data of the LUN is lost. " + WARNING);
  assert.deepEqual(drawn.root.findAll((node) => node.type === "p" && node.props.role === "alert").map((node) => node.props["data-type"]), ["warning"]);
  assert.deepEqual(marks(drawn), [FILE]);
  assert.deepEqual(state.files[FILE], { kind: "override", on: true, seen: 1, hits: 1, error: "" });
  assert.deepEqual(errors, []);
});

test("another dialog of Drive stays as Drive created it", async () => {
  const { state } = load({ modules: ALL });
  const drawn = await render(dialog("iscsi.hostGroupEditor.remove.dialog.title"));
  assert.equal(text(drawn), "Remove The data of the LUN is lost.");
  assert.equal(state.files[FILE].seen, 0);
});

test("a Drive without its alert keeps its dialog as it is, and the file says why", async () => {
  const alerts = Object.keys(ALL).filter((id) => ALL[id].toString().includes("alert-global")).map(Number);
  const { state } = load({ modules: without(...alerts) });
  const drawn = await render(dialog("iscsi.editLunPanel.removeLun.dialog.title"));
  assert.equal(text(drawn), "Remove The data of the LUN is lost.");
  assert.deepEqual({ on: state.files[FILE].on, error: state.files[FILE].error }, { on: false, error: "override switched off: expected one export for the alert of Drive, found 0" });
});
