// Tests of pages/secrets/SecretsBrowser.js, pages/secrets/BrowserState.js, pages/secrets/SecretDetails.js,
// pages/secrets/SidePanels.js, pages/secrets/SecretTable.js, pages/secrets/FrameSession.js and
// pages/secrets/ValueFrame.js: the selection and its panel, the view of a value, the panel that creates or
// edits a secret (its enabled state, the save sequence, refused, saved, cancel), what the frame says back,
// and the time a view frame stays.
// Usage: see tests/stand-ins.js.
"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer } = require("../../stand-ins.js");
const { ok, refused, running, openSecrets, message, one, find, text, link, within, press, type, rowOf, frames, TICKET, BASE } = require("./secrets-stand-ins.js");

const TAKEN = "A secret with this name already exists.";
const HINT = "Use \"/\" to group names, for example k8s/app/token.";

// Returns the text drawn right of the menu.
function pageText(renderer) {
  return text(renderer.root.findByType("article"));
}

// Checks or unchecks the row of a secret with this name.
async function check(renderer, name) {
  await TestRenderer.act(async () => { one(renderer, "input", "Select " + name).props.onChange(); });
  await TestRenderer.act(async () => {});
}

// Returns the calls the page made to change the vault, as "METHOD path body".
function changes(server) {
  return server.sent.map((call) => call.method + " " + call.path + " " + JSON.stringify(call.body));
}

// Returns the calls the page made to read the list of the vault.
function listCalls(server) {
  return server.sent.filter((call) => call.path === "list").length;
}

// Returns the message a frame gives the page, from the frame of this page, which says unas-secrets.
function fromFrame(frameWindow, data) {
  return { source: frameWindow, data: { source: "unas-secrets", ...data } };
}

// Returns the field of the name of the panel, as the field of Drive draws it.
function nameField(renderer) {
  return renderer.root.findAll((node) => node.type === "input" && node.props["aria-invalid"] !== undefined)[0];
}

// Returns the field of the name of the panel as the page gives it to Drive: its properties.
function nameInput(renderer) {
  const found = renderer.root.findAll((node) => typeof node.type !== "string" && node.props.label === "Name*");
  if (found.length !== 1) throw new Error("expected one name field, found " + found.length);
  return found[0];
}

// Returns the button of the panel that acts: Create or Save, the last primary button of the page. While it
// saves, its text is the loading indicator, so it is found by its variant, not its text.
function panelButton(renderer, label) {
  if (label === "Cancel") return one(renderer, "button", "Cancel");
  const primary = renderer.root.findAll((node) => node.type === "button" && node.props["data-variant"] === "primary");
  if (!primary.length) throw new Error("expected the panel button " + label + ", found none");
  return primary[primary.length - 1];
}

// Returns the title of the side panel when it is the panel of a secret editor, or nothing.
function headerOf(renderer) {
  return renderer.root.findAll((node) => node.type === "h2").map(text).find((title) => title === "Create Secret" || title === "Edit Secret") || "";
}

test("with nothing checked the side panel is the count of the vault", async () => {
  const { renderer } = await openSecrets("/secrets");
  assert.ok(pageText(renderer).includes("Secrets 3"), pageText(renderer));
});

test("one secret checked: its name, its version, its versions, and the actions of the secret", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  const panel = text(renderer.root.findAll((node) => node.props["data-side"] === "panel" && typeof node.type === "string")[0]);
  assert.ok(panel.includes("Name db"), panel);
  assert.ok(panel.includes("Version 1"), panel);
  assert.ok(panel.includes("Versions Version 1"), panel);
  assert.ok(panel.includes("Show value Edit Delete Secret"), panel);
  assert.deepEqual(server.sent.filter((call) => call.path === "tickets" || call.path === "delete"), []);
});

test("several rows checked: their number, and Delete Selected", async () => {
  const { renderer } = await openSecrets("/secrets");
  await check(renderer, "db");
  await check(renderer, "web");
  assert.ok(pageText(renderer).includes("2 Rows Checked"), pageText(renderer));
  assert.ok(pageText(renderer).includes("Secrets 2 Delete Selected"), pageText(renderer));
});

