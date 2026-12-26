/**
 * Change a dot's look, the same picker as Create new Dot: its bot big on top, its
 * name, the 13 shapes in its colour and the 12 colours. Save keeps it; the dot's chat tint follows it.
 */
import { useState } from 'react'
import { blobColorId, botShapeId, type BlobColorId, type BotShapeId } from '@shared/blob'
import type { Dot } from './data'
import { SoftLookPicker, SoftSheet, SheetPills } from './NewDotSheet'
import { closeEditLook, saveLook } from './store'

export function EditLookSheet({ dot }: { dot: Dot }) {
  const [color, setColor] = useState<BlobColorId>(blobColorId(dot.look.color))
  const [body, setBody] = useState<BotShapeId>(botShapeId(dot.look.body))
  const [name, setName] = useState(dot.name)
  const look = { ...dot.look, color, shape: 'circle' as const, body }
  const ok = name.trim().length > 0
  const save = () => {
    if (ok) void saveLook(dot.id, name.trim().slice(0, 32), look)
  }
  return (
    <SoftSheet label={`Change ${dot.name}’s look`} title="Customize" onClose={closeEditLook} data={{ 'data-dot-edit-look': dot.id }}
      footer={<SheetPills ok={ok} label="Save" onCancel={closeEditLook} onGo={save} data={{ 'data-dot-look-save': '' }} />}>
      <SoftLookPicker color={color} body={body} name={name} setName={setName} setBody={setBody} setColor={setColor} onEnter={save} seed={dot.id} nameData={{ 'data-dot-look-name': '' }} />
    </SoftSheet>
  )
}
