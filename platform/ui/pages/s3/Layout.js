// Piece of the S3 page: the layout of the iSCSI screen of Drive, for the list of the buckets.
// Screen of Drive it follows: iSCSI, /drive/iscsi/luns. Source files of Drive: Layout (the column on
// the left and the content), LeftPanel (the groups of the column), NoLuns (the notice of an empty list).
// Draws: a column of 272 px with groups that fold and their radios, beside the content; a notice with
// a title; the usage bar of the table of the LUNs.
// Drawn with: styled-components and the theme of Drive, its group card, its radio and its progress bar. The rules are those of the
// source files above: Drive loads them with its iSCSI screen only, so they are written again here.
// Used by: pages/s3/BucketList.js, pages/s3/ServerState.js.
kit.define("pages/s3/Layout", function (drive) {
  var create = drive.create;
  var parts = drive.use("pages/s3/DriveParts");
  var styled = parts.styled;

  // Returns the rule that reads a colour of the theme of Drive.
  function token(name) {
    return function (props) { return props.theme.designToken(name); };
  }

  var Container = styled.div.withConfig({ displayName: "UnasKitS3Layout__Container" })(["display:flex;height:100%;width:100%;position:relative;overflow:hidden;"]);
  var Left = styled.div.withConfig({ displayName: "UnasKitS3Layout__LeftSidebar" })(
    ["display:flex;flex-direction:column;flex-shrink:0;gap:8px;width:272px;padding:12px;overflow:auto;border-right:1px solid ", ";"], token("color-divider"));
  var Right = styled.div.withConfig({ displayName: "UnasKitS3Layout__RightContent" })(
    ["display:flex;flex-direction:column;padding:12px;background:", ";flex:1;overflow:auto;"], token("color-mainbody-bg"));
  var Groups = styled.div.withConfig({ displayName: "UnasKitS3Layout__Filters" })(["display:flex;flex-direction:column;"]);
  var GroupCard = styled(parts.GroupCard).withConfig({ displayName: "UnasKitS3Layout__StyledPanelCard" })(
    ["border-radius:0;margin-top:0;border:0;border-bottom:1px solid ", ";box-shadow:none;li{display:flex;flex-direction:column;gap:8px;}"], token("color-neutral-03"));
  var Choice = styled(parts.Radio).withConfig({ displayName: "UnasKitS3Layout__StyledRadio" })(
    ["> div[class*='input'] > div[class*='inputBox']{margin-top:2px;}> div.label[class*='selectorLabel']{width:calc(100% - 24px);" +
      "> div[class*='selectorLabelText']{width:100%;> div{display:flex;align-items:center;gap:8px;min-height:20px;}}}"]);
  var UsageBar = styled(parts.Progress).withConfig({ displayName: "UnasKitS3Layout__StyledUsageBar" })(["width:72px;margin:8px 0;"]);
  var Links = styled.div.withConfig({ displayName: "UnasKitS3Layout__Links" })(["display:flex;align-items:center;gap:12px;"]);
  var Centered = styled.div.withConfig({ displayName: "UnasKitS3Layout__Centered" })(["display:flex;justify-content:center;align-items:center;width:100%;"]);
  var Origin = styled.div.withConfig({ displayName: "UnasKitS3Layout__Origin" })(["margin-top:auto;padding:12px 8px 0 8px;"]);
  var Row = styled.div.withConfig({ displayName: "UnasKitS3Layout__Flex" })(["display:flex;align-items:center;gap:8px;min-height:20px;"]);
  var Padded = styled.div.withConfig({ displayName: "UnasKitS3Layout__Padded" })(["display:flex;align-items:center;padding:0 8px;"]);
  var NoticeBox = styled.div.withConfig({ displayName: "UnasKitS3Layout__Notice" })(
    ["display:flex;flex-direction:column;gap:4px;padding:20px 4px 0 4px;max-width:640px;"]);

  // Draws the screen: { left }, what the column holds, and { right }, the content.
  function Layout(props) {
    return create(Container, { "data-unas-kit": props.file }, create(Left, null, props.left), create(Right, null, props.right));
  }

  // Draws one group of the column, open, under its header.
  function Group(props) {
    return create(GroupCard, { header: props.header, defaultIsOpen: true }, props.children);
  }

  // Draws a notice in the content, as Drive does for a list with nothing in it: a title, then its text.
  function Notice(props) {
    return create(NoticeBox, { "data-unas-kit": props.file },
      create(parts.Text, { variant: "heading-medium" }, props.title),
      props.children);
  }

  // Draws the usage of a row of a table, as the table of the LUNs does: a bar for a share of 0 to 1, then a text.
  function Usage(props) {
    return create(Row, { style: { gap: "4px" } }, create(UsageBar, { done: Math.round(props.share * 1000), total: 1000, size: "medium" }), props.text);
  }

  return {
    Layout: Layout, Groups: Groups, Group: Group, Choice: Choice, Row: Row, Links: Links, Padded: Padded, Centered: Centered,
    Origin: Origin, Notice: Notice, Usage: Usage,
  };
});
