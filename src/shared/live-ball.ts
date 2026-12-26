/**
 * The Live ball: the logo's wave as water in a ball. It stands calm, rises and rolls with a voice.
 * One fragment shader written for this app and the numbers that drive it: WebGL 1, one triangle, no
 * pictures and no libraries.
 */
import type { VoiceState } from './live-voice'

/** What a ball shows for each state: how much it moves by itself, its speed, how much a voice moves it, its colour. */
export interface BallMood { swell: number; speed: number; voice: number; focus: number; colour: number }
export const BALL_MOOD: Record<VoiceState, BallMood> = {
  idle: { swell: 0.16, speed: 0.5, voice: 0, focus: 0, colour: 1 },
  listening: { swell: 0.24, speed: 0.8, voice: 1, focus: 0, colour: 1 },
  working: { swell: 0.42, speed: 1.7, voice: 0, focus: 1, colour: 1 },
  speaking: { swell: 0.4, speed: 1.2, voice: 1.2, focus: 0, colour: 1 },
  muted: { swell: 0.05, speed: 0.15, voice: 0, focus: 0, colour: 0 }
}
export const mixMood = (a: BallMood, b: BallMood, k: number): BallMood => ({
  swell: a.swell + (b.swell - a.swell) * k, speed: a.speed + (b.speed - a.speed) * k, voice: a.voice + (b.voice - a.voice) * k,
  focus: a.focus + (b.focus - a.focus) * k, colour: a.colour + (b.colour - a.colour) * k
})

export const BALL_VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }'

/** Drawn instead where the shader cannot run. */
export const BALL_FLAT = '#2f7fe6'

export const BALL_SHADER = `
precision highp float;
uniform vec2 size;
uniform float time, level, swell, focus, colour;
float disc(vec2 q, float r) { return clamp((r - length(q)) * size.x * 0.5 + 0.5, 0.0, 1.0); }
vec3 dull(vec3 c) { return mix(vec3(dot(c, vec3(0.3, 0.55, 0.15))) * 0.9 + 0.05, c, colour); }
/* The logo's line: one crest, one trough. */
float wave(float x, float lean) { return 0.5 * sin(2.86 * x + lean) + 0.16 * sin(5.3 * x - lean * 1.7); }
/* One sheet of water: solid below its line, lit along its crest, deeper as it goes down. */
vec3 sheet(vec3 under, vec3 top, vec3 deep, float line, float y) {
  float d = line - y;
  vec3 c = mix(top, deep, smoothstep(0.0, 0.95, d));
  c += (1.0 - c) * 0.42 * exp(-max(d, 0.0) * 13.0);
  return mix(under, c, clamp(d * size.x * 0.5 + 0.5, 0.0, 1.0));
}
void main() {
  vec2 q = (gl_FragCoord.xy / size) * 2.0 - 1.0;
  float turn = focus * 0.42 * sin(time * 1.3);
  vec2 s = vec2(q.x * cos(turn) - q.y * sin(turn), q.x * sin(turn) + q.y * cos(turn));
  /* The ball's curve squeezes the wave toward the sides. */
  float x = s.x * (1.0 + 0.35 * s.x * s.x);
  float amp = swell * 0.5 + level * 0.52;
  vec3 c = mix(vec3(0.60, 0.82, 1.0), vec3(0.80, 0.92, 1.0), clamp(s.y * 0.8 + 0.2, 0.0, 1.0));
  c = sheet(c, vec3(0.36, 0.69, 0.99), vec3(0.16, 0.49, 0.93), 0.32 + amp * wave(x * 0.9, time * 0.9 + 2.1), s.y);
  c = sheet(c, vec3(0.13, 0.46, 0.94), vec3(0.05, 0.27, 0.74), 0.04 + amp * wave(x, -time * 1.15 + 0.6), s.y);
  c = sheet(c, vec3(0.06, 0.25, 0.70), vec3(0.02, 0.08, 0.32), -0.28 + amp * 0.85 * wave(x * 1.1, time * 1.5 + 4.0), s.y);
  float z = sqrt(max(0.0, 1.0 - dot(q, q)));
  c *= 0.80 + 0.20 * smoothstep(0.0, 0.5, z);
  float a = disc(q, 0.97);
  gl_FragColor = vec4(dull(c) * a, a);
}`
