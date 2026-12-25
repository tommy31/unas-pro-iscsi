// Screen of Drive: every page, the menu on the left.
// Source file of Drive: SideNav (classes "SideNav__…"); each link is data-uic-component "NavigationLink".
// Place: the element Drive creates with the entries of its menu, { items: [{ id, to, match, icon, label, type }] }.
// Adds: one entry for each page of the kit (pages/), after the entry of Drive that the page names.
// Drive draws the entry itself: link, active state, tooltip, navigation.
kit.override("drive/layout/SideNav", function (drive) {
  var React = drive.React;
  var create = drive.create;
  // An entry without its page would send to the dashboard of Drive: the entries need the file that shows the pages.
  var LAYOUT = "drive/layout/RootLayout";
  drive.use(LAYOUT);
  var pages = drive.pages();
  // The lists of Drive already extended: Drive keeps a list while its entries do not change, and so does this.
  var extended = new WeakMap();
  // The icon made from each drawing of the kit, for each icon of Drive it takes its look from.
  var icons = new WeakMap();

  // Returns an icon that draws this drawing with the look of this icon of Drive. An icon of Drive
  // computes the classes and the size of its drawing, then hands them to it: run as a part of the
  // new icon, it hands them to the drawing of the kit. Drive holds two functions that make such
  // icons, with the same source and different styles, so the one behind the menu cannot be looked up.
  function iconLike(driveIcon, drawing) {
    if (typeof driveIcon !== "function") throw new Error("the icon of the entry before an entry of the kit is not a component its icon can take its look from");
    if (!icons.has(drawing)) icons.set(drawing, new WeakMap());
    var made = icons.get(drawing);
    if (!made.has(driveIcon)) {
      var Drawn = function (props) {
        var drawn = driveIcon(props);
        if (!React.isValidElement(drawn)) throw new Error("an icon of Drive did not return its drawing");
        return create(drawing, drawn.props);
      };
      made.set(driveIcon, function (props) { return drive.fence("icon not drawn", create(Drawn, props)); });
    }
    return made.get(driveIcon);
  }

  // Tells whether this is an entry of the menu, as Drive describes one.
  function isEntry(item) {
    return Boolean(item && typeof item.id === "string" && typeof item.to === "string" &&
      Array.isArray(item.match) && item.icon && item.icon.type && item.label !== undefined);
  }

  // Tells whether this entry is the one of a page of the kit.
  function isOurs(item) {
    return pages.some(function (page) { return page.entryId === item.id; });
  }

  // Returns where the entry of a page goes: after the first of the entries of Drive it names that
  // the menu holds. Minus one for a menu that holds none: the menu Drive shows when it could not sign in.
  function placeOf(items, page) {
    var ids = items.map(function (item) { return item.id; });
    for (var index = 0; index < page.entry.after.length; index++) {
      if (ids.indexOf(page.entry.after[index]) !== -1) return ids.indexOf(page.entry.after[index]) + 1;
    }
    return -1;
  }

  // Tells whether these properties are those of a menu of Drive that has a place for a page of the kit.
  function isMenu(props) {
    return Array.isArray(props.items) && props.items.every(isEntry) && !props.items.some(isOurs) &&
      pages.some(function (page) { return placeOf(props.items, page) !== -1; });
  }

  // Returns the entries of the menu with those of the pages of the kit among them.
  function withPages(items) {
    if (!extended.has(items)) {
      var next = items.slice();
      pages.forEach(function (page) {
        var place = placeOf(next, page);
        if (place === -1) return;
        var before = next[place - 1].icon;
        // Pages that follow the same entry of Drive keep the order of the build.
        while (next[place] && isOurs(next[place])) place++;
        next.splice(place, 0, { id: page.entryId, to: page.address, match: [page.address], icon: create(iconLike(before.type, page.entry.icon), before.props), label: page.entry.label });
      });
      extended.set(items, next);
    }
    return extended.get(items);
  }

  return {
    applies: function (type, props) { return Boolean(props) && drive.isOn(LAYOUT) && isMenu(props); },
    change: function (props) { return { props: Object.assign({}, props, { items: withPages(props.items) }) }; },
  };
});
