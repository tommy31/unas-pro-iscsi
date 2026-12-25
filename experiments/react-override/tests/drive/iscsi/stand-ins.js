// Stand-ins for the iSCSI screens of Drive, for the tests of drive/iscsi/: the modules that hold the
// controls of these screens, the panel of a LUN and the editor of a host group as Drive creates
// them, and ways to press and type in what is drawn.
// Usage: see tests/stand-ins.js.
"use strict";

const { React, TestRenderer, ORIGINAL, MODULES, settle } = require("../../stand-ins.js");

const create = ORIGINAL.createElement;
// Counts the runs of the large module of Drive that must never be run.
const runs = { large: 0 };

// Returns a stand-in for a styled component of Drive, which is an object and not a function, with
// the name Drive gives it: it draws a tag with what the tests read.
function named(name, tag, pick = () => ({})) {
  const component = React.forwardRef((props, ref) => create(tag, { ref, "data-unas-kit": props["data-unas-kit"], ...pick(props) }, props.children));
  component.displayName = name;
  return component;
}

// The field of Drive: a label, the input, and the message of a refused value.
const Input = (props) => create("label", null, props.label,
  create("input", { type: props.type || "text", value: props.value, onChange: props.onChange, "data-full": props.full, "data-variant": props.variant }),
  props.invalid ? create("em", null, props.invalid) : null);

// The confirmation of Drive: its button opens a dialog, whose own button asks for the change.
const Countdown = React.memo((props) => {
  const [open, setOpen] = React.useState(false);
  return create("span", null,
    create("button", { "data-color": props.buttonColor, onClick: () => setOpen(true) }, props.buttonText),
    open ? create("dialog", { "data-seconds": props.countSeconds }, props.title, " | ", props.body,
      create("button", { disabled: props.isDisabledConfirm, onClick: () => { setOpen(false); return props.onConfirm(); } }, "confirm:" + props.confirmText),
      create("button", { onClick: () => { setOpen(false); props.onCancel(); } }, "cancel")) : null);
});

// The modules of Drive that hold the controls of its iSCSI screens; the icon button and the icon of a
// copy are among the modules of tests/stand-ins.js (90103, 90113). The kit finds each one by its
// source: each holds, in a comment or in its code, what the source of the real module holds.
const ISCSI_MODULES = {
  5001: function (module) {
    // displayName:"styles__FooterButton" displayName:"styles__InlineEditorContent"
    module.exports = {
      Mu: named("styles__FooterButton", "button", (props) => ({ "data-variant": props.variant, "data-size": props.size, disabled: props.disabled, onClick: props.onClick })),
      G1: named("styles__InlineEditorContent", "div"),
    };
  },
  5002: function (module) {
    // displayName:"InlineEditor__InlineEditorContainer" displayName:"InlineEditor__InlineEditorFooter"
    // displayName:"InlineEditor__InlineEditorHeaderContainer"
    module.exports = {
      KQ: named("InlineEditor__InlineEditorContainer", "form"),
      iX: named("InlineEditor__InlineEditorFooter", "footer"),
      CQ: function (props) { return create("header", null, props.children, create("button", { onClick: props.onCollapse }, "collapse")); },
    };
  },
  5003: function (module) {
    // Another source file of Drive with a frame of the same name: displayName:"InlineEditor__InlineEditorContainer"
    module.exports = { A: named("InlineEditor__InlineEditorContainer", "aside") };
  },
  5004: function (module) {
    // displayName:"styles__Flex"
    module.exports = { so: named("styles__Flex", "span", (props) => ({ "data-gap": props.gap })) };
  },
  5005: function (module) {
    // E.displayName="Text"
    module.exports = { E: named("Text", "p", (props) => ({ "data-variant": props.variant })) };
  },
  5007: function (module) {
    // The icon of a hidden secret: "data-icon":"EyeOffIcon"
    module.exports = { A: Input };
  },
  5008: function (module) {
    // w.displayName="Selector_Default"
    const Selector = (props) => create("select", { "aria-label": props["aria-label"], value: props.value, onChange: (event) => props.onChange(event.target.value) }, props.children);
    Selector.displayName = "Selector_Default";
    // Drive gives out, next to its components, things that refuse to be read.
    module.exports = { w: Selector, M: new Proxy({}, { get() { throw new Error("Selector can not be used in this way"); } }) };
  },
  5009: function (module) {
    // v.displayName="ListBoxItem"
    const Option = (props) => create("option", { value: props.id }, props.label);
    Option.displayName = "ListBoxItem";
    module.exports = { v: Option };
  },
  5010: function (module) {
    // A component wrapped by React.memo carries its name on what it wraps: displayName="OptionItem_Default"
    const Chosen = (props) => create("i", null, props.label);
    Chosen.displayName = "OptionItem_Default";
    module.exports = { A: React.memo(Chosen) };
  },
  5011: function (module) {
    // displayName:"CountdownDialog__TextWrapper"
    module.exports = { A: Countdown };
  },
  5012: function (module) {
    // A large module of Drive that holds the same source file among others, and must not be run:
    // displayName:"CountdownDialog__TextWrapper" displayName:"Other__Thing"
    runs.large++;
    module.exports = { A: React.memo(() => null) };
  },
};

