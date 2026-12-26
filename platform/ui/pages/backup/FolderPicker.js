// Piece of the backup page: the tree where the destination of a backup task is chosen.
// Addresses: /drive/lun-backups/new and /drive/lun-backups/edit/<id of the task>, in the column "Destination".
// Screen of Drive it follows: "Select Destination Folder" of /drive/backup-tasks/local/new (source files of
// Drive: SelectedSourceFolder, Tree, TreeNodeIcon).
// Draws: a box with a blue border; in it one line per shared drive, each with a square that opens it, a
// radio, its drawing and its name; under an open line, its folders, the same way, down to 4 levels; and
// "Select", pale until a line is chosen, and "Cancel".
// Drawn with: styled-components, the radio, the folder, the text and the button of Drive. The rules are
// those of the source files above: they are in the code of Drive itself, which gives none of them out.
// Reads: GET ext/backup-folders?share=&folder=, when a line opens.
// Used by: pages/backup/TaskEditor.js.
kit.define("pages/backup/FolderPicker", function (drive) {
  var React = drive.React;
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var styled = parts.styled;
  var DEPTH = 4;

  // Returns the rule that reads a colour of the theme of Drive.
  function token(name) {
    return function (props) { return props.theme.designToken(name); };
  }

  var Root = styled.div.withConfig({ displayName: "UnasKitFolderPicker__Root" })(
    ["display:flex;flex-direction:column;gap:8px;padding:8px;width:100%;box-sizing:border-box;border-radius:var(--radius-small);border:1px solid ", ";"], token("color-ublue-06"));
  var Lines = styled.div.withConfig({ displayName: "UnasKitFolderPicker__Container" })(["height:fit-content;width:100%;overflow:auto;"]);
  var Line = styled.div.withConfig({ displayName: "UnasKitFolderPicker__Line" })(["display:flex;align-items:center;height:32px;"]);
  // The place of one level above a line: a vertical line that joins the lines of the same folder.
  var Indent = styled.div.withConfig({ displayName: "UnasKitFolderPicker__Indent" })(
    ["position:relative;flex-shrink:0;width:32px;height:32px;&::before{content:'';position:absolute;left:15.5px;top:0;width:1px;height:100%;background-color:", ";}"],
    token("color-neutral-03"));
  var Toggle = styled.div.withConfig({ displayName: "UnasKitFolderPicker__Toggle" })(
    ["display:flex;align-items:center;justify-content:center;flex-shrink:0;width:32px;height:32px;cursor:pointer;" +
      "> span{display:flex;align-items:center;justify-content:center;width:16px;height:16px;box-sizing:border-box;border-radius:4px;font-size:14px;line-height:1;color:var(--color-neutral-08);border:1px solid ", ";}"],
    token("color-neutral-03"));
  var Item = styled.label.withConfig({ displayName: "UnasKitFolderPicker__ItemWrapper" })(
    ["display:flex;align-items:center;gap:4px;width:100%;height:32px;min-width:0;cursor:pointer;border-bottom:1px solid ", ";"], token("color-neutral-03"));
  var Buttons = styled.div.withConfig({ displayName: "UnasKitFolderPicker__ButtonWrapper" })(["display:flex;justify-content:flex-start;gap:8px;"]);
  var DriveGlyph = styled.span.withConfig({ displayName: "UnasKitFolderPicker__DriveIcon" })(["display:flex;flex-shrink:0;margin-right:4px;color:", ";"], token("color-ublue-05"));

  // Draws a shared drive, as the tree of Drive does: a drive with the sign of sharing.
  function ShareIcon() {
    return create(DriveGlyph, null, create("svg", { width: "20", height: "20", viewBox: "0 0 20 20", fill: "none", "aria-hidden": true },
      create("rect", { x: "4.5", y: "2.5", width: "11", height: "15", rx: "1.5", stroke: "currentColor" }),
      create("path", { d: "M8 8.5l4-2M8 9.5l4 2", stroke: "currentColor" }),
      create("circle", { cx: "8", cy: "9", r: "1", fill: "currentColor" }),
      create("circle", { cx: "12", cy: "6.5", r: "1", fill: "currentColor" }),
      create("circle", { cx: "12", cy: "11.5", r: "1", fill: "currentColor" }),
      create("path", { d: "M7 15h6", stroke: "currentColor", strokeLinecap: "round" })));
  }

  // Returns the name a place has in the tree: its shared drive, then its folder.
  function keyOf(share, folder) {
    return share + (folder ? "/" + folder : "");
  }

  // Draws the tree: { shares: [name], share, folder, onSelect(share, folder), onClose() }. share and folder
  // name the place chosen so far, share being empty when there is none.
  return function FolderPicker(props) {
    // What the open lines hold, by the name of the place: its folders, or why they are not listed.
    var held = React.useState({});
    var chosen = React.useState(props.share ? { share: props.share, folder: props.folder } : null);

    // Opens a line, which reads its folders, or closes it.
    function toggle(share, folder) {
      var key = keyOf(share, folder);
      if (held[0][key]) {
        held[1](function (old) { var next = Object.assign({}, old); delete next[key]; return next; });
        return;
      }
      // Keeps what the line holds, unless it was closed meanwhile.
      function keep(value) {
        held[1](function (old) { var next = Object.assign({}, old); if (next[key]) next[key] = value; return next; });
      }
      held[1](function (old) { var next = Object.assign({}, old); next[key] = { folders: null }; return next; });
      drive.api.read("ext/backup-folders?share=" + encodeURIComponent(share) + "&folder=" + encodeURIComponent(folder)).then(function (answer) {
        keep({ folders: answer === null ? [] : answer.folders });
      }, function (error) {
        keep({ folders: [], failed: error.message });
      });
    }

    // Draws the line of a place, then the lines of its folders when it is open.
    function lines(share, folder, level) {
      var key = keyOf(share, folder);
      var name = folder ? folder.slice(folder.lastIndexOf("/") + 1) : share;
      var open = held[0][key];
      var picked = Boolean(chosen[0]) && chosen[0].share === share && chosen[0].folder === folder;
      var indents = [];
      for (var i = 1; i < level; i++) indents.push(create(Indent, { key: i }));
      var line = create(Line, { key: key },
        indents,
        level <= DEPTH
          ? create(Toggle, { role: "button", "aria-label": (open ? "Close " : "Open ") + key, "aria-expanded": Boolean(open), onClick: function () { toggle(share, folder); } },
            create("span", null, open ? "\u2212" : "+"))
          : create(Indent, null),
        create(Item, null,
          create(parts.Radio, { id: "unas-kit-backup-folder-" + key, checked: picked, onClick: function () { chosen[1]({ share: share, folder: folder }); } }),
          folder ? create(parts.FolderIcon, { variant: "fill", size: "original" }) : create(ShareIcon, null),
          create(parts.Text, { variant: "body-primary", isTruncated: true }, name)));
      if (!open) return [line];
      if (open.folders === null) return [line, create(Line, { key: key + "|" }, indents, create(Indent, null), create(parts.Text, { variant: "body-secondary" }, "\u2026"))];
      if (open.failed) return [line, create(Line, { key: key + "|" }, indents, create(Indent, null), create(parts.Text, { size: "small", color: "destructive" }, "Not listed: " + open.failed))];
      return open.folders.reduce(function (all, child) {
        return all.concat(lines(share, folder ? folder + "/" + child : child, level + 1));
      }, [line]);
    }

    return create(Root, { "data-unas-kit": drive.id, role: "group", "aria-label": "Destination folders" },
      create(Lines, null, props.shares.reduce(function (all, share) { return all.concat(lines(share, "", 1)); }, [])),
      create(Buttons, null,
        create(parts.Button, { variant: "primary", size: "small", disabled: !chosen[0], onClick: function () { props.onSelect(chosen[0].share, chosen[0].folder); } }, "Select"),
        create(parts.Button, { variant: "tertiary", size: "small", onClick: props.onClose }, "Cancel")));
  };
});
