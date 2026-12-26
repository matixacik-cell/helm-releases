import { useEffect, useState, type ReactNode } from 'react'
import { useController } from '../state/controller'
import type { BuddyPack } from '@shared/buddy'
import { reduceMotionOn } from './ui/MarqueeText'
import { Buddy, removeBuddyPack, useBuddyPacks } from './buddy/Buddy'
import { poseFor, type BuddyPlace } from './buddy/places'
import { Button, Row } from './settings/ui'
import { cx } from './ui/cx'

const unreadable = 'Can’t read that picture. Try one up to 10 MB.'

// Decode as an image, including SVG. Never insert file contents into the document.
async function decode(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
  return url
}

function useBuddy() {
  const { state } = useController()
  const name = state.settings.appearance.buddyPicture
  const [picture, setPicture] = useState<{ name: string; url: string } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!name || picture?.name === name) return
    let stale = false
    void window.helm.settings.buddyLoad()
      .then((src) => src && decode(src))
      .then((url) => {
        if (stale) return
        if (url) setPicture({ name, url })
        else setError(unreadable)
      })
      .catch(() => { if (!stale) setError(unreadable) })
    return () => { stale = true }
  }, [name, picture])
  return { name, url: picture?.name === name ? picture.url : null, setPicture, error, setError }
}

/** A place's drawing: their own pack's pose for it, else their own picture, else Helm's hero, else `children`. `tile` = the home card's 56 px square. */
export function BuddyPicture({ place, pose, tile = false, children }: { place: BuddyPlace; pose?: string; tile?: boolean; children?: ReactNode }) {
  const { name, url, error } = useBuddy()
  const still = reduceMotionOn(useController().state.settings.appearance.reduceMotion)
  const { own, hero } = useBuddyPacks()
  // As high as the avatar's own slot (workspace.css), so the text below stays where it is.
  const slot = tile ? { width: 56, height: 56, figure: 56 } : { width: 144, height: 100, figure: 96, className: 'mx-auto mb-[28px]' }
  const draw = (pack: BuddyPack, instead: ReactNode) => <Buddy pack={pack} pose={poseFor(pack, place, pose)} {...slot} still={still}>{instead}</Buddy>
  const builtIn = hero ? draw(hero, children) : children ?? null
  if (own) return draw(own, builtIn)
  // The tile waits for a chosen picture, so nothing else flashes first.
  if (!url) return name && !error ? (tile ? null : children ?? null) : builtIn
  return <img alt="" src={url} draggable={false} className={cx('shrink-0 object-contain', tile ? 'size-[56px]' : 'mx-auto mb-[28px] h-[120px] w-[144px]')} data-buddy-picture />
}

const PLACES = 'on the home page and when Needs you is empty'

export function BuddyPictureRow() {
  const { own: pack, hero } = useBuddyPacks()
  const picture = useController().state.settings.appearance.buddyPicture
  const [failed, setFailed] = useState(false)
  if (!pack) return <PictureRow hero={hero} />
  const poses = Object.keys(pack.poses).length
  const next = picture ? ' Remove them to see your picture again.' : hero ? ' Remove them to get Tinihero’s buddy back.' : ''
  return (
    <Row id="buddy-picture" label="Buddy picture" hint={failed ? <span role="alert">Could not remove the buddy.</span> : `You see your own drawings ${PLACES}: ${pack.name}, ${poses} ${poses === 1 ? 'pose' : 'poses'}. They stay on this device.${next}`}>
      <Buddy pack={pack} pose={pack.default} width={36} height={36} figure={36} still />
      <Button tone="ghost" onClick={() => void removeBuddyPack().catch(() => setFailed(true))}>Remove</Button>
    </Row>
  )
}

function PictureRow({ hero }: { hero: BuddyPack | null }) {
  const { dispatch } = useController()
  const { name, url, setPicture, error, setError } = useBuddy()
  const [busy, setBusy] = useState(false)
  const disabled = busy || (!!name && !url && !error)
  const change = async (action: 'choose' | 'remove') => {
    const api = window.helm.settings
    setBusy(true)
    try {
      if (action === 'remove') {
        await api.buddyRemove()
        setPicture(null)
        dispatch({ type: 'settings/buddy', name: '' })
      } else {
        const picked = await api.buddyChoose()
        if (!picked) return
        const src = await decode(picked.url).catch(() => null)
        const saved = await api.buddyFinish(picked.id, !!src)
        if (!src) return setError(unreadable)
        setPicture({ name: saved, url: src })
        dispatch({ type: 'settings/buddy', name: saved })
      }
      setError('')
    } catch {
      setError(action === 'remove' ? 'Could not remove the picture.' : unreadable)
    } finally {
      setBusy(false)
    }
  }
  const hint = name ? `You see your own picture ${PLACES}. It stays on this device.${hero ? ' Remove it to get Tinihero’s buddy back.' : ''}`
    : hero ? `You see Tinihero’s buddy ${PLACES}. Choose a picture to see your own instead. It stays on this device.`
    : `Shown ${PLACES}. Stays on this device.`
  return (
    <Row id="buddy-picture" label="Buddy picture" hint={error ? <span role="alert">{error}</span> : hint}>
      {url ? <img alt="" src={url} draggable={false} className="size-[36px] object-contain" />
        : hero && (!name || error) && <Buddy pack={hero} pose={hero.default} width={36} height={36} figure={36} still />}
      {name && <Button tone="ghost" disabled={disabled} onClick={() => void change('remove')}>Remove</Button>}
      <Button disabled={disabled} onClick={() => void change('choose')}>Choose picture</Button>
    </Row>
  )
}
