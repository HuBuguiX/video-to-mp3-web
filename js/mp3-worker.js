'use strict';

importScripts('../vendor/lamejs.iife.js');

self.onmessage = function (e) {
  const { jobId, channels, sampleRate, bitrateKbps, leftBuffer, rightBuffer } = e.data;
  try {
    const left = new Int16Array(leftBuffer);
    const right = channels > 1 && rightBuffer ? new Int16Array(rightBuffer) : null;
    const totalSamples = left.length;

    const encoder = new lamejs.Mp3Encoder(channels, sampleRate, bitrateKbps);
    const mp3Chunks = [];
    const blockSize = 1152 * 16; // 每块 ~0.4s，兼顾性能与平滑进度回报
    let lastReportedPct = -1;

    for (let i = 0; i < totalSamples; i += blockSize) {
      const end = Math.min(i + blockSize, totalSamples);
      const leftChunk = left.subarray(i, end);
      let mp3buf;
      if (channels === 1) {
        mp3buf = encoder.encodeBuffer(leftChunk);
      } else {
        const rightChunk = right.subarray(i, end);
        mp3buf = encoder.encodeBuffer(leftChunk, rightChunk);
      }
      if (mp3buf && mp3buf.length > 0) {
        mp3Chunks.push(new Uint8Array(mp3buf.buffer, mp3buf.byteOffset, mp3buf.byteLength));
      }

      const pct = Math.min(99, Math.floor((end / totalSamples) * 100));
      if (pct !== lastReportedPct) {
        lastReportedPct = pct;
        self.postMessage({ type: 'progress', jobId, progress: pct / 100 });
      }
    }

    const tail = encoder.flush();
    if (tail && tail.length > 0) {
      mp3Chunks.push(new Uint8Array(tail.buffer, tail.byteOffset, tail.byteLength));
    }

    // 合并为单个 ArrayBuffer 零拷贝传回主线程
    let totalBytes = 0;
    for (const c of mp3Chunks) totalBytes += c.byteLength;
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const c of mp3Chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }

    self.postMessage(
      { type: 'done', jobId, mp3Buffer: merged.buffer, byteLength: totalBytes },
      [merged.buffer]
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId,
      message: (err && err.message) ? err.message : 'MP3 编码失败'
    });
  }
};
