/* 采集 AudioWorklet：把 loopback 音频流切成 20ms（960 帧 @48kHz）的立体声 PCM 块交给主线程编码。
 * 在音频渲染线程里运行，不受主线程 GC/网络抖动影响，保证采集节拍稳定。 */
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.chunkFrames = opts.chunkFrames || 960;
    this.channels = opts.channels || 2;
    this.bufL = new Float32Array(this.chunkFrames);
    this.bufR = new Float32Array(this.chunkFrames);
    this.fill = 0;
    this.sum = 0;
    this.peak = 0;
    this.chunkIndex = 0;
    this.port.onmessage = (e) => {
      const m = e.data || {};
      if (m.t === 'reset') { this.fill = 0; this.sum = 0; this.peak = 0; }
    };
  }

  process(inputs) {
    const inp = inputs[0];
    if (!inp || !inp.length || !inp[0]) return true;
    const ch0 = inp[0];
    const ch1 = inp.length > 1 && inp[1] ? inp[1] : ch0;
    const n = ch0.length;
    let off = 0;
    while (off < n) {
      const take = Math.min(n - off, this.chunkFrames - this.fill);
      for (let i = 0; i < take; i++) {
        const l = ch0[off + i];
        const r = ch1[off + i];
        this.bufL[this.fill + i] = l;
        this.bufR[this.fill + i] = r;
        const v = (l + r) * 0.5;
        this.sum += v * v;
        const a = v < 0 ? -v : v;
        if (a > this.peak) this.peak = a;
      }
      this.fill += take;
      off += take;
      if (this.fill >= this.chunkFrames) {
        const l = this.bufL;
        const r = this.bufR;
        const rms = Math.sqrt(this.sum / this.chunkFrames);
        const peak = this.peak;
        this.bufL = new Float32Array(this.chunkFrames);
        this.bufR = new Float32Array(this.chunkFrames);
        this.fill = 0;
        this.sum = 0;
        this.peak = 0;
        this.chunkIndex += 1;
        this.port.postMessage({ l, r, rms, peak, frames: this.chunkFrames, idx: this.chunkIndex }, [l.buffer, r.buffer]);
      }
    }
    return true;
  }
}

registerProcessor('capture-processor', CaptureProcessor);
