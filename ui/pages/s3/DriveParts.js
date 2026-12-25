// Piece of the S3 page: the components of Drive the page is drawn with, each found once, here.
// All of them are in the main script of Drive, so they are there whatever page Drive opened first.
// A component that is not found keeps the whole S3 page out, and the state of this file tells
// which one: after an update of Drive, this is the file to look at first.
// Used by: every file of pages/s3/ that draws.
kit.define("pages/s3/DriveParts", function (drive) {
  // Tells whether a module gives out a component: a function, or what React.memo and forwardRef make.
  function isComponent(value) {
    return typeof value === "function" || Boolean(value && typeof value === "object" && value.$$typeof);
  }

  // Returns the one component of the module whose source holds this text.
  function marked(label, text) {
    return drive.exportWhere(label, function (source) { return source.indexOf(text) !== -1; }, isComponent);
  }

  // Returns the component Drive gives this name ("displayName"). The UI kit of Drive also gives out
  // things that refuse to be read at all: they are not components, and are passed over.
  function named(name) {
    return drive.exportWhere('the component "' + name + '"', function (source) {
      return source.indexOf('displayName="' + name + '"') !== -1 || source.indexOf('displayName:"' + name + '"') !== -1;
    }, function (value) {
      try {
        return isComponent(value) && value.displayName === name;
      } catch (unreadable) {
        return false;
      }
    });
  }

  // Returns the icon of Drive whose drawing has this name ("data-icon").
  function icon(name) {
    return marked('the icon "' + name + '" of Drive', '"data-icon":"' + name + '"');
  }

  // Returns one function of the router of Drive, by what its source holds.
  function routerHook(label, test) {
    return drive.exportWhere(label, function (source) {
      return source.indexOf("v7_relativeSplatPath") !== -1;
    }, function (value) {
      return typeof value === "function" && test(drive.sourceOf(value));
    });
  }

  return {
    // Texts, buttons and fields.
    // { variant: "body-primary" | "body-secondary" | "heading-small", isTruncated }
    Text: marked("the text of Drive", '"data-uic-component":"Text"'),
    // { variant: "primary" | "secondary" | "tertiary" | "inline", size, color: "danger", disabled, onClick, href, Icon }
    Button: marked("the button of Drive", '"content-hidden"'),
    // The button that reads as a link: { isDisabled, fontSize: "medium", onClick }
    Link: marked("the button of Drive that reads as a link", '"data-uic-component":"ButtonInline"'),
    // { "aria-label", size, variant: "tertiary-neutral", onPress } around one icon
    IconButton: named("ButtonIcon"),
    // { label, value, onChange(text), placeholder, isInvalid, helpMessage, autoFocus }
    Input: named("TextInput_Default"),
    // { "aria-label", placeholder, value, onChange(text) }
    Search: named("SearchInput_Default"),
    // Lists, cards and notices.
    // { idField, columns: [{ id, minWidth, renderLabel(), renderCell(item) }], items, onRowClick(item), disableColumnFilters }
    Table: named("styles__Table"),
    // { header, isCollapsible, defaultIsOpen } around its content
    Card: marked("the panel card of Drive", '"trigger-sidepanel-tight"'),
    // The card of a group in the column of filters of Drive: { header, defaultIsOpen } around its lines
    GroupCard: named("SecondaryPanelCard"),
    // The radio of Drive, alone: { id, checked, onClick } around its label
    Radio: marked("the radio of Drive", "radio-light__"),
    // The checkbox of Drive, alone: { id, checked: true | false | "mixed", inputClassName, onChange }
    Checkbox: marked("the checkbox of Drive", "checkbox-light__"),
    // The folder of Drive in its blue: { variant: "fill", size: "original" }
    FolderIcon: named("FolderIcon__StyledFolderIcon"),
    // The progress bar of Drive: { done, total, size: "medium" }
    Progress: marked("the progress bar of Drive", 'displayName:"ProgressBar__StyledStatusBar"'),
    // { type: "info" | "success" | "warning" | "danger", text }
    Alert: marked("the alert of Drive", '"alert-global"'),
    // { variant: "success" | "danger" | "warning" | "neutral", size }
    StatusBall: named("StatusBall"),
    Loading: named("LoadingIndicator_Default"),
    // { title, description }
    Empty: marked("the empty page of Drive", '"data-uic-component":"EmptyResult.Root"'),
    // The page of the files of Drive (/drive/shared-drives/<drive>), for an open bucket.
    // The frame: a column that folds, the content under its header, and a side panel under its title.
    // { leftSideNav, header, sidePanel, sidePanelHeader, sideKey, showSidePanelOnMobile, closeSidePanelOnMobile } around the content
    Frame: marked("the frame of the page of the files of Drive", 'displayName:"TwoColumnLayout__Container"'),
    // What scrolls in the column and in the content: { padding: "full", direction: "vertical", alwaysScrollable }
    Scroll: named("ScrollContainer"),
    // The column of the page of the files, and a row of it.
    Sidebar: named("BrowseSidebarContent"),
    Row: named("RowContainer"),
    // A group of the column that folds: { label, defaultExpanded } around its options
    Disclosure: named("Disclosure_Default"),
    // An option of such a group: { id, width: "full", isSelected, isDisabled, onChange, label }
    FilterOption: named("FilterCheckbox__FilterOption"),
    // A card of the side panel, and the place of its actions.
    SidebarCard: named("SidebarCard"),
    Actions: named("Actions"),
    // The lines of a card of the side panel: { properties: [{ label, value, extraContent }], valueColor: "secondary" }
    Properties: drive.exportWhere("the property list of Drive", function (source) {
      return source.indexOf('"data-sidebar-property":""') !== -1;
    }, function (value) { return typeof value === "function" && drive.sourceOf(value).indexOf("valueFallback") !== -1; }),
    // An action of the side panel, a link on its own line: { variant: "emphasis" | "destructive", disabled, hideTopBorder, onClick }
    ActionLink: marked("the action of the side panel of Drive", 'displayName:"SidePanelActionButton__Container"'),
    // The button at the end of a row of a table, which opens a menu: { item, renderRowPopoverContent(close, item), onClickRow }
    RowMenu: marked("the menu of a row of a table of Drive", 'displayName:"TableRowPopover__Wrapper"'),
    // An entry of such a menu: { color: "danger", onClick } around its text
    MenuItem: drive.exportWhere("the entry of a menu of Drive", function (source) {
      return source.indexOf('displayName:"ActionButton__StyledButton"') !== -1 && source.indexOf("justify-content:left;") !== -1;
    }, isComponent),
    // Dialogs.
    // { isOpen, title, size, onRequestClose, actions: [{ text, variant, disabled, onClick }] } around its content
    Modal: named("Modal"),
    // The panel that slides in from the right of a list of Drive, as the panel of a LUN does:
    // { in, onClose, header } around its cards. SidePanel.Footer, drawn inside it, holds its buttons.
    SidePanel: marked("the side panel of Drive", 'displayName:"SidePanel__StyledSidePanel"'),
    // The removal dialog of Drive: a button that opens a confirmation whose own button waits.
    // { buttonText, buttonColor, countSeconds, title, body, confirmText, isDisabledConfirm, onConfirm, onCancel }
    // Drive holds its source file twice, once alone and once inside a large module that must not
    // be run for it: the one that names nothing else is taken.
    Countdown: drive.exportWhere("the removal dialog of Drive", function (source) {
      return source.indexOf('displayName:"CountdownDialog__TextWrapper"') !== -1 && source.split('displayName:"').length === 2;
    }, function (value) { return Boolean(value) && typeof value === "object"; }),
    icons: {
      add: icon("AddWithCircleIcon"), copy: icon("CopyIcon"), download: icon("DownloadIcon"), file: icon("FileIcon"),
      folder: icon("FolderIcon"), trash: icon("TrashIcon"), arrow: icon("ArrowRightSecondaryIcon"),
    },
    // The router of Drive: where the browser is, and the way to go elsewhere without loading Drive again.
    // styled-components, as Drive uses it: styled.div and styled(Component), whose rules read the theme of Drive.
    styled: drive.exportWhere("styled-components of Drive", function (source) { return source.indexOf("data-styled") !== -1; }, function (value) {
      return typeof value === "function" && typeof value.div === "function";
    }),
    useLocation: routerHook("the location of the router of Drive", function (source) {
      return /useContext\([\w$]+\)\.location\}$/.test(source);
    }),
    useNavigate: routerHook("the navigation of the router of Drive", function (source) {
      return /^function [\w$]*\(\)\{let\{isDataRoute:/.test(source) && source.indexOf("UseNavigateStable") !== -1;
    }),
  };
});