test("Copy Name from the menu of a row copies the name, and nothing else", async () => {
  const { renderer, copied } = await openSecrets("/secrets");
  await press(within(rowOf(renderer, "db"), "button", "Copy Name"));
  assert.deepEqual(copied, ["db"]);
});

test("Show value asks for a ticket with the name in the body, and shows a frame with no name in its address", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Show value"));
  assert.deepEqual(changes(server).filter((change) => change.includes("tickets")), ["POST tickets {\"action\":\"view\",\"name\":\"db\"}"]);
  const [frame] = frames(renderer);
  assert.equal(frame.src, BASE + "frame?ticket=" + TICKET + "&theme=light");
  assert.equal(frame.sandbox, "allow-scripts allow-forms");
  assert.equal(frame.allow, "clipboard-write");
  assert.equal(frame.referrerPolicy, "no-referrer");
  assert.equal(frame.title, "Secret values");
  assert.equal(server.asked.some((address) => address.includes("db")), false);
});

test("a view the service refuses shows its message, and no frame", async () => {
  const { renderer } = await openSecrets("/secrets", running({ "POST tickets": refused(429, "too many tickets, wait a minute") }));
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Show value"));
  assert.ok(pageText(renderer).includes("Not done: too many tickets, wait a minute"));
  assert.equal(frames(renderer).length, 0);
});

test("a view frame is dropped when another row is checked", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Show value"));
  assert.equal(frames(renderer).length, 1);
  await press(rowOf(renderer, "web"));
  assert.equal(frames(renderer).length, 0);
});

test("a view frame is dropped when the checked row is unchecked, and the panel shows the count", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Show value"));
  await check(renderer, "db");
  assert.equal(frames(renderer).length, 0);
  assert.ok(pageText(renderer).includes("Secrets 3"), pageText(renderer));
});

test("a view frame is dropped 60 seconds after it was shown, and not before", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer } = await openSecrets("/secrets");
    await press(rowOf(renderer, "db"));
    await press(one(renderer, "button", "Show value"));
    await TestRenderer.act(async () => { mock.timers.tick(59999); });
    assert.equal(frames(renderer).length, 1);
    await TestRenderer.act(async () => { mock.timers.tick(1); });
    assert.equal(frames(renderer).length, 0);
    assert.equal(find(renderer, "button", "Show value").length, 1);
  } finally {
    mock.timers.reset();
  }
});

test("a message counts only from the frame of the page, and only when it says unas-secrets", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Show value"));
  await message({ source: {}, data: { source: "unas-secrets", event: "saved" } });
  await message({ source: frameWindow, data: { source: "other", event: "saved" } });
  assert.equal(frames(renderer).length, 1);
});

test("the height the frame asks for is kept, clamped to 48 to 600 pixels", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Show value"));
  for (const [asked, drawn] of [[1000, "600px"], [10, "48px"], [250.4, "250px"], ["tall", "250px"]]) {
    await message(fromFrame(frameWindow, { event: "height", height: asked }));
    assert.equal(frames(renderer)[0].style.height, drawn, String(asked));
  }
});

test("The button Create Secret opens the panel Create Secret, with an empty value field asked by a compose ticket that names nothing", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  assert.equal(headerOf(renderer), "Create Secret");
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"compose\"}"]);
  assert.equal(frames(renderer)[0]["data-mode"], "compose");
  assert.equal(one(renderer, "button", "Create").props.disabled, true);
  assert.ok(pageText(renderer).includes(HINT), pageText(renderer));
});

test("Create is pale until the name is valid and not taken, and the frame says it holds a value", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  const cases = [["", false], ["db", true], ["-bad", true], ["a//b", true], ["new-one", false], ["new-one", true], ["k8s/app/token", true]];
  for (const [name, filled] of cases) {
    await type(nameField(renderer), name);
    await message(fromFrame(frameWindow, { event: "filled", filled }));
    const valid = name !== "" && name !== "db" && name !== "-bad" && name !== "a//b";
    assert.equal(panelButton(renderer, "Create").props.disabled, !(valid && filled), name + " filled " + filled);
  }
});

test("a name that exists is refused with its sentence, and a valid name shows the hint", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "db");
  assert.ok(pageText(renderer).includes(TAKEN), pageText(renderer));
  await type(nameField(renderer), "new-one");
  assert.ok(pageText(renderer).includes(HINT));
  assert.equal(pageText(renderer).includes(TAKEN), false);
});

