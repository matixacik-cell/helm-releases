/**
 * Choose your character: your bot big on top, your name, its shape, the colours, Cancel and Save. Opened from Settings > Profile
 * and, once, the first time Together opens. Nothing is saved until Save.
 */
import { useState } from 'react'
import { avatarLook } from '@shared/avatar'
import { blobColorId, botShapeId, type BlobColorId, type BotShapeId } from '@shared/blob'
import { useController } from '../../state/controller'
import { useTogether } from '../../features/together/api'
import { Button, TextField } from '../settings/ui'
import { Blob } from '../dots/Blob'
import { ColorGrid, ShapeTiles } from '../dots/ColorGrid'
import { Sheet } from './Sheet'

export function AvatarPickerSheet({ onClose }: { onClose: () => void }) {
  const ctl = useController()
  const { meId } = useTogether()
  const profile = ctl.state.settings.profile
  const start = avatarLook({ id: meId || 'me', color: profile.avatarColor, shape: profile.avatarShape, character: profile.avatarCharacter })
  const [name, setName] = useState(profile.name)
  const [color, setColor] = useState<BlobColorId>(blobColorId(start.color))
  const [shape, setShape] = useState<BotShapeId>(botShapeId(profile.avatarBody))
  const save = () => {
    ctl.dispatch({ type: 'settings/set', settings: { ...ctl.state.settings, profile: { ...profile, name: name.trim().slice(0, 60) || profile.name, avatarColor: color, avatarBody: shape, avatarPrompted: true } } })
    onClose()
  }
  const cancel = () => {
    if (!profile.avatarPrompted) ctl.dispatch({ type: 'settings/set', settings: { ...ctl.state.settings, profile: { ...profile, avatarPrompted: true } } })
    onClose()
  }
  return (
    <Sheet label="Your character" title="Your character" onClose={cancel} data={{ 'data-avatar-picker': '' }}>
      <div className="mt-[18px] flex justify-center" data-avatar-preview>
        <Blob color={color} shape={shape} size={112} seed={meId || 'me'} />
      </div>
      <TextField aria-label="Your name" className="mt-[14px] !w-full text-center" value={name} maxLength={60} placeholder="Your name" onChange={(e) => setName(e.target.value)} data-avatar-name-field />
      <div className="mt-[16px]">
        <ShapeTiles value={shape} onChange={setShape} color={color} />
      </div>
      <div className="mt-[12px]">
        <ColorGrid value={color} onChange={setColor} shape={shape} />
      </div>
      <div className="mt-[18px] flex justify-end gap-[8px] border-t border-line pt-[14px]">
        <Button tone="ghost" onClick={cancel} data-avatar-cancel>
          Cancel
        </Button>
        <Button tone="primary" onClick={save} data-avatar-save>
          Save
        </Button>
      </div>
    </Sheet>
  )
}
