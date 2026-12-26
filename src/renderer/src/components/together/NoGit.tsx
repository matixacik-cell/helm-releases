/** Git is missing (Share or Join said so): the official download and Try again (Helm looks for git afresh). */
import { ExternalLink, RotateCw } from 'lucide-react'
import { GIT_DOWNLOAD_URL } from '@shared/together'
import { useController } from '../../state/controller'
import { isWin } from '../../lib/platform'
import { Button } from '../settings/ui'

export function NoGitActions({ onRetry, busy = false }: { onRetry: () => void; busy?: boolean }) {
  const ctl = useController()
  const win = isWin()
  return (
    <div className="mt-[10px] flex items-center gap-[8px]" data-no-git>
      <Button tone="primary" onClick={() => void ctl.host.openExternal?.(win ? GIT_DOWNLOAD_URL.win32 : GIT_DOWNLOAD_URL.other).catch(() => undefined)} data-install-git>
        <ExternalLink size={14} strokeWidth={1.8} /> {win ? 'Install Git for Windows' : 'Install Git'}
      </Button>
      <Button onClick={onRetry} disabled={busy} data-git-retry>
        <RotateCw size={14} strokeWidth={1.8} /> Try again
      </Button>
    </div>
  )
}
