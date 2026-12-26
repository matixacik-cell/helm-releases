import { join } from 'node:path'

/**
 * The Dock icon while Helm runs follows Helm's OWN theme (Settings > Appearance:
 * Dark -> dark icon, Light -> white icon, System -> the Mac's). When Helm is
 * closed the bundle's Assets.car (build/Helm.icon) follows the Mac instead.
 * Built by `npm run icon`; the packaged app carries them in Resources/dock.
 */
export function dockIconPath(opts: { dark: boolean; packaged: boolean; resourcesPath: string; appPath: string }): string {
  return opts.packaged
    ? join(opts.resourcesPath, 'dock', opts.dark ? 'icon-dark.png' : 'icon-light.png')
    : join(opts.appPath, 'build', opts.dark ? 'icon-dark.png' : 'icon.png')
}
