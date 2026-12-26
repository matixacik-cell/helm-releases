/**
 * Helm's small always-on-top windows (Helm's cursor, the setup guide, the Dynamic Island)
 * show on every desktop and over full-screen apps. Electron's
 * `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` on the Mac also calls
 * app.dock.hide() unless `skipTransformProcessType` is set: Helm would turn into a
 * menu-bar-style app and vanish from the Dock and Cmd+Tab while still open. Every such window goes through this one
 * helper; overlay-window.test.ts fails on any call in src that leaves the flag out.
 */
export interface AllDesktopsWindow {
  setVisibleOnAllWorkspaces(visible: boolean, options: { visibleOnFullScreen: boolean; skipTransformProcessType: boolean }): void
}

/** Show the window on every desktop and over full-screen apps, keeping Helm in the Dock. */
export function showOnAllDesktops(win: AllDesktopsWindow, platform: NodeJS.Platform = process.platform): void {
  if (platform !== 'darwin') return
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
}
