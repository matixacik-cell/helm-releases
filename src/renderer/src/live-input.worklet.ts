import { LiveInput } from './live-input'

declare class AudioWorkletProcessor { port: MessagePort }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void

class InputProcessor extends AudioWorkletProcessor {
  private input = new LiveInput()
  private generation = 0
  constructor() {
    super()
    this.port.onmessage = ({ data }) => {
      this.input.clear()
      this.generation = data
    }
  }

  process(inputs: Float32Array[][]) {
    const mono = inputs[0]?.[0]
    if (mono) this.input.process(mono, bytes => {
      this.port.postMessage({ generation: this.generation, bytes }, [bytes.buffer])
    })
    return true
  }
}
registerProcessor('live-input', InputProcessor)
