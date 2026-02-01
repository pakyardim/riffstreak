export const AUDIO_WORKLET_CODE = `
class AudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bufferSize = 4096;
    this.buffer = new Float32Array(this.bufferSize);
    this.bytesWritten = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    if (input && input.length > 0) {
      const inputChannel = input[0];
      if (inputChannel) {
        let inputIndex = 0;
        while (inputIndex < inputChannel.length) {
          const spaceRemaining = this.bufferSize - this.bytesWritten;
          const availableInput = inputChannel.length - inputIndex;
          const chunkLength = Math.min(spaceRemaining, availableInput);
          
          this.buffer.set(inputChannel.subarray(inputIndex, inputIndex + chunkLength), this.bytesWritten);
          this.bytesWritten += chunkLength;
          inputIndex += chunkLength;
          
          if (this.bytesWritten >= this.bufferSize) {
            this.port.postMessage(this.buffer.slice());
            this.bytesWritten = 0;
          }
        }
      }
    }
    return true;
  }
}
registerProcessor('audio-processor', AudioProcessor);
`;
