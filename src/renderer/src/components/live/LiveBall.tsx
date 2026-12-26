/** The ball that stands for a Live call (@shared/live-ball): it runs only while it is on screen. */
import { useEffect, useRef, useState } from 'react'
import type { VoiceControls, VoiceState } from '@shared/live-voice'
import { BALL_FLAT, BALL_MOOD, BALL_SHADER, BALL_VERTEX, mixMood } from '@shared/live-ball'

const UNIFORMS = ['size', 'time', 'level', 'swell', 'focus', 'colour'] as const

function program(gl: WebGLRenderingContext): Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null> | null {
  const made = gl.createProgram()!
  for (const [type, code] of [[gl.VERTEX_SHADER, BALL_VERTEX], [gl.FRAGMENT_SHADER, BALL_SHADER]] as const) {
    const part = gl.createShader(type)!
    gl.shaderSource(part, code)
    gl.compileShader(part)
    gl.attachShader(made, part)
  }
  gl.linkProgram(made)
  if (!gl.getProgramParameter(made, gl.LINK_STATUS)) return null
  gl.useProgram(made)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  const at = gl.getAttribLocation(made, 'p')
  gl.enableVertexAttribArray(at)
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0)
  return Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(made, n)])) as ReturnType<typeof program>
}

export function LiveBall({ api, state, size, reduce }: { api: VoiceControls; state: VoiceState; size: number; reduce: boolean }) {
  const [ready, setReady] = useState(true)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const latest = useRef(state)
  latest.current = state
  const wake = useRef<() => void>(() => undefined)
  useEffect(() => {
    const gl = canvas.current?.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false })
    const at = gl && program(gl)
    setReady(!!at)
    if (!gl || !at) return
    let seen = true, frame = 0, last = 0, clock = 3, level = 0, heard = 0
    let mood = BALL_MOOD[latest.current]
    const draw = (now: number) => {
      frame = 0
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0
      last = now
      mood = reduce ? BALL_MOOD[latest.current] : mixMood(mood, BALL_MOOD[latest.current], 1 - Math.exp(-7 * dt))
      // A voice arrives fast and leaves slowly, like water settling.
      level += (heard - level) * (1 - Math.exp(-(heard > level ? 18 : 5) * dt))
      clock += dt * (mood.speed + level * 0.6)
      const px = canvas.current!.width
      gl.viewport(0, 0, px, px)
      gl.uniform2f(at.size, px, px)
      gl.uniform1f(at.time, clock)
      gl.uniform1f(at.level, Math.min(1, level * mood.voice))
      gl.uniform1f(at.swell, mood.swell)
      gl.uniform1f(at.focus, mood.focus)
      gl.uniform1f(at.colour, mood.colour)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      if (!reduce && seen && !document.hidden) frame = requestAnimationFrame(draw)
    }
    const start = () => { if (!frame && seen && !document.hidden) { last = 0; frame = requestAnimationFrame(draw) } }
    wake.current = start
    const stop = reduce ? undefined : api.onLevel((v) => { heard = Math.min(1, Math.max(v[0], v[1], v[2], v[3]) * 1.6) })
    document.addEventListener('visibilitychange', start)
    const watcher = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([it]) => { seen = !!it?.isIntersecting; start() })
    watcher?.observe(canvas.current!)
    start()
    return () => {
      cancelAnimationFrame(frame)
      stop?.()
      watcher?.disconnect()
      document.removeEventListener('visibilitychange', start)
      // The canvas keeps its context: a restart on the same canvas gets the same one back.
    }
  }, [api, reduce, size])
  useEffect(() => { wake.current() }, [state])
  const px = Math.round(size * Math.min(3, typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1))
  return <canvas key={size} ref={canvas} width={px} height={px} aria-hidden className="block shrink-0" style={{ width: size, height: size, ...(ready ? {} : { borderRadius: '50%', background: BALL_FLAT }) }} data-live-orb data-gpu={ready ? 'ready' : 'none'} data-live-state={state} />
}
