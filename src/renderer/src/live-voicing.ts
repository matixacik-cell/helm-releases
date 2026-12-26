// The mic already has Chromium echo cancellation and noise suppression.
// Before Scribe returns a word, require sustained periodic energy *unlike*
// recent speaker output. Work at 4 kHz on a single 40 ms packet at a time.
const rate = 4000

function correlation(a: Float32Array, b: Float32Array, offset: number, count: number) {
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < count; i++) {
    const x = a[i]!, y = b[i + offset]!
    ab += x * y
    aa += x * x
    bb += y * y
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0
}

export class Voicing {
  private frame = new Float32Array(160)
  private reference = new Float32Array(1280)
  private consecutive = 0
  packets = 5

  reset() { this.consecutive = 0 }

  detect(bytes: Uint8Array, output: () => readonly { at: number; samples: Float32Array }[], now: number) {
    const mic = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
    const frame = this.frame
    let mean = 0
    for (let i = 0; i < frame.length; i++) {
      const j = i * 4
      frame[i] = (mic[j]! + mic[j + 1]! + mic[j + 2]! + mic[j + 3]!) / 4
      mean += frame[i]!
    }
    let energy = 0
    for (let i = 0; i < frame.length; i++) {
      frame[i] = frame[i]! - mean / frame.length
      energy += frame[i]! ** 2
    }
    let peak = 0
    if (energy > frame.length * 480 ** 2) {
      // Pitch periods between about 70 and 360 Hz.
      for (let lag = 11; lag <= 57; lag++)
        peak = Math.max(peak, correlation(frame, frame, lag, frame.length - lag))
    }
    if (peak < 0.6 || this.matchesSpeaker(output(), now)) {
      this.reset()
      return false
    }
    return ++this.consecutive === this.packets
  }

  private matchesSpeaker(chunks: readonly { at: number; samples: Float32Array }[], now: number) {
    // Match up to 280 ms of device, capture and room delay, regardless of
    // gain or polarity. Include the ends of buffers that just finished.
    const ref = this.reference
    ref.fill(0)
    for (const { at, samples } of chunks) {
      const start = ref.length + Math.round((at - now) * rate)
      if (start >= ref.length) break
      for (let i = Math.max(0, -start); start + i < ref.length && i * 12 < samples.length; i++)
        ref[start + i] = samples[i * 12]!
    }
    for (let i = 0; i <= ref.length - this.frame.length; i++) {
      if (Math.abs(correlation(this.frame, ref, i, this.frame.length)) > 0.45) return true
    }
    return false
  }
}
