// 纯算法与工具函数模块（浏览器全局与 Node 单元测试共用）
(function (root) {
  'use strict';

  const DEFAULT_TRIM_END_SECONDS = 3.0;
  const MAX_TRIM_SECONDS = 600.0;
  const TAIL_FADE_MS = 20.0;

  function normalizeSeconds(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const clamped = Math.min(n, MAX_TRIM_SECONDS);
    return Math.round(clamped * 100) / 100;
  }

  function computeTrimRange(totalDurationSec, trimStartSec, trimEndSec, sampleRate) {
    const startSec = normalizeSeconds(trimStartSec);
    const endSec = normalizeSeconds(trimEndSec);
    const keepSec = totalDurationSec - startSec - endSec;
    if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0 || keepSec <= 0) {
      return {
        valid: false,
        startSec,
        endSec,
        keepSec: Math.max(0, keepSec),
        startFrame: 0,
        endFrame: 0,
        frameCount: 0
      };
    }
    const totalFrames = Math.round(totalDurationSec * sampleRate);
    const startFrame = Math.min(totalFrames, Math.round(startSec * sampleRate));
    const endFrame = Math.max(startFrame, totalFrames - Math.round(endSec * sampleRate));
    const frameCount = endFrame - startFrame;
    return {
      valid: frameCount > 0,
      startSec,
      endSec,
      keepSec: frameCount / sampleRate,
      startFrame,
      endFrame,
      frameCount
    };
  }

  function chooseRecommendedBitrateKbps(channels) {
    return channels <= 1 ? 128 : 192;
  }

  function floatToInt16(sample) {
    const s = Math.max(-1, Math.min(1, sample));
    return s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }

  /**
   * 将 Float32 通道切片（支持单声道、立体声、5.1 下混）转换为裁剪后的 Int16 PCM，
   * 并在裁剪开头/结尾时施加 20ms 柔和淡入淡出防爆音。
   */
  function extractTrimmedInt16Channels(channelArrays, startFrame, frameCount, sampleRate, fadeIn, fadeOut) {
    const inChannels = channelArrays.length;
    const outChannels = inChannels <= 1 ? 1 : 2;
    const fadeFramesDesired = Math.round((sampleRate * TAIL_FADE_MS) / 1000);
    const maxFade = Math.floor(frameCount / 4);
    const fadeInFrames = fadeIn ? Math.min(fadeFramesDesired, maxFade) : 0;
    const fadeOutFrames = fadeOut ? Math.min(fadeFramesDesired, maxFade) : 0;

    function gainAt(i) {
      let g = 1.0;
      if (fadeInFrames > 0 && i < fadeInFrames) {
        g = Math.min(g, i / fadeInFrames);
      }
      if (fadeOutFrames > 0 && i >= frameCount - fadeOutFrames) {
        const remaining = Math.max(0, frameCount - 1 - i);
        g = Math.min(g, remaining / fadeOutFrames);
      }
      return g;
    }

    if (outChannels === 1) {
      const src = channelArrays[0];
      const mono = new Int16Array(frameCount);
      for (let i = 0; i < frameCount; i++) {
        mono[i] = floatToInt16(src[startFrame + i] * gainAt(i));
      }
      return { channels: 1, left: mono, right: null };
    }

    const left = new Int16Array(frameCount);
    const right = new Int16Array(frameCount);
    const ch0 = channelArrays[0];
    const ch1 = channelArrays[1];

    if (inChannels === 2) {
      for (let i = 0; i < frameCount; i++) {
        const g = gainAt(i);
        const idx = startFrame + i;
        left[i] = floatToInt16(ch0[idx] * g);
        right[i] = floatToInt16(ch1[idx] * g);
      }
    } else {
      // 3+ 声道下混到立体声
      const ch2 = channelArrays[2];
      const ch4 = channelArrays[4];
      const ch5 = channelArrays[5];
      for (let i = 0; i < frameCount; i++) {
        const g = gainAt(i);
        const idx = startFrame + i;
        let l = ch0[idx];
        let r = ch1[idx];
        const c = ch2 ? ch2[idx] : 0;
        if (ch4) l += 0.5 * ch4[idx];
        if (ch5) r += 0.5 * ch5[idx];
        left[i] = floatToInt16((l + 0.7071 * c) * 0.75 * g);
        right[i] = floatToInt16((r + 0.7071 * c) * 0.75 * g);
      }
    }
    return { channels: 2, left, right };
  }

  function sanitizeBaseName(rawName, fallback) {
    const fb = fallback || '视频音频';
    if (!rawName || typeof rawName !== 'string') return fb;
    let name = rawName.trim();
    const lastDot = name.lastIndexOf('.');
    if (lastDot >= 0 && lastDot >= name.length - 6) {
      name = name.slice(0, lastDot);
    }
    name = name
      .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/^[ ._]+|[ ._]+$/g, '');
    if (name.length > 80) {
      name = name.slice(0, 80).replace(/^[ ._]+|[ ._]+$/g, '');
    }
    return name || fb;
  }

  function formatSeconds(sec) {
    const norm = normalizeSeconds(sec);
    if (Number.isInteger(norm)) return String(norm);
    return norm.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  function formatDurationClock(durationSec) {
    const totalSec = Math.max(0, Math.round(durationSec || 0));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const pad = (v) => String(v).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${Math.round(kb)} KB`;
    return `${(kb / 1024).toFixed(1)} MB`;
  }

  const api = {
    DEFAULT_TRIM_END_SECONDS,
    MAX_TRIM_SECONDS,
    TAIL_FADE_MS,
    normalizeSeconds,
    computeTrimRange,
    chooseRecommendedBitrateKbps,
    extractTrimmedInt16Channels,
    sanitizeBaseName,
    formatSeconds,
    formatDurationClock,
    formatFileSize
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.TrimMath = api;
  }
})(typeof self !== 'undefined' ? self : globalThis);
