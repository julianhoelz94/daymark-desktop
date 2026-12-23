/** @file Device workspace commands, feedback and recovery instructions. */
/** Localized workspace controls and fallback messages. */
export const layoutLabels = {
  layoutPin: "Pin tab",
  layoutUnpin: "Unpin tab",
  layoutPinned: "Pinned · {title}",
  layoutSide: "Second view · {title}",
  layoutSplit: "Open second view",
  layoutClose: "Close second view",
  layoutSwap: "Swap views",
  layoutChoose: "Choose a tab for the second view",
  layoutPane: "Second view",
  layoutSaved: "Saved version",
  layoutDamaged: "This device’s layout could not be read. Check the recovered drafts in the tab strip.",
  layoutError: "Could not save this layout. Check storage on this device and try again.",
  layoutLimit: "Close a tab before opening another view.",
  layoutEmpty: "No saved items to show here.",
  layoutResource: "View resource",
  layoutMissing: "This item is unavailable. Check the recycle bin or choose another tab.",
} as const;
