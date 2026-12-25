// Piece of the S3 page: the pieces of the page of the files of Drive, for an open bucket.
// Screen of Drive it follows: a shared drive, /drive/shared-drives/<drive>.
// Source files of Drive: SearchActionsSection (the buttons of the column), styles "Header" and
// Breadcrumb (the path), TableHeadRow, TableRow and the table "styles" (the rows), ListMenu (the menu
// of a row), SidePanelActionButton (the place of an action of the side panel).
// Draws: the column and a button of it, the header and the path, the lines of the table with their checkbox
// and their icon, the list of a menu and its divider, the place of an action of the side panel.
// Drawn with: styled-components and the theme of Drive, its button, its checkbox, its folder and its
// file. The rules are those of the source files above: Drive loads them with its own pages only, or
// ties them to its store, so they are written again here.
// Used by: pages/s3/BucketBrowser.js, pages/s3/ObjectTable.js, pages/s3/ItemDetails.js, pages/s3/BucketDetails.js.
kit.define("pages/s3/FilesParts", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var styled = parts.styled;

  // Returns the rule that reads a colour of the theme of Drive.
  function token(name) {
    return function (props) { return props.theme.designToken(name); };
  }

  // Returns the rule that gives a cell the width of its column.
  function width(props) {
    return props.$width;
  }

  var ColumnButton = styled(parts.Button).withConfig({ displayName: "UnasKitS3Files__StyledButton" })(["padding:0 4px;height:32px;"]);
  var Grow = styled.div.withConfig({ displayName: "UnasKitS3Files__Grow" })(["flex:1;min-width:0;> *{width:100%;}"]);
  // The column of Drive is as high as what it holds: this one fills its area, so that its last line can sit at the bottom.
  var Column = styled(parts.Sidebar).withConfig({ displayName: "UnasKitS3Files__Column" })(["min-height:100%;"]);
  var Header = styled.div.withConfig({ displayName: "UnasKitS3Files__StyledHeader" })(
    ["box-sizing:content-box;min-height:32px;padding:var(--spacing-compact-medium,12px) var(--spacing-compact-medium,12px) 4px var(--spacing-compact-medium,12px);" +
      "display:flex;justify-content:space-between;align-items:center;"]);
  var Notices = styled.div.withConfig({ displayName: "UnasKitS3Files__Notices" })(["padding:0 var(--spacing-compact-medium,12px) 4px var(--spacing-compact-medium,12px);&:empty{display:none;}"]);
  var Path = styled.div.withConfig({ displayName: "UnasKitS3Files__BreadcrumbContainer" })(
    ["width:100%;height:24px;overflow:hidden;display:flex;align-items:center;position:relative;"]);
  var PathArrow = styled(parts.icons.arrow).withConfig({ displayName: "UnasKitS3Files__StyledArrowRightIcon" })(["margin:0 4px;flex-shrink:0;color:", ";"], token("color-text-2"));
  var HeadRow = styled.div.withConfig({ displayName: "UnasKitS3Files__HeadRow" })(
    ["display:flex;height:32px;border-bottom:1px solid ", ";align-items:center;"], token("color-neutral-03"));
  var Line = styled.div.withConfig({ displayName: "UnasKitS3Files__Row" })(
    ["position:relative;display:flex;height:32px;width:100%;border-bottom:1px solid ", ";align-items:stretch;" +
      ":not(.selected):hover{background:", ";}&.selected{background:", ";}&.opens{cursor:pointer;}"],
    token("color-divider-border"), token("color-table-cell-hover"), token("color-ublue-01"));
  var Content = styled.div.withConfig({ displayName: "UnasKitS3Files__RowContentWrapper" })(
    ["width:calc(100% - 64px);min-width:0;flex-shrink:0;display:flex;align-items:center;height:100%;"]);
  var Cell = styled.div.withConfig({ displayName: "UnasKitS3Files__BaseCell" })(
    ["position:relative;min-width:0;flex:0 1 auto;display:flex;align-items:center;width:", ";height:100%;" +
      "padding:calc(var(--spacing-xxsmall,4px) / 2) 0 calc(var(--spacing-xxsmall,4px) / 2) var(--spacing-small,8px);"], width);
  var NameText = styled.div.withConfig({ displayName: "UnasKitS3Files__TableNameCellText" })(["min-width:0;max-width:100%;margin-left:var(--spacing-small,8px);"]);
  var MenuPlace = styled.div.withConfig({ displayName: "UnasKitS3Files__MenuPlace" })(["width:32px;flex-shrink:0;margin-left:auto;display:flex;align-items:center;justify-content:center;"]);
  var CheckPlace = styled.label.withConfig({ displayName: "UnasKitS3Files__CheckboxWrapper" })(
    ["width:32px;flex-shrink:0;height:32px;display:flex;align-items:center;justify-content:center;cursor:pointer;" +
      "&:hover{.inputClassName{border-color:", ";}}"], token("color-ublue-06"));
  var CheckBox = styled(parts.Checkbox).withConfig({ displayName: "UnasKitS3Files__StyledCheckbox" })(
    ["margin-left:10px;position:relative;pointer-events:none;[class*='inputBox-labeled']{margin-top:0;}"]);
  var FolderIcon = styled(parts.FolderIcon).withConfig({ displayName: "UnasKitS3Files__StyledFolderIcon" })(["color:", ";flex-shrink:0;"], token("color-ublue-05"));
  var FileIcon = styled(parts.icons.file).withConfig({ displayName: "UnasKitS3Files__StyledFileIcon" })(["color:", ";flex-shrink:0;"], token("color-text-3"));
  var Menu = styled.div.withConfig({ displayName: "UnasKitS3Files__ListMenuContainer" })(["display:flex;flex-direction:column;min-width:160px;"]);
  var Divider = styled.div.withConfig({ displayName: "UnasKitS3Files__ListMenuDivider" })(["width:100%;margin:2.5px 0;border-top:1px solid ", ";"], token("color-neutral-03"));
  // Drive shows the side panel beside the content on a wide window only: on a narrower one, a menu opens it.
  var OnNarrow = styled.div.withConfig({ displayName: "UnasKitS3Files__DetailsWrapper" })(
    ["display:flex;flex-direction:column;", ""], function (props) { return props.theme.viewportMinWidth("extraLargeScreen", "display:none;"); });
  var ActionPlace = styled.div.withConfig({ displayName: "UnasKitS3Files__ActionContainer" })(
    ["width:100%;padding-top:var(--spacing-small,8px);padding-bottom:var(--spacing-small,8px);border-top:1px solid ", ";"], token("color-neutral-03"));
  var Value = styled.span.withConfig({ displayName: "UnasKitS3Files__Value" })(["display:inline-flex;align-items:center;justify-content:flex-end;gap:4px;min-width:0;word-break:break-all;"]);

  // Draws the checkbox of a line: { id, label, checked, mixed, onChange }. A press on it is not a press on its line.
  function Check(props) {
    return create(CheckPlace, { onClick: function (event) { event.stopPropagation(); } }, create(CheckBox, {
      id: props.id, checked: props.mixed ? "mixed" : props.checked, inputClassName: "inputClassName", "aria-label": props.label, onChange: props.onChange,
    }));
  }

  // Draws the path above the table: { steps: [{ name, onClick }] }. The last step is where the page is.
  function Breadcrumb(props) {
    var last = props.steps.length - 1;
    return create(Path, { role: "navigation", "aria-label": "Path" }, props.steps.map(function (step, index) {
      return create(drive.React.Fragment, { key: index },
        index ? create(PathArrow, { size: 20 }) : null,
        index === last
          ? create(parts.Text, { weight: "bold", isTruncated: true, "aria-current": "page" }, step.name)
          : create(parts.Link, { onClick: step.onClick }, step.name));
    }));
  }

  return {
    ColumnButton: ColumnButton, Grow: Grow, Column: Column, Header: Header, Notices: Notices, Breadcrumb: Breadcrumb, HeadRow: HeadRow, Line: Line, Content: Content,
    Cell: Cell, NameText: NameText, MenuPlace: MenuPlace, Check: Check, FolderIcon: FolderIcon, FileIcon: FileIcon, Menu: Menu, Divider: Divider,
    OnNarrow: OnNarrow, ActionPlace: ActionPlace, Value: Value,
  };
});
