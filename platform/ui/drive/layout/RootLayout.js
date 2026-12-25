// Screen of Drive: every page, the area right of the menu, where Drive draws the page of the address.
// Source file of Drive: RootLayout (classes "RootLayout__RootContainer", "RootLayout__RootContent").
// Place: the element Drive creates with its menu and its page, { sideNav: <menu> } and the page as children.
// Changes: at the address of a page of the kit (pages/), that page is drawn in the place of the page of Drive.
// Drive knows no page at such an address: its own answer, which is then not drawn, is to leave for
// its dashboard. No rule of nginx and no watch on the history of the browser are needed.
kit.override("drive/layout/RootLayout", function (drive) {
  var create = drive.create;
  var pages = drive.pages();
  var useLocation = drive.exportWhere("the location of the router of Drive", function (source) {
    return source.indexOf("v7_relativeSplatPath") !== -1 && /useContext\([\w$]+\)\.location\}/.test(source);
  }, function (value) {
    return typeof value === "function" && /useContext\([\w$]+\)\.location\}$/.test(drive.sourceOf(value));
  });

  // Returns the pages of the kit whose entry is in this menu: a page is shown where its entry is,
  // and so not in the layout Drive shows when it could not sign in.
  function pagesIn(menu) {
    var items = menu && menu.props && menu.props.items;
    if (!Array.isArray(items)) return [];
    return pages.filter(function (page) {
      return items.some(function (item) { return Boolean(item) && item.id === page.entryId; });
    });
  }

  // Shows a page of the kit at its address and under it, and the page of Drive everywhere else.
  function Pages(props) {
    var path = useLocation().pathname;
    var page = props.pages.filter(function (candidate) {
      return path === candidate.address || path.indexOf(candidate.address + "/") === 0;
    })[0];
    if (!page) return props.children;
    return page.fence("page not drawn", create(page.draw), page.id);
  }

  return {
    applies: function (type, props) { return Boolean(props) && pagesIn(props.sideNav).length > 0; },
    change: function (props, children) {
      return { children: [create.apply(null, [Pages, { pages: pagesIn(props.sideNav) }].concat(drive.listOf(children)))] };
    },
  };
});
