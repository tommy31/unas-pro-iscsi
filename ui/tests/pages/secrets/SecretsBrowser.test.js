// Tests of pages/secrets/SecretsBrowser.js, pages/secrets/BrowserState.js, pages/secrets/SecretDetails.js,
// pages/secrets/SecretEditor.js, pages/secrets/SecretTable.js, pages/secrets/FrameSession.js and
// pages/secrets/ValueFrame.js: the row that opens the side panel of its secret, the view of a value, the
// editor that creates or edits a secret (its enabled state, the save sequence, refused, saved, cancel), what
// the frame says back, and the time a view frame stays.
// Usage: see tests/stand-ins.js.
"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert/strict");
const { TestRenderer } = require("../../stand-ins.js");
const { refused, running, openSecrets, message, one, find, text, link, press, type, rowOf, panel, panelTitle, frames, TICKET, BASE } = require("./secrets-stand-ins.js");

const TAKEN = "A secret with this name already exists.";
const HINT = "Use \"/\" to group names, for example k8s/app/token.";

// Returns the text drawn right of the menu.
function pageText(renderer) {
  return text(renderer.root.findByType("article"));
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

// Returns the names the page gives the table of Drive as the rows to mark.
function marked(renderer) {
  return renderer.root.findAll((node) => typeof node.type !== "string" && node.props.idField === "name")[0].props.selectedIds;
}

// Returns the field of the name of the editor, as the field of Drive draws it.
function nameField(renderer) {
  return renderer.root.findAll((node) => node.type === "input" && node.props["aria-invalid"] !== undefined)[0];
}

// Returns the field of the name of the editor as the page gives it to Drive: its properties.
function nameInput(renderer) {
  const found = renderer.root.findAll((node) => typeof node.type !== "string" && node.props.label === "Name*");
  if (found.length !== 1) throw new Error("expected one name field, found " + found.length);
  return found[0];
}

// Returns a button of the footer of the editor: "Cancel", or the one that acts, Create or Save. While it
// saves, the text of that one is the loading indicator, so it is found by its variant, not its text.
function footerButton(renderer, label) {
  const footer = panel(renderer).findByType("footer");
  const variant = label === "Cancel" ? "tertiary" : "primary";
  const found = footer.findAll((node) => node.type === "button" && node.props["data-variant"] === variant);
  if (found.length !== 1) throw new Error("expected one " + variant + " button in the footer, found " + found.length);
  return found[0];
}

test("a row opens the side panel of its secret: its lines, its versions and its actions, and the row is marked", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  assert.deepEqual(marked(renderer), []);
  await press(rowOf(renderer, "db"));
  assert.equal(panelTitle(renderer), "db");
  const shown = text(panel(renderer));
  assert.ok(shown.includes("Name db"), shown);
  assert.ok(shown.includes("Version 1 Created"), shown);
  assert.ok(shown.includes("Value Show Edit"), shown);
  assert.ok(shown.includes("Versions Version 1"), shown);
  assert.ok(shown.endsWith("Delete Secret"), shown);
  assert.deepEqual(marked(renderer), ["db"]);
  assert.deepEqual(changes(server).filter((change) => /tickets|delete/.test(change)), []);
});

test("another row replaces the secret of the panel, and the cross closes the panel and unmarks the row", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(rowOf(renderer, "web"));
  assert.equal(panelTitle(renderer), "web");
  assert.deepEqual(marked(renderer), ["web"]);
  await press(one(renderer, "button", "Close"));
  assert.equal(panel(renderer), null);
  assert.deepEqual(marked(renderer), []);
});

test("the copy button of the panel copies the name, and nothing else", async () => {
  const { renderer, copied } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Copy Name"));
  assert.deepEqual(copied, ["db"]);
});

test("a secret the API does not describe says why in its panel", async () => {
  const { renderer } = await openSecrets("/secrets", running({ "POST describe": refused(404, "the secret does not exist") }));
  await press(rowOf(renderer, "db"));
  assert.ok(text(panel(renderer)).includes("The secret is not read: the secret does not exist"), text(panel(renderer)));
});

