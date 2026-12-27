// Backward-compatible shim: desktop launcher helpers moved to gui-launch.mjs. Re-exported here so
// any older import keeps resolving. New code should import from gui-launch.mjs directly.
export {
  createLnk, removeLnk, browserPidsWithMarker, parentChain, listBrowserWindows,
  snapshotEdgeWindows, findEdgeWindowByMarker, cleanupBrowser, toImagePoint,
} from "./gui-launch.mjs";
