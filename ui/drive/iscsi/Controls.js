// Screens of Drive: the iSCSI screens (/drive/iscsi/luns, /drive/iscsi/host-groups).
// Source files of Drive: InlineEditor, styles (iSCSI), CountdownDialog, and its UI kit.
// Gives the files of drive/iscsi/ the controls Drive itself uses on these screens, and two pieces
// made of them: an inline editor (title, fields, "Save" and "Cancel"), a choice in a list, and a
// button that copies a text.
// The controls are found when a panel is first drawn: Drive loads the iSCSI screens on demand.
kit.define("drive/iscsi/Controls", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var found = null;

  // Returns the controls of Drive, each one used with the properties Drive gives it on these screens.
  function parts() {
    if (found) return found;
    found = {
      // The small button of an inline editor: variant "primary" or "tertiary", size "small".
      Button: drive.named("styles__FooterButton"),
      // The button that reads as a link: isDisabled, onClick, fontSize.
      Link: drive.exportBeside("the button that reads as a link", '"data-uic-component":"ButtonInline"'),
      // The button that holds an icon alone (size "xsmall", variant "tertiary-neutral", onPress), and
      // the icon of a copy (size).
      IconButton: drive.named("ButtonIcon"),
      CopyIcon: drive.exportBeside("the icon of a copy", '"data-icon":"CopyIcon"'),
      // The inline editor: its frame, its header (onCollapse), its fields and its footer.
      Editor: drive.named("InlineEditor__InlineEditorContainer", "InlineEditor__InlineEditorFooter"),
      EditorHeader: drive.exportWhere("the header of an inline editor", function (source) {
        return source.indexOf("InlineEditor__InlineEditorHeaderContainer") !== -1;
      }, function (value) { return typeof value === "function"; }),
      EditorFields: drive.named("styles__InlineEditorContent"),
      EditorFooter: drive.named("InlineEditor__InlineEditorFooter"),
      // A row of things side by side: gap, withSpaceBetween, withMarginTop.
      Row: drive.named("styles__Flex"),
      // A text: variant "body-secondary".
      Text: drive.named("Text"),
      // A text field: full, variant "secondary", label, value, onChange, invalid, type.
      Input: drive.exportBeside("the text field", '"data-icon":"EyeOffIcon"'),
      // A list to choose from, its lines, and the line it shows as chosen.
      Selector: drive.named("Selector_Default"),
      Option: drive.named("ListBoxItem"),
      Chosen: drive.named("OptionItem_Default"),
      // A button that opens a confirmation whose own button waits a few seconds.
      // Drive holds its source file twice, once alone and once inside a large module that must not
      // be run for it: the one that names nothing else is taken.
      Countdown: drive.exportWhere("the confirmation with a countdown", function (source) {
        return source.indexOf('displayName:"CountdownDialog__TextWrapper"') !== -1 && source.split('displayName:"').length === 2;
      }, function (value) { return Boolean(value) && typeof value === "object"; }),
    };
    return found;
  }

  // Draws an inline editor as Drive draws its own: a title, the fields, the message of a refused
  // change, then "Save" and "Cancel". Properties: title, onSave, onClose, blocked (Save cannot be
  // pressed), failed (the message).
  function Editor(props) {
    var ui = parts();
    return create(ui.Editor, { "data-unas-kit": drive.id },
      create(ui.EditorHeader, { onCollapse: props.onClose }, props.title),
      create(ui.EditorFields, null, props.children, props.failed ? create(ui.Text, { variant: "body-secondary" }, props.failed) : null),
      create(ui.EditorFooter, null,
        create(ui.Button, { variant: "primary", size: "small", disabled: Boolean(props.blocked), onClick: props.onSave }, "Save"),
        create(ui.Button, { variant: "tertiary", size: "small", onClick: props.onClose }, "Cancel")));
  }

  // Draws a list to choose one of a few options from. Properties: label, value, options (id and
  // label of each), onChange (called with the id chosen).
  function Choice(props) {
    var ui = parts();
    var chosen = props.options.filter(function (option) { return option.id === props.value; })[0];
    return create.apply(null, [ui.Selector, {
      "aria-label": props.label,
      label: props.label,
      value: props.value,
      onChange: props.onChange,
      selectorValue: chosen ? create(ui.Chosen, { label: chosen.label }) : undefined,
    }].concat(props.options.map(function (option) {
      return create(ui.Option, { key: option.id, id: option.id, textValue: option.label, label: option.label });
    })));
  }

  // Draws a button that copies a text to the clipboard. Its label names what it copies ("Copy ID"),
  // then says for two seconds that it is copied ("ID Copied"). Properties: text, what.
  function Copy(props) {
    var ui = parts();
    var copied = React.useState(false);
    React.useEffect(function () {
      if (!copied[0]) return undefined;
      var timer = setTimeout(function () { copied[1](false); }, 2000);
      return function () { clearTimeout(timer); };
    }, [copied[0]]);
    return create(ui.IconButton, {
      "data-unas-kit": drive.id, "aria-label": copied[0] ? props.what + " Copied" : "Copy " + props.what,
      size: "xsmall", variant: "tertiary-neutral",
      onPress: function () {
        navigator.clipboard.writeText(props.text).then(function () { copied[1](true); }, function (error) { drive.report("text not copied", error); });
      },
    }, create(ui.CopyIcon, { size: 20 }));
  }

  // Returns what a panel keeps while it asks the API for a change: whether one is running, the
  // message of the last one refused, and "run", which asks for one and then calls "done".
  function useChange(done) {
    var busy = React.useState(false);
    var failed = React.useState("");
    function run(change) {
      busy[1](true);
      failed[1]("");
      return change().then(function (answer) {
        busy[1](false);
        done(answer);
      }, function (error) {
        busy[1](false);
        failed[1](error.message);
      });
    }
    return { busy: busy[0], failed: failed[0], run: run };
  }

  return { parts: parts, Editor: Editor, Choice: Choice, Copy: Copy, useChange: useChange };
});