test("Show asks for a ticket with the name in the body, and shows a frame with no name in its address in the place of the link", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Show"));
  assert.deepEqual(changes(server).filter((change) => change.includes("tickets")), ["POST tickets {\"action\":\"view\",\"name\":\"db\"}"]);
  const [frame] = frames(renderer);
  assert.equal(frame.src, BASE + "frame?ticket=" + TICKET + "&theme=light");
  assert.equal(frame.sandbox, "allow-scripts allow-forms");
  assert.equal(frame.allow, "clipboard-write");
  assert.equal(frame.referrerPolicy, "no-referrer");
  assert.equal(frame.title, "Secret values");
  assert.equal(frame.style.height, "20px");
  assert.equal(server.asked.some((address) => address.includes("db")), false);
  assert.equal(find(renderer, "a", "Show").length, 0);
});

test("a view the service refuses shows its message, and no frame", async () => {
  const { renderer } = await openSecrets("/secrets", running({ "POST tickets": refused(429, "too many tickets, wait a minute") }));
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Show"));
  assert.ok(pageText(renderer).includes("Not done: too many tickets, wait a minute"));
  assert.equal(frames(renderer).length, 0);
});

test("a view frame is dropped when another row is opened", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Show"));
  assert.equal(frames(renderer).length, 1);
  await press(rowOf(renderer, "web"));
  assert.equal(frames(renderer).length, 0);
  assert.equal(find(renderer, "a", "Show").length, 1);
});

test("a view frame is dropped when the panel is closed", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Show"));
  await press(one(renderer, "button", "Close"));
  assert.equal(frames(renderer).length, 0);
  await press(rowOf(renderer, "db"));
  assert.equal(frames(renderer).length, 0);
});

test("a view frame is dropped 60 seconds after it was shown, and not before", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { renderer } = await openSecrets("/secrets");
    await press(rowOf(renderer, "db"));
    await press(link(renderer, "Show"));
    await TestRenderer.act(async () => { mock.timers.tick(59999); });
    assert.equal(frames(renderer).length, 1);
    await TestRenderer.act(async () => { mock.timers.tick(1); });
    assert.equal(frames(renderer).length, 0);
    assert.equal(find(renderer, "a", "Show").length, 1);
  } finally {
    mock.timers.reset();
  }
});

test("a message counts only from the frame of the page, and only when it says unas-secrets", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Show"));
  await message({ source: {}, data: { source: "unas-secrets", event: "saved" } });
  await message({ source: frameWindow, data: { source: "other", event: "saved" } });
  assert.equal(frames(renderer).length, 1);
});

test("the height the frame asks for is kept, clamped to 20 to 600 pixels", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Show"));
  for (const [asked, drawn] of [[1000, "600px"], [10, "20px"], [250.4, "250px"], ["tall", "250px"]]) {
    await message(fromFrame(frameWindow, { event: "height", height: asked }));
    assert.equal(frames(renderer)[0].style.height, drawn, String(asked));
  }
});

test("Create Secret opens the editor in the side panel, with an empty value field asked by a compose ticket that names nothing", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  assert.equal(panelTitle(renderer), "Create Secret");
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"compose\"}"]);
  assert.equal(frames(renderer)[0]["data-mode"], "compose");
  assert.equal(frames(renderer)[0].style.height, "52px");
  assert.equal(footerButton(renderer, "Create").props.disabled, true);
  assert.equal(text(footerButton(renderer, "Create")), "Create");
  assert.ok(pageText(renderer).includes(HINT), pageText(renderer));
});

test("Create Secret, pressed while a secret is open, leaves that secret: its row is not marked any more", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(one(renderer, "button", "Create Secret"));
  assert.equal(panelTitle(renderer), "Create Secret");
  assert.deepEqual(marked(renderer), []);
});

test("Create is pale until the name is valid and not taken, and the frame says it holds a value", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  const cases = [["", false], ["db", true], ["-bad", true], ["a//b", true], ["new-one", false], ["new-one", true], ["k8s/app/token", true]];
  for (const [name, filled] of cases) {
    await type(nameField(renderer), name);
    await message(fromFrame(frameWindow, { event: "filled", filled }));
    const valid = name !== "" && name !== "db" && name !== "-bad" && name !== "a//b";
    assert.equal(footerButton(renderer, "Create").props.disabled, !(valid && filled), name + " filled " + filled);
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
  await press(footerButton(renderer, "Create"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"save\",\"name\":\"new-one\",\"mustBeNew\":true}"]);
  assert.deepEqual(posted, [{ message: { source: "unas-secrets-page", event: "save", ticket: TICKET }, target: "*" }]);
  assert.equal(JSON.stringify(posted).includes("new-one"), false);
  assert.equal(footerButton(renderer, "Create").findAll((node) => node.type === "progress").length, 1, "Create shows the loading state while saving");
  assert.equal(footerButton(renderer, "Cancel").props.disabled, true);
});