test("Create sends a save ticket with the name and mustBeNew, and posts the ticket to the frame alone", async () => {
  const { renderer, server, frameWindow, posted } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "new-one");
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  await press(panelButton(renderer, "Create"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"save\",\"name\":\"new-one\",\"mustBeNew\":true}"]);
  assert.deepEqual(posted, [{ message: { source: "unas-secrets-page", event: "save", ticket: TICKET }, target: "*" }]);
  assert.equal(JSON.stringify(posted).includes("new-one"), false);
  assert.ok(renderer.root.findAll((node) => node.type === "progress").length >= 1, "Create shows the loading state while saving");
});

test("a refused save enables Create again and keeps the panel open", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "new-one");
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  await press(panelButton(renderer, "Create"));
  assert.equal(panelButton(renderer, "Create").props.disabled, true);
  await message(fromFrame(frameWindow, { event: "refused" }));
  assert.equal(panelButton(renderer, "Create").props.disabled, false);
  assert.equal(headerOf(renderer), "Create Secret");
});

test("a saved secret closes the panel, reads the list again, and checks the new secret", async () => {
  const { renderer, frameWindow, server } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "new-one");
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  await press(panelButton(renderer, "Create"));
  const before = listCalls(server);
  await message(fromFrame(frameWindow, { event: "saved" }));
  assert.equal(headerOf(renderer), "");
  assert.equal(frames(renderer).length, 0);
  assert.equal(listCalls(server), before + 1);
  assert.ok(pageText(renderer).includes("The secret is saved."), pageText(renderer));
  assert.ok(renderer.root.findAll((node) => node.type === "h2" && text(node) === "new-one").length >= 1);
});

test("Cancel closes the panel and drops its value field, and asks for nothing more", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  const asked = server.sent.length;
  await press(panelButton(renderer, "Cancel"));
  assert.equal(headerOf(renderer), "");
  assert.equal(frames(renderer).length, 0);
  assert.equal(server.sent.length, asked);
});

test("Edit opens the panel Edit Secret: the name is read-only, the value field holds the value, and Save waits for a filled field", async () => {
  const { renderer, server, frameWindow } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Edit"));
  assert.equal(headerOf(renderer), "Edit Secret");
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"edit\",\"name\":\"db\"}"]);
  assert.equal(frames(renderer)[0]["data-mode"], "edit");
  assert.equal(nameInput(renderer).props.isDisabled, true);
  assert.equal(nameInput(renderer).props.value, "db");
  assert.equal(panelButton(renderer, "Save").props.disabled, true);
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  assert.equal(panelButton(renderer, "Save").props.disabled, false);
  await press(panelButton(renderer, "Save"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"save\",\"name\":\"db\",\"mustBeNew\":false}"]);
  await message(fromFrame(frameWindow, { event: "saved" }));
  assert.equal(headerOf(renderer), "");
});

test("Cancel of an edit closes the panel with no save", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Edit"));
  await press(panelButton(renderer, "Cancel"));
  assert.equal(headerOf(renderer), "");
  assert.equal(server.sent.some((call) => call.path === "tickets" && call.body.action === "save"), false);
});

test("messages from anything but the frame of the page never enable Create or close the panel", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "new-one");
  await message({ source: {}, data: { source: "unas-secrets", event: "filled", filled: true } });
  await message({ source: frameWindow, data: { source: "other", event: "filled", filled: true } });
  assert.equal(panelButton(renderer, "Create").props.disabled, true);
  await message({ source: {}, data: { source: "unas-secrets", event: "saved" } });
  assert.equal(headerOf(renderer), "Create Secret");
});

test("a name with slashes is sent in the body of the ticket and the save, and never in an address", async () => {
  const { renderer, server, frameWindow, posted } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "k8s/truc/machin");
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  await press(panelButton(renderer, "Create"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"save\",\"name\":\"k8s/truc/machin\",\"mustBeNew\":true}"]);
  assert.equal(server.asked.some((address) => address.includes("k8s") || address.includes("truc")), false);
  assert.equal(JSON.stringify(posted).includes("truc"), false);
  assert.equal(frames(renderer)[0].src.includes("k8s"), false);
});
