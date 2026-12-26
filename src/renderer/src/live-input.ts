/** AudioContext resamples the microphone to 16 kHz. Keep the worklet's
 * render quantum independent of the 40 ms packets sent to main. */
export class LiveInput {
  private samples = new Int16Array(640)
  private cursor = 0

  clear() {
    this.samples.fill(0)
    this.cursor = 0
  }

  process(input: Float32Array, send: (bytes: Uint8Array) => void) {
    for (const sample of input) {
      this.samples[this.cursor++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)))
      if (this.cursor === this.samples.length) {
        send(new Uint8Array(this.samples.buffer))
        this.samples = new Int16Array(640)
        this.cursor = 0
      }
    }
  }
}