test("a refused save enables Create again and keeps the editor open", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "new-one");
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  await press(footerButton(renderer, "Create"));
  assert.equal(footerButton(renderer, "Create").props.disabled, true);
  await message(fromFrame(frameWindow, { event: "refused" }));
  assert.equal(footerButton(renderer, "Create").props.disabled, false);
  assert.equal(panelTitle(renderer), "Create Secret");
});

test("a created secret closes the side panel, says so and reads the list again", async () => {
  const { renderer, frameWindow, server } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "new-one");
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  await press(footerButton(renderer, "Create"));
  const before = listCalls(server);
  await message(fromFrame(frameWindow, { event: "saved" }));
  assert.equal(panel(renderer), null);
  assert.equal(frames(renderer).length, 0);
  assert.equal(listCalls(server), before + 1);
  assert.ok(pageText(renderer).includes("The secret is saved."), pageText(renderer));
});

test("Cancel closes the editor and drops its value field, and asks for nothing more", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  const asked = server.sent.length;
  await press(footerButton(renderer, "Cancel"));
  assert.equal(panel(renderer), null);
  assert.equal(frames(renderer).length, 0);
  assert.equal(server.sent.length, asked);
});

test("the cross of the editor closes the side panel and drops its value field", async () => {
  const { renderer } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Edit"));
  await press(one(renderer, "button", "Close"));
  assert.equal(panel(renderer), null);
  assert.equal(frames(renderer).length, 0);
  assert.deepEqual(marked(renderer), []);
});

test("Edit opens the editor of the secret: the name is read-only, the value field holds the value, and a save comes back to the secret", async () => {
  const { renderer, server, frameWindow } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Edit"));
  assert.equal(panelTitle(renderer), "Edit Secret");
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"edit\",\"name\":\"db\"}"]);
  assert.equal(frames(renderer)[0]["data-mode"], "edit");
  assert.equal(nameInput(renderer).props.isDisabled, true);
  assert.equal(nameInput(renderer).props.value, "db");
  assert.equal(footerButton(renderer, "Save").props.disabled, true);
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  assert.equal(footerButton(renderer, "Save").props.disabled, false);
  await press(footerButton(renderer, "Save"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"save\",\"name\":\"db\",\"mustBeNew\":false}"]);
  await message(fromFrame(frameWindow, { event: "saved" }));
  assert.equal(panelTitle(renderer), "db");
  assert.equal(frames(renderer).length, 0);
});

test("Cancel of an edit comes back to the secret, with no save", async () => {
  const { renderer, server } = await openSecrets("/secrets");
  await press(rowOf(renderer, "db"));
  await press(link(renderer, "Edit"));
  await press(footerButton(renderer, "Cancel"));
  assert.equal(panelTitle(renderer), "db");
  assert.equal(frames(renderer).length, 0);
  assert.equal(server.sent.some((call) => call.path === "tickets" && call.body.action === "save"), false);
});

test("messages from anything but the frame of the page never enable Create or close the editor", async () => {
  const { renderer, frameWindow } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "new-one");
  await message({ source: {}, data: { source: "unas-secrets", event: "filled", filled: true } });
  await message({ source: frameWindow, data: { source: "other", event: "filled", filled: true } });
  assert.equal(footerButton(renderer, "Create").props.disabled, true);
  await message({ source: {}, data: { source: "unas-secrets", event: "saved" } });
  assert.equal(panelTitle(renderer), "Create Secret");
});

test("a name with slashes is sent in the body of the ticket and the save, and never in an address", async () => {
  const { renderer, server, frameWindow, posted } = await openSecrets("/secrets");
  await press(one(renderer, "button", "Create Secret"));
  await type(nameField(renderer), "k8s/truc/machin");
  await message(fromFrame(frameWindow, { event: "filled", filled: true }));
  await press(footerButton(renderer, "Create"));
  assert.deepEqual(changes(server).slice(-1), ["POST tickets {\"action\":\"save\",\"name\":\"k8s/truc/machin\",\"mustBeNew\":true}"]);
  assert.equal(server.asked.some((address) => address.includes("k8s") || address.includes("truc")), false);
  assert.equal(JSON.stringify(posted).includes("truc"), false);
  assert.equal(frames(renderer)[0].src.includes("k8s"), false);
});
