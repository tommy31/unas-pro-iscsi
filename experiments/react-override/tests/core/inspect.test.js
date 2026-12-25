// Tests of core/inspect.js: from an element of the page back to the file of the kit.
// Usage: see tests/stand-ins.js.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("../stand-ins.js");

// Returns a component as React keeps it on an element it drew: with the name Drive gave it, or none.
function fiber(elementType, parent) {
  return { elementType, return: parent || null };
}

// Returns an element of the page: its attributes, the element around it, and what React drew it from.
function element(attributes, parentNode, drawnBy) {
  const node = { parentNode: parentNode || null, getAttribute: (name) => attributes[name] || null };
  if (drawnBy) node["__reactFiber$abc123"] = drawnBy;
  return node;
}

// Returns a stand-in for the document of the browser, which keeps who listens to what.
function page() {
  const listeners = [];
  return {
    listeners,
    addEventListener: (name, listener, capture) => listeners.push({ name, listener, capture }),
    removeEventListener: (name, listener) => {
      const at = listeners.findIndex((kept) => kept.name === name && kept.listener === listener);
      if (at !== -1) listeners.splice(at, 1);
    },
    // Sends an event to those who listen, and returns what they did with it.
    send(name, event) {
      const sent = { type: name, prevented: 0, stopped: 0, preventDefault() { this.prevented++; }, stopPropagation() { this.stopped++; }, ...event };
      listeners.filter((kept) => kept.name === name).forEach((kept) => kept.listener(sent));
      return sent;
    },
  };
}

// Loads the override, opens Drive at an address, starts the inspection and returns the page.
function inspecting(pathname) {
  const { state } = load({ chunks: null });
  globalThis.document = page();
  globalThis.location = { pathname };
  const logged = [];
  console.log = (...parts) => logged.push(parts);
  state.inspect();
  return { state, document: globalThis.document, logged };
}

// A row of the card "File Services" as Drive draws it: a text in the interface kit, the row, the card.
function driveRow() {
  const Styled = (name) => ({ displayName: name });
  const card = fiber(Styled("styles__DashboardCard"), fiber(function ab() {}, fiber({ type: Styled("Dashboard__Grid") })));
  const row = fiber(Styled("FileServices__Property"), card);
  const label = fiber(Styled("FileServices__PropertyLabel"), fiber(Styled("FileServices__Property"), row));
  const section = element({}, element({ "data-uic-component": "Card" }));
  return element({}, element({ "data-uic-component": "Text" }, section), fiber("span", fiber(Styled("Text"), label)));
}

test("a click names the source files of Drive behind the element, and the file of the kit to write", () => {
  const { state, document, logged } = inspecting("/drive/dashboard");
  const sent = document.send("click", { target: driveRow() });
  assert.deepEqual(state.inspected, {
    address: "/drive/dashboard",
    components: ["Text", "FileServices__PropertyLabel", "FileServices__Property", "styles__DashboardCard", "Dashboard__Grid"],
    uic: "Text",
    kit: "",
    file: "drive/dashboard/FileServices.js",
  });
  assert.deepEqual(logged, [["unas-pro-kit: inspected", state.inspected]]);
  assert.deepEqual({ prevented: sent.prevented, stopped: sent.stopped }, { prevented: 1, stopped: 1 });
  assert.deepEqual(document.listeners, []);
});

test("an element the kit added names the file that added it", () => {
  const { state, document } = inspecting("/drive/dashboard");
  const row = element({ "data-unas-kit": "drive/dashboard/FileServices" });
  document.send("click", { target: element({}, row, fiber({ displayName: "FileServices__PropertyValue" })) });
  assert.equal(state.inspected.kit, "drive/dashboard/FileServices.js");
});

test("the folder follows the address: a screen under its own name, the root as what every page shows", () => {
  for (const [pathname, file] of [["/drive/iscsi/luns/12", "drive/iscsi/EditLunPanel.js"], ["/drive", "drive/layout/EditLunPanel.js"], ["/backup-tasks", "drive/backup-tasks/EditLunPanel.js"]]) {
    const { state, document } = inspecting(pathname);
    document.send("click", { target: element({}, null, fiber({ displayName: "EditLunPanel__Footer" })) });
    assert.equal(state.inspected.file, file);
  }
});

test("names that tell no file, and an element React did not draw, name no file to write", () => {
  const { state, document } = inspecting("/drive/dashboard");
  document.send("click", { target: element({}, null, fiber({ displayName: "styles__Wrapper" }, fiber({ displayName: "Button" }, fiber(null)))) });
  assert.deepEqual({ components: state.inspected.components, file: state.inspected.file }, { components: ["styles__Wrapper", "Button"], file: "" });
  state.inspect();
  document.send("click", { target: element({}) });
  assert.deepEqual(state.inspected, { address: "/drive/dashboard", components: [], uic: "", kit: "", file: "" });
});

test("Drive gets nothing of the click, from the press of the button to its release", () => {
  const { state, document } = inspecting("/drive/dashboard");
  for (const name of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
    const sent = document.send(name, { target: driveRow() });
    assert.deepEqual({ name, prevented: sent.prevented, stopped: sent.stopped }, { name, prevented: 1, stopped: 1 });
  }
  assert.equal(state.inspected, undefined);
  assert.deepEqual(document.listeners.map((kept) => kept.capture), [true, true, true, true, true, true]);
});

test("Escape gives up, and another key does not", () => {
  const { state, document } = inspecting("/drive/dashboard");
  document.send("keydown", { key: "a" });
  assert.equal(document.listeners.length, 6);
  document.send("keydown", { key: "Escape" });
  assert.deepEqual(document.listeners, []);
  assert.equal(document.send("click", { target: driveRow() }).prevented, 0);
  assert.equal(state.inspected, undefined);
});