const ALL = { ...MODULES, ...ISCSI_MODULES };

// Returns the modules of Drive without these ones.
function without(...ids) {
  return Object.fromEntries(Object.entries(ALL).filter(([id]) => !ids.includes(Number(id))));
}

// The card and the list of properties Drive draws the panel of a LUN with: they have no name.
const PanelCard = (props) => create("section", { "data-collapsible": props.isCollapsible, "data-open": props.defaultIsOpen }, props.header ? create("h2", null, props.header) : null, props.children);
const PropertyList = (props) => create("ul", { "data-color": props.valueColor }, props.properties.map((property, index) =>
  create("li", { key: index }, property.label, " = ", property.value, property.extraContent || null)));
const Wrapper = named("EditLunPanel__Wrapper", "main");
const RemoveCard = named("EditLunPanel__StyledPanelCard", "section");
const HostGroups = () => null;

// Draws the panel of a LUN as Drive creates it: its settings, the cards of a LUN whose image is
// there, and the card that removes it. "plain" draws a panel that has no list of properties.
function LunPanel({ lun, missing, plain }) {
  return React.createElement(Wrapper, null,
    React.createElement(PanelCard, null, plain ? "settings" : React.createElement(PropertyList, { valueColor: "secondary", properties: [{ label: "Name", value: lun.name }] })),
    !missing && React.createElement(React.Fragment, null,
      React.createElement(PanelCard, { header: "Map LUN to Host Groups", isCollapsible: true, defaultIsOpen: true }, React.createElement(HostGroups, { lun, hostGroups: [] }))),
    React.createElement(RemoveCard, null, "Remove LUN"));
}

const Content = named("HostGroupEditor__PanelContent", "main");

// Draws the editor of a host group as Drive creates it: its fields, in one fragment.
function GroupEditor() {
  return React.createElement(Content, null, React.createElement(React.Fragment, null, create("p", null, "Name"), create("p", null, "Target IQN")));
}

// Returns the text of a drawn node, a space between the parts that Drive draws as blocks.
function textOf(node) {
  if (node === null) return "";
  if (typeof node === "string") return node;
  return (node.children || []).map(textOf).join(["section", "form", "main", "ul", "div"].includes(node.type) ? " " : "");
}

// Returns the text of what is drawn.
function text(renderer) {
  const drawn = renderer.toJSON();
  return (Array.isArray(drawn) ? drawn : [drawn]).map(textOf).join(" ");
}

// Returns the drawn buttons and links with this text.
function pressable(renderer, label) {
  return renderer.root.findAll((node) => (node.type === "button" || node.type === "a") && node.children.join("") === label);
}

// Presses the nth button or link with this text, and waits for what follows.
async function press(renderer, label, nth = 0) {
  const found = pressable(renderer, label);
  if (!found[nth] || !found[nth].props.onClick) throw new Error("nothing to press named " + label);
  await TestRenderer.act(async () => { await found[nth].props.onClick(); });
  await settle();
}

// Tells whether the button with this text can be pressed.
function enabled(renderer, label) {
  return !pressable(renderer, label)[0].props.disabled;
}

// Types in the field with this label.
async function type(renderer, label, value) {
  const [field] = renderer.root.findAll((node) => node.type === "label" && node.children[0] === label);
  await TestRenderer.act(async () => { field.findByType("input").props.onChange({ target: { value } }); });
}

// Chooses an option of the list with this label.
async function choose(renderer, label, id) {
  const [list] = renderer.root.findAll((node) => node.type === "select" && node.props["aria-label"] === label);
  await TestRenderer.act(async () => { list.props.onChange({ target: { value: id } }); });
}

module.exports = { ALL, runs, without, LunPanel, GroupEditor, text, press, enabled, type, choose };
