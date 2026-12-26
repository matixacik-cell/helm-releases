/**
 * Mount point for the built-in browser.
 *
 * The browser itself (web view, address bar, its controls) is built
 * separately under src/renderer/features/browser/. Integration passes it in
 * as `children` (App's `browserPanel` prop, set in main.tsx). This file only
 * owns the stable container and the empty state shown until then.
 *
 * The container is `#helm-browser-mount`: it fills the panel below the
 * header, is position:relative, clips its content, and keeps the same DOM
 * node while the panel is open (it resizes with the panel's drag handle).
 */
import type { ReactNode } from 'react'
import { Globe } from 'lucide-react'
import { PanelEmpty } from './PanelEmpty'

export function BrowserPanel({ children }: { children?: ReactNode }) {
  return (
    <div id="helm-browser-mount" data-panel-mount="browser" className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {children ?? (
        <PanelEmpty
          icon={Globe}
          heading="Built-in browser arrives in step 4"
          body="You will see the site Tinihero is working on right here, and Tinihero will be able to click around it to check its own work."
        />
      )}
    </div>
  )
}
