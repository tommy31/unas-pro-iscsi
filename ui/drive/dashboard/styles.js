// Screen of Drive: the dashboard (/drive/dashboard).
// Source file of Drive: styles, of the dashboard (classes "styles__DashboardCard",
// "styles__DashboardCardHeader", "styles__Title", "styles__ReadLikeText", "styles__WriteLikeText"),
// and the choice of a range of time of its card "Disk Throughput" ("QuickFilter_Default").
// Gives the cards of the kit what Drive draws its own cards with, and the few rules Drive keeps in
// source files that give nothing out (UsageLegend, BtrfsPoolUsageBar), written again with its theme.
// All of it is in the main script of Drive: it is found before Drive draws.
// Used by: drive/dashboard/MainGraph.js, drive/dashboard/AllDrivesAndSnapshots.js.
kit.define("drive/dashboard/styles", function (drive) {
  var CARD = "styles__DashboardCard";
  // styled-components, as Drive uses it: its rules read the theme of Drive.
  var styled = drive.exportWhere("styled-components of Drive", function (source) { return source.indexOf("data-styled") !== -1; }, function (value) {
    return typeof value === "function" && typeof value.div === "function";
  });

  // Returns the rule that reads the colour a styled thing is given as "$color" in the theme of Drive.
  function colour(props) {
    return props.$color ? props.theme.designToken(props.$color) : "transparent";
  }

  return {
    Card: drive.named(CARD),
    Header: drive.named("styles__DashboardCardHeader"),
    // Other source files of Drive name a title the same way: this one is beside the card.
    Title: drive.named("styles__Title", CARD),
    // The texts in the colours Drive gives what is read and what is written: { size }.
    ReadText: drive.named("styles__ReadLikeText"),
    WriteText: drive.named("styles__WriteLikeText"),
    // The text of Drive: { variant: "heading-medium" | "body-primary" | "body-secondary", color: "text-3", weight: "bold", isTruncated }.
    Text: drive.exportWhere("the text of Drive", function (source) { return source.indexOf('"data-uic-component":"Text"') !== -1; }, function (value) {
      return typeof value === "function" || Boolean(value && typeof value === "object" && value.$$typeof);
    }),
    // The choice between a few things of Drive, as "1H 1D 1W" on its card "Disk Throughput":
    // { tabs: [{ id, label }], selectedTabs: a Set of ids, onTabSelect(id) }.
    Tabs: drive.named("QuickFilter_Default"),
    // The table of Drive: { idField, columns: [{ id, growthFactor, renderLabel(), renderCell(item) }], items }.
    Table: drive.named("styles__Table"),
    // The colours of Drive for what is read and what is written.
    READ: "color-aqua-06",
    WRITE: "color-purple-06",
    // Things side by side, as the legends of Drive.
    Row: styled.div.withConfig({ displayName: "UnasKitDashboard__Row" })(["display:flex;align-items:center;gap:4px;"]),
    // What a card puts at the right of its title, as the card "Disk Throughput" of Drive.
    Aside: styled.div.withConfig({ displayName: "UnasKitDashboard__Aside" })(["display:flex;align-items:center;gap:12px;"]),
    Spread: styled.div.withConfig({ displayName: "UnasKitDashboard__Spread" })(["width:100%;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px 16px;"]),
    // A dot of a legend: { $color }.
    Dot: styled.div.withConfig({ displayName: "UnasKitDashboard__Dot" })(["width:8px;height:8px;border-radius:50%;flex:none;background:", ";"], colour),
    // A bar made of parts: Bar around Part elements, each { $color, style: { width } }.
    Bar: styled.div.withConfig({ displayName: "UnasKitDashboard__Bar" })(
      ["display:flex;width:100%;height:10px;margin:4px 0;border-radius:5px;overflow:hidden;background:", ";"], function (props) { return props.theme.designToken("color-neutral-03"); }),
    Part: styled.div.withConfig({ displayName: "UnasKitDashboard__Part" })(["height:10px;background:", ";"], colour),
    // What holds a chart: it gives the chart its width.
    ChartBox: styled.div.withConfig({ displayName: "UnasKitDashboard__ChartBox" })(["position:relative;width:100%;min-height:180px;"]),
    // One line of a chart: { $color, d }.
    Line: styled("path").withConfig({ displayName: "UnasKitDashboard__Line" })(["fill:none;stroke-width:1.5px;stroke:", ";"], colour),
  };
});
