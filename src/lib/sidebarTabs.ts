export const SIDEBAR_TABS = ["data", "filters", "style", "layout", "measures", "export"] as const;
export type SidebarTab = (typeof SIDEBAR_TABS)[number];

/** The ids that tie a tab and its panel together. */
export const tabIds = (id: string, tab: SidebarTab) => ({
  tab: `${id}-${tab}-tab`,
  panel: `${id}-${tab}`,
});
