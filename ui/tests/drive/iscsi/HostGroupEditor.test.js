// Tests of drive/iscsi/HostGroupEditor.js: the field "CHAP Authentication" the kit adds to the editor
// of a host group, drawn with the controls of Drive.
// Usage: see tests/stand-ins.js.
"use strict";

const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { React, nas, load, render, marks } = require("../../stand-ins.js");
const { ALL, without, GroupEditor, text, press, enabled, type, choose } = require("./stand-ins.js");

const FILE = "drive/iscsi/HostGroupEditor";
const PATH = "ext/host-groups/group-1/chap";

afterEach(() => { delete globalThis.location; });

// Returns a NAS that keeps the CHAP setting of the host group, and changes it as asked.
function server(chap = { enabled: false, username: "" }, answers = {}) {
  const kept = { chap };
  const fake = nas({
    [PATH]: () => ({ status: 200, body: kept.chap }),
    ["PATCH " + PATH]: (body) => {
      if (body.secret === "refused-secret") return { status: 400, body: { err: { msg: "the secret is refused" } } };
      kept.chap = { enabled: body.enabled, username: body.username };
      return { status: 200, body: kept.chap };
    },
    ...answers,
  });
  return { ...fake, kept };
}

// Loads the override on a Drive with its iSCSI screens, and draws the editor at this address.
async function editor(fake, at = "/drive/iscsi/host-groups/group-1", modules = ALL) {
  globalThis.location = { pathname: at };
  const loaded = load({ nas: fake, modules });
  return { ...loaded, drawn: await render(React.createElement(GroupEditor)) };
}

test("the field comes after the fields of Drive, and tells that CHAP is not required", async () => {
  const fake = server();
  const { state, errors, drawn } = await editor(fake);
  assert.equal(text(drawn), "Name Target IQN CHAP AuthenticationNot Required");
  assert.deepEqual(fake.asked, ["/proxy/drive/api/v2/iscsi/" + PATH]);
  assert.deepEqual(state.files[FILE], { kind: "override", on: true, seen: 1, hits: 1, error: "" });
  assert.deepEqual(marks(drawn), [FILE]);
  assert.deepEqual(errors, []);
});

test("a host group that requires CHAP tells its user name, never a secret", async () => {
  const { drawn } = await editor(server({ enabled: true, username: "talos" }));
  assert.match(text(drawn), /CHAP AuthenticationRequired, user talos/);
});

test("a host group the NAS does not have yet gets no field", async () => {
  const fake = nas({});
  const { state, drawn } = await editor(fake, "/drive/iscsi/host-groups/new");
  assert.equal(text(drawn), "Name Target IQN");
  assert.deepEqual(fake.asked, ["/proxy/drive/api/v2/iscsi/ext/host-groups/new/chap"]);
  assert.equal(state.files[FILE].error, "");
});

test("the fields of another screen of Drive are left alone", async () => {
  const fake = server();
  const { state, drawn } = await editor(fake, "/drive/iscsi/luns");
  assert.equal(text(drawn), "Name Target IQN");
  assert.deepEqual(fake.asked, []);
  assert.equal(state.files[FILE].seen, 0);
});

test("CHAP is required with a user name and a secret, sent with the CSRF token of the session", async () => {
  const fake = server();
  const { drawn } = await editor(fake);
  await press(drawn, "Not Required");
  assert.equal(drawn.root.findByType("form").props["data-unas-kit"], "drive/iscsi/Controls");
  assert.equal(drawn.root.findAllByType("input").length, 0);
  assert.equal(enabled(drawn, "Save"), false);
  await choose(drawn, "CHAP", "on");
  assert.deepEqual(drawn.root.findAllByType("input").map((input) => input.props.type), ["text", "password"]);
  assert.equal(enabled(drawn, "Save"), false);
  await type(drawn, "User Name", "ta los");
  assert.match(text(drawn), /1 to 63 characters, without space, quote or backslash/);
  await type(drawn, "User Name", "talos");
  await type(drawn, "Secret", "short");
  assert.match(text(drawn), /12 to 32 characters, without space, quote or backslash/);
  assert.equal(enabled(drawn, "Save"), false);
  await type(drawn, "Secret", "a-long-enough-secret");
  assert.equal(enabled(drawn, "Save"), true);
  await press(drawn, "Save");
  assert.deepEqual(fake.sent, [{ method: "PATCH", path: PATH, body: { enabled: true, username: "talos", secret: "a-long-enough-secret" }, token: "token-of-the-session" }]);
  assert.equal(text(drawn), "Name Target IQN CHAP AuthenticationRequired, user talos");
});

test("a change the API refuses shows its message in the editor, which stays open", async () => {
  const { drawn, errors } = await editor(server());
  await press(drawn, "Not Required");
  await choose(drawn, "CHAP", "on");
  await type(drawn, "User Name", "talos");
  await type(drawn, "Secret", "refused-secret");
  await press(drawn, "Save");
  assert.match(text(drawn), /the secret is refused/);
  assert.equal(drawn.root.findAllByType("form").length, 1);
  assert.deepEqual(errors, []);
});

test("CHAP stops being required, and the secret is not asked for", async () => {
  const fake = server({ enabled: true, username: "talos" });
  const { drawn } = await editor(fake);
  await press(drawn, "Required, user talos");
  assert.equal(drawn.root.findAllByType("input")[0].props.value, "talos");
  await choose(drawn, "CHAP", "off");
  assert.equal(enabled(drawn, "Save"), true);
  await press(drawn, "Save");
  assert.deepEqual(fake.sent[0].body, { enabled: false, username: "", secret: "" });
  assert.match(text(drawn), /CHAP AuthenticationNot Required/);
});

test("\"Cancel\" closes the editor without a change", async () => {
  const fake = server();
  const { drawn } = await editor(fake);
  await press(drawn, "Not Required");
  await press(drawn, "Cancel");
  assert.equal(drawn.root.findAllByType("form").length, 0);
  assert.deepEqual(fake.sent, []);
});

test("a setting that cannot be read says so in place of the field", async () => {
  const { drawn, errors } = await editor(server(undefined, { [PATH]: { status: 500, body: {} } }));
  assert.equal(text(drawn), "Name Target IQN CHAP: " + PATH + " answers HTTP 500");
  assert.deepEqual(errors, []);
});

test("a control Drive no longer has keeps the field out and the editor as Drive drew it", async () => {
  const { state, drawn } = await editor(server(), undefined, without(5006));
  assert.equal(text(drawn), "Name Target IQN");
  assert.match(state.files[FILE].error, /CHAP not drawn: expected one export for the button that reads as a link, found 0/);
});
