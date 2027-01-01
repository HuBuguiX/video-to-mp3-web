(function () {
  'use strict';

  const TrimMath = window.TrimMath;
  const SourceManager = window.SourceManager;

  const PREF_TRIM_END = 'v2mp3_trim_end_sec';
  const PREF_TRIM_START = 'v2mp3_trim_start_sec';
  const PREF_IOS_TIP_DISMISSED = 'v2mp3_ios_tip_dismissed';

  // DOM 节点
  const el = {
    // 下载源模块
    sourceBadge: document.getElementById('sourceBadge'),
    btnOpenDownloader: document.getElementById('btnOpenDownloader'),
    downloaderName: document.getElementById('downloaderName'),
    downloaderUrl: document.getElementById('downloaderUrl'),
    btnSwitchSource: document.getElementById('btnSwitchSource'),
    btnToggleSources: document.getElementById('btnToggleSources'),
    sourceDrawer: document.getElementById('sourceDrawer'),
    sourceList: document.getElementById('sourceList'),
    btnReprobeSources: document.getElementById('btnReprobeSources'),
    btnDiscoverNew: document.getElementById('btnDiscoverNew'),
    customUrlInput: document.getElementById('customUrlInput'),
    btnAddCustomSource: document.getElementById('btnAddCustomSource'),
    sourceUpdatedHint: document.getElementById('sourceUpdatedHint'),

    // 裁剪与转换模块
    btnTrimMinus: document.getElementById('btnTrimMinus'),
    btnTrimPlus: document.getElementById('btnTrimPlus'),
    tvTrimValue: document.getElementById('tvTrimValue'),
    presetChips: Array.from(document.querySelectorAll('.preset-chip')),
    btnToggleStartTrim: document.getElementById('btnToggleStartTrim'),
    startTrimRow: document.getElementById('startTrimRow'),
    btnStartMinus: document.getElementById('btnStartMinus'),
    btnStartPlus: document.getElementById('btnStartPlus'),
    tvStartValue: document.getElementById('tvStartValue'),

    btnPickVideo: document.getElementById('btnPickVideo'),
    pickLocationHint: document.getElementById('pickLocationHint'),
    fileInput: document.getElementById('videoFileInput'),

    cardProgress: document.getElementById('cardProgress'),
    tvProgressTitle: document.getElementById('tvProgressTitle'),
    tvProgressPercent: document.getElementById('tvProgressPercent'),
    progressFill: document.getElementById('progressFill'),
    tvProgressDetail: document.getElementById('tvProgressDetail'),
    btnCancelConvert: document.getElementById('btnCancelConvert'),

    cardBanner: document.getElementById('cardBanner'),
    tvBannerText: document.getElementById('tvBannerText'),
    btnCloseBanner: document.getElementById('btnCloseBanner'),

    cardEmpty: document.getElementById('cardEmpty'),
    recordsList: document.getElementById('recordsList'),

    // 弹窗
    modalOverlay: document.getElementById('modalOverlay'),
    modalTitle: document.getElementById('modalTitle'),
    modalDesc: document.getElementById('modalDesc'),
    modalInput: document.getElementById('modalInput'),
    modalCancel: document.getElementById('modalCancel'),
    modalConfirm: document.getElementById('modalConfirm'),

    // iOS 提示
    iosTip: document.getElementById('iosTip'),
    btnCloseIosTip: document.getElementById('btnCloseIosTip'),
    toast: document.getElementById('toast')
  };

  // 应用状态
  const state = {
    trimEndSeconds: loadSavedNumber(PREF_TRIM_END, TrimMath.DEFAULT_TRIM_END_SECONDS),
    trimStartSeconds: loadSavedNumber(PREF_TRIM_START, 0),
    isConverting: false,
    cancelRequested: false,
    activeWorker: null,
    records: [], // { id, baseName, blob, blobUrl, durationSec, trimStartSec, trimEndSec, sizeBytes, bitrateKbps }
    playingId: null,
    playingTail: false
  };

  // 共享 Audio 播放器（保证同一时刻只播一首且适配 iOS 同步点击触发）
  const audioPlayer = new Audio();
  audioPlayer.preload = 'metadata';
  let pendingTailSeek = false;
  let toastTimer = null;

  function loadSavedNumber(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      if (v === null) return fallback;
      const num = Number(v);
      return Number.isFinite(num) ? TrimMath.normalizeSeconds(num) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveNumber(key, value) {
    try {
      localStorage.setItem(key, String(TrimMath.normalizeSeconds(value)));
    } catch (_) {}
  }

  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2600);
  }

  function showBanner(text, isWarning) {
    el.cardBanner.hidden = false;
    el.cardBanner.className = 'card banner-card ' + (isWarning ? 'banner-warn' : 'banner-ok');
    el.tvBannerText.textContent = text;
  }

  function hideBanner() {
    el.cardBanner.hidden = true;
  }

  // ===== 模态输入框 =====
  let modalHandler = null;
  function openInputModal({ title, desc, value, inputType, placeholder, onConfirm }) {
    el.modalTitle.textContent = title;
    el.modalDesc.textContent = desc || '';
    el.modalDesc.hidden = !desc;
    el.modalInput.type = inputType || 'text';
    el.modalInput.inputMode = inputType === 'number' ? 'decimal' : 'text';
    el.modalInput.value = value ?? '';
    el.modalInput.placeholder = placeholder || '';
    modalHandler = onConfirm;
    el.modalOverlay.hidden = false;
    setTimeout(() => {
      el.modalInput.focus();
      el.modalInput.select();
    }, 50);
  }

  function closeModal() {
    el.modalOverlay.hidden = true;
    modalHandler = null;
  }

  el.modalCancel.addEventListener('click', closeModal);
  el.modalOverlay.addEventListener('click', (e) => {
    if (e.target === el.modalOverlay) closeModal();
  });
  el.modalConfirm.addEventListener('click', () => {
    if (modalHandler) {
      const keepOpen = modalHandler(el.modalInput.value);
      if (keepOpen !== true) closeModal();
    } else {
      closeModal();
    }
  });
  el.modalInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el.modalConfirm.click();
  });

  // ===== 第 1 步：下载源自动容错与管理 =====
  const sourceManager = new SourceManager(renderSourceSnapshot);

  function renderSourceSnapshot(snap) {
    const active = snap.activeSource;
    if (active) {
      el.btnOpenDownloader.href = active.url;
      el.downloaderName.textContent = active.name;
      el.downloaderUrl.textContent = active.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
    }
    el.btnDiscoverNew.href = snap.discoverySearchUrl;

    if (snap.isProbing) {
      el.sourceBadge.textContent = '检测入口...';
      el.sourceBadge.className = 'status-dot checking';
    } else if (snap.activeProbe && snap.activeProbe.state === 'up') {
      el.sourceBadge.textContent = snap.isPrimaryActive
        ? '● 主入口可用'
        : '● 已切备用入口';
      el.sourceBadge.className = 'status-dot up';
    } else if (snap.upCount === 0) {
      el.sourceBadge.textContent = '● 入口暂不可达';
      el.sourceBadge.className = 'status-dot down';
    } else {
      el.sourceBadge.textContent = '● 入口已就绪';
      el.sourceBadge.className = 'status-dot up';
    }

    if (snap.updatedAt) {
      el.sourceUpdatedHint.textContent = `源清单更新：${snap.updatedAt.slice(0, 10)}`;
    }

    // 渲染展开后的源列表
    el.sourceList.innerHTML = '';
    for (const s of snap.sources) {
      const row = document.createElement('div');
      row.className = 'source-item' + (s.isActive ? ' active' : '');

      const info = document.createElement('div');
      info.className = 'source-item-info';

      const title = document.createElement('div');
      title.className = 'source-item-title';
      title.textContent = s.name;

      const meta = document.createElement('div');
      meta.className = 'source-item-meta';
      const pState = s.probe.state;
      let statusLabel = '待检测';
      if (pState === 'checking') statusLabel = '检测中...';
      else if (pState === 'up') statusLabel = `可用 ${s.probe.latencyMs || ''}ms`;
      else if (pState === 'down') statusLabel = '连接超时/不可达';
      else if (pState === 'reported') statusLabel = '已跳过';
      meta.textContent = `${statusLabel} · ${s.url.replace(/^https?:\/\//, '')}`;

      info.appendChild(title);
      info.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'source-item-actions';

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'mini-btn ' + (s.isActive ? 'mini-btn-active' : '');
      useBtn.textContent = s.isActive ? '当前使用' : '用这个';
      useBtn.addEventListener('click', () => {
        sourceManager.selectSourceById(s.id);
        showToast(`已切换为：${s.name}`);
      });
      actions.appendChild(useBtn);

      if (s.origin === 'custom') {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'mini-btn mini-btn-danger';
        delBtn.textContent = '删';
        delBtn.addEventListener('click', () => sourceManager.removeCustomSource(s.id));
        actions.appendChild(delBtn);
      }

      row.appendChild(info);
      row.appendChild(actions);
      el.sourceList.appendChild(row);
    }
  }

  el.btnSwitchSource.addEventListener('click', () => {
    const res = sourceManager.reportCurrentBrokenAndSwitch();
    if (res.exhausted) {
      el.sourceDrawer.hidden = false;
      showToast('预设入口已试完，请点下方「自动搜最新下载站」或手动填入新网址');
    } else if (res.nextSource) {
      showToast(`已自动切换到：${res.nextSource.name}`);
      window.open(res.nextSource.url, '_blank', 'noopener');
    }
  });

  el.btnToggleSources.addEventListener('click', () => {
    el.sourceDrawer.hidden = !el.sourceDrawer.hidden;
    el.btnToggleSources.textContent = el.sourceDrawer.hidden ? '管理 / 找新入口' : '收起入口列表';
  });

  el.btnReprobeSources.addEventListener('click', async () => {
    showToast('正在重新检测全部入口...');
    await sourceManager.resetAndReprobe();
    showToast('入口检测完成');
  });

  el.btnAddCustomSource.addEventListener('click', () => {
    const raw = el.customUrlInput.value;
    const res = sourceManager.addCustomSource(raw, '');
    if (!res.ok) {
      showToast(res.error);
      return;
    }
    el.customUrlInput.value = '';
    showToast('已添加并设为优先下载入口');
  });

  // ===== 第 2 步：裁剪秒数控制 =====
  function setTrimEnd(val) {
    state.trimEndSeconds = TrimMath.normalizeSeconds(val);
    saveNumber(PREF_TRIM_END, state.trimEndSeconds);
    renderTrimControls();
  }

  function setTrimStart(val) {
    state.trimStartSeconds = TrimMath.normalizeSeconds(val);
    saveNumber(PREF_TRIM_START, state.trimStartSeconds);
    renderTrimControls();
  }

  function renderTrimControls() {
    el.tvTrimValue.textContent = state.trimEndSeconds <= 0
      ? '不去尾'
      : `${TrimMath.formatSeconds(state.trimEndSeconds)} 秒`;
    el.btnTrimMinus.disabled = state.trimEndSeconds <= 0;

    for (const chip of el.presetChips) {
      const v = Number(chip.dataset.sec);
      chip.classList.toggle('selected', Math.abs(state.trimEndSeconds - v) < 0.001);
    }

    el.tvStartValue.textContent = state.trimStartSeconds <= 0
      ? '0 秒（不裁）'
      : `${TrimMath.formatSeconds(state.trimStartSeconds)} 秒`;
    el.btnStartMinus.disabled = state.trimStartSeconds <= 0;
    el.btnToggleStartTrim.textContent = state.trimStartSeconds > 0
      ? `录屏去开头：当前 ${TrimMath.formatSeconds(state.trimStartSeconds)} 秒 ▾`
      : '录屏用：需要去掉视频开头几秒？ ▾';
  }

  el.btnTrimMinus.addEventListener('click', () => setTrimEnd(state.trimEndSeconds - 0.5));
  el.btnTrimPlus.addEventListener('click', () => setTrimEnd(state.trimEndSeconds + 0.5));
  el.tvTrimValue.addEventListener('click', () => {
    openInputModal({
      title: '设置去掉视频结尾秒数',
      desc: '输入要去掉末尾的秒数（支持小数，如 2.5；填 0 表示完整保留）：',
      value: TrimMath.formatSeconds(state.trimEndSeconds),
      inputType: 'number',
      placeholder: '例如 3',
      onConfirm: (raw) => {
        const parsed = Number(String(raw).trim());
        if (!Number.isFinite(parsed) || parsed < 0) {
          showToast('请输入大于或等于 0 的数字');
          return true;
        }
        setTrimEnd(parsed);
      }
    });
  });

  for (const chip of el.presetChips) {
    chip.addEventListener('click', () => setTrimEnd(Number(chip.dataset.sec)));
  }

  el.btnToggleStartTrim.addEventListener('click', () => {
    el.startTrimRow.hidden = !el.startTrimRow.hidden;
  });
  el.btnStartMinus.addEventListener('click', () => setTrimStart(state.trimStartSeconds - 0.5));
  el.btnStartPlus.addEventListener('click', () => setTrimStart(state.trimStartSeconds + 0.5));
  el.tvStartValue.addEventListener('click', () => {
    openInputModal({
      title: '设置去掉视频开头秒数',
      desc: '主要用于去掉手机录屏开头多余的 1～2 秒，平时保持 0 即可：',
      value: TrimMath.formatSeconds(state.trimStartSeconds),
      inputType: 'number',
      placeholder: '例如 0 或 1.5',
      onConfirm: (raw) => {
        const parsed = Number(String(raw).trim());
        if (!Number.isFinite(parsed) || parsed < 0) {
          showToast('请输入大于或等于 0 的数字');
          return true;
        }
        setTrimStart(parsed);
      }
    });
  });

  // ===== 核心转码管线：AudioContext 解码 + Web Worker LAME CBR 编码 =====
  el.btnPickVideo.addEventListener('click', () => {
    if (state.isConverting) {
      showToast('正在转换中，请稍等这一批转完');
      return;
    }
    el.fileInput.value = '';
    el.fileInput.click();
  });

  el.fileInput.addEventListener('change', () => {
    const files = Array.from(el.fileInput.files || []);
    if (files.length > 0) {
      convertFilesBatch(files);
    }
  });

  el.btnCancelConvert.addEventListener('click', () => {
    if (!state.isConverting) return;
    state.cancelRequested = true;
    if (state.activeWorker) {
      state.activeWorker.terminate();
      state.activeWorker = null;
    }
  });

  function updateProgressUI(visible, currentIndex, totalCount, name, pct, stageLabel) {
    el.cardProgress.hidden = !visible;
    el.btnPickVideo.classList.toggle('disabled', visible);
    if (!visible) return;
    el.tvProgressTitle.textContent = totalCount > 1
      ? `正在转换（${currentIndex}/${totalCount}）`
      : '正在转换';
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    el.tvProgressPercent.textContent = `${clamped}%`;
    el.progressFill.style.width = `${clamped}%`;
    el.tvProgressDetail.textContent = stageLabel ? `${name} · ${stageLabel}` : name;
  }

  async function decodeVideoAudio(file) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('当前浏览器不支持音频解码，请使用 Safari 或 Chrome 打开');
    }
    const arrayBuffer = await file.arrayBuffer();
    const ctx = new AudioCtx();
    try {
      // 兼容新旧 Safari 的 decodeAudioData Promise / Callback
      const audioBuffer = await new Promise((resolve, reject) => {
        const ret = ctx.decodeAudioData(arrayBuffer, resolve, reject);
        if (ret && typeof ret.then === 'function') {
          ret.then(resolve, reject);
        }
      });
      return audioBuffer;
    } catch (_) {
      throw new Error('无法读取该视频的声音轨道（格式暂不支持或文件无声音）');
    } finally {
      try {
        await ctx.close();
      } catch (_) {}
    }
  }

  function encodePcmInWorker({ channels, sampleRate, bitrateKbps, left, right, onProgress }) {
    return new Promise((resolve, reject) => {
      const worker = new Worker('./js/mp3-worker.js');
      state.activeWorker = worker;
      const jobId = Date.now() + Math.random();

      worker.onmessage = (ev) => {
        const msg = ev.data || {};
        if (msg.jobId !== jobId) return;
        if (msg.type === 'progress') {
          onProgress(msg.progress);
        } else if (msg.type === 'done') {
          state.activeWorker = null;
          worker.terminate();
          resolve(new Blob([msg.mp3Buffer], { type: 'audio/mpeg' }));
        } else if (msg.type === 'error') {
          state.activeWorker = null;
          worker.terminate();
          reject(new Error(msg.message || 'MP3 编码失败'));
        }
      };

      worker.onerror = (err) => {
        state.activeWorker = null;
        worker.terminate();
        reject(new Error((err && err.message) || '编码线程异常'));
      };

      const transfers = [left.buffer];
      if (right) transfers.push(right.buffer);
      worker.postMessage(
        {
          jobId,
          channels,
          sampleRate,
          bitrateKbps,
          leftBuffer: left.buffer,
          rightBuffer: right ? right.buffer : null
        },
        transfers
      );
    });
  }

  async function convertSingleFile(file, index, total, trimStartSec, trimEndSec) {
    const baseName = TrimMath.sanitizeBaseName(
      file.name,
      `视频音频_${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}`
    );

    updateProgressUI(true, index, total, baseName, 5, '正在提取声音...');
    const audioBuffer = await decodeVideoAudio(file);
    if (state.cancelRequested) throw new Error('CANCELLED');

    const sampleRate = audioBuffer.sampleRate;
    const totalDurationSec = audioBuffer.duration;
    const range = TrimMath.computeTrimRange(totalDurationSec, trimStartSec, trimEndSec, sampleRate);
    if (!range.valid) {
      throw new Error(
        `《${baseName}》全长仅 ${TrimMath.formatSeconds(totalDurationSec)} 秒，不超过要去掉的时长，已跳过。`
      );
    }

    updateProgressUI(true, index, total, baseName, 18, '正在裁剪片尾...');
    const chArrays = [];
    for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
      chArrays.push(audioBuffer.getChannelData(c));
    }

    const pcm = TrimMath.extractTrimmedInt16Channels(
      chArrays,
      range.startFrame,
      range.frameCount,
      sampleRate,
      range.startSec > 0,
      range.endSec > 0
    );
    const bitrateKbps = TrimMath.chooseRecommendedBitrateKbps(pcm.channels);

    const blob = await encodePcmInWorker({
      channels: pcm.channels,
      sampleRate,
      bitrateKbps,
      left: pcm.left,
      right: pcm.right,
      onProgress: (p) => {
        // 20% ~ 99% 分配给 MP3 编码
        updateProgressUI(true, index, total, baseName, 20 + p * 79, '正在转成 MP3...');
      }
    });

    if (state.cancelRequested) throw new Error('CANCELLED');
    updateProgressUI(true, index, total, baseName, 100, '完成');

    const blobUrl = URL.createObjectURL(blob);
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      baseName: makeUniqueBaseName(baseName),
      blob,
      blobUrl,
      durationSec: range.keepSec,
      trimStartSec: range.startSec,
      trimEndSec: range.endSec,
      sizeBytes: blob.size,
      bitrateKbps
    };
  }

  function makeUniqueBaseName(base) {
    const existing = new Set(state.records.map((r) => r.baseName));
    if (!existing.has(base)) return base;
    let i = 1;
    while (existing.has(`${base} (${i})`) && i < 200) i++;
    return `${base} (${i})`;
  }

  async function convertFilesBatch(files) {
    state.isConverting = true;
    state.cancelRequested = false;
    hideBanner();

    let successCount = 0;
    const errors = [];

    for (let i = 0; i < files.length; i++) {
      if (state.cancelRequested) break;
      try {
        const rec = await convertSingleFile(
          files[i],
          i + 1,
          files.length,
          state.trimStartSeconds,
          state.trimEndSeconds
        );
        state.records.unshift(rec);
        renderRecords();
        successCount++;
      } catch (err) {
        if (state.cancelRequested || (err && err.message === 'CANCELLED')) {
          break;
        }
        errors.push((err && err.message) ? err.message : `转换《${files[i].name}》失败`);
      }
    }

    state.isConverting = false;
    updateProgressUI(false);

    if (state.cancelRequested) {
      showBanner(
        successCount > 0 ? `已停止转换（前面已转好的 ${successCount} 首已保留）。` : '已停止转换。',
        true
      );
    } else if (successCount > 0 && errors.length === 0) {
      showBanner(
        `已完成 ${successCount} 首！点下方「听结尾」确认片尾干净，再点「发微信 / 保存」。`,
        false
      );
    } else if (successCount > 0 && errors.length > 0) {
      showBanner(`完成 ${successCount} 首，跳过 ${errors.length} 首：\n${errors.join('\n')}`, true);
    } else {
      showBanner(errors.join('\n') || '没有可转换的视频。', true);
    }
  }

  // ===== 试听与「听结尾 5 秒」（iOS Safari 同步手势兼容） =====
  function stopPlayback() {
    pendingTailSeek = false;
    audioPlayer.pause();
    audioPlayer.removeAttribute('src');
    audioPlayer.load();
    state.playingId = null;
    state.playingTail = false;
    renderRecords();
  }

  function applyPendingTailSeek() {
    if (!pendingTailSeek) return;
    if (Number.isFinite(audioPlayer.duration) && audioPlayer.duration > 0) {
      pendingTailSeek = false;
      audioPlayer.currentTime = Math.max(0, audioPlayer.duration - 5);
    }
  }

  audioPlayer.addEventListener('loadedmetadata', applyPendingTailSeek);
  audioPlayer.addEventListener('canplay', applyPendingTailSeek);
  audioPlayer.addEventListener('ended', stopPlayback);
  audioPlayer.addEventListener('timeupdate', () => {
    if (!state.playingId) return;
    const bar = document.querySelector(`[data-playbar-id="${state.playingId}"]`);
    if (!bar) return;
    const fill = bar.querySelector('.play-fill');
    const timeText = bar.querySelector('.play-time');
    const dur = Number.isFinite(audioPlayer.duration) && audioPlayer.duration > 0
      ? audioPlayer.duration
      : 1;
    const cur = Math.max(0, audioPlayer.currentTime || 0);
    if (fill) fill.style.width = `${Math.min(100, (cur / dur) * 100)}%`;
    if (timeText) {
      const prefix = state.playingTail ? '结尾 ' : '';
      timeText.textContent = `${prefix}${TrimMath.formatDurationClock(cur)} / ${TrimMath.formatDurationClock(dur)}`;
    }
  });

  function playRecord(rec, tailOnly) {
    if (state.playingId === rec.id && !tailOnly && !state.playingTail) {
      stopPlayback();
      return;
    }

    const sameTrack = state.playingId === rec.id && audioPlayer.src === rec.blobUrl;
    state.playingId = rec.id;
    state.playingTail = tailOnly;

    if (!sameTrack) {
      audioPlayer.src = rec.blobUrl;
    }

    if (tailOnly) {
      if (audioPlayer.readyState >= 1 && Number.isFinite(audioPlayer.duration)) {
        pendingTailSeek = false;
        audioPlayer.currentTime = Math.max(0, audioPlayer.duration - 5);
      } else {
        pendingTailSeek = true;
      }
    } else {
      pendingTailSeek = false;
      if (sameTrack) audioPlayer.currentTime = 0;
    }

    // 同步点击事件栈内直接 play()，避免 iOS Safari 拦截自动播放
    const p = audioPlayer.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        showToast('请再点一次播放按钮');
      });
    }
    renderRecords();
  }

  // ===== 改名 / 发微信分享 / 下载保存 / 删除 =====
  function renameRecord(rec) {
    openInputModal({
      title: '给歌曲改名',
      desc: '输入新歌名（不用写 .mp3）：',
      value: rec.baseName,
      inputType: 'text',
      placeholder: '例如 护花使者',
      onConfirm: (raw) => {
        const clean = TrimMath.sanitizeBaseName(raw, '');
        if (!clean) {
          showToast('歌名不能为空');
          return true;
        }
        rec.baseName = clean;
        renderRecords();
        showToast(`已改名为《${clean}》`);
      }
    });
  }

  function triggerBlobDownload(rec) {
    const a = document.createElement('a');
    a.href = rec.blobUrl;
    a.download = `${rec.baseName}.mp3`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`已开始保存《${rec.baseName}.mp3》`);
  }

  async function shareOrSaveRecord(rec) {
    const fileName = `${rec.baseName}.mp3`;
    if (canUseNativeShare()) {
      try {
        const file = new File([rec.blob], fileName, { type: 'audio/mpeg' });
        await navigator.share({
          files: [file],
          title: rec.baseName
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return; // 用户自己点了取消分享，不报错
        }
      }
    }
    triggerBlobDownload(rec);
  }

  function deleteRecord(rec) {
    if (state.playingId === rec.id) stopPlayback();
    URL.revokeObjectURL(rec.blobUrl);
    state.records = state.records.filter((r) => r.id !== rec.id);
    renderRecords();
    showToast('已移除');
  }

  function canUseNativeShare() {
    // 仅在移动端（iOS / Android）优先拉起原生分享菜单发微信/存文件；桌面端直接下载 MP3 更符合直觉
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
    if (!isMobile || !navigator.share || !navigator.canShare || typeof File !== 'function') return false;
    try {
      return navigator.canShare({ files: [new File([''], 't.mp3', { type: 'audio/mpeg' })] });
    } catch (_) {
      return false;
    }
  }

  function renderRecords() {
    el.cardEmpty.hidden = state.records.length > 0;
    el.recordsList.innerHTML = '';
    const shareLabel = canUseNativeShare() ? '发微信/存' : '保存MP3';

    for (const rec of state.records) {
      const card = document.createElement('div');
      card.className = 'card record-card';

      const head = document.createElement('div');
      head.className = 'record-head';
      const title = document.createElement('div');
      title.className = 'record-title';
      title.textContent = rec.baseName;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'text-link-btn';
      del.textContent = '删除';
      del.addEventListener('click', () => deleteRecord(rec));
      head.appendChild(title);
      head.appendChild(del);

      const meta = document.createElement('div');
      meta.className = 'record-meta';
      const trimParts = [];
      if (rec.trimStartSec > 0) trimParts.push(`去头${TrimMath.formatSeconds(rec.trimStartSec)}秒`);
      if (rec.trimEndSec > 0) trimParts.push(`去尾${TrimMath.formatSeconds(rec.trimEndSec)}秒`);
      const trimText = trimParts.length > 0 ? trimParts.join('+') : '完整保留';
      meta.textContent = `${TrimMath.formatDurationClock(rec.durationSec)} · ${trimText} · ${TrimMath.formatFileSize(rec.sizeBytes)}`;

      card.appendChild(head);
      card.appendChild(meta);

      const isPlayingThis = state.playingId === rec.id;
      if (isPlayingThis) {
        const playBar = document.createElement('div');
        playBar.className = 'play-bar';
        playBar.setAttribute('data-playbar-id', rec.id);
        playBar.innerHTML = `
          <div class="play-track"><div class="play-fill"></div></div>
          <span class="play-time">${state.playingTail ? '结尾 ' : ''}00:00 / ${TrimMath.formatDurationClock(rec.durationSec)}</span>
        `;
        card.appendChild(playBar);
      }

      const actions = document.createElement('div');
      actions.className = 'record-actions';

      const btnPlay = document.createElement('button');
      btnPlay.type = 'button';
      btnPlay.className = 'act-btn act-play';
      btnPlay.textContent = isPlayingThis ? '停止' : '播放';
      btnPlay.addEventListener('click', () => playRecord(rec, false));

      const btnTail = document.createElement('button');
      btnTail.type = 'button';
      btnTail.className = 'act-btn act-tail';
      btnTail.textContent = '听结尾';
      btnTail.addEventListener('click', () => playRecord(rec, true));

      const btnRename = document.createElement('button');
      btnRename.type = 'button';
      btnRename.className = 'act-btn act-rename';
      btnRename.textContent = '改名';
      btnRename.addEventListener('click', () => renameRecord(rec));

      const btnShare = document.createElement('button');
      btnShare.type = 'button';
      btnShare.className = 'act-btn act-share';
      btnShare.textContent = shareLabel;
      btnShare.addEventListener('click', () => shareOrSaveRecord(rec));

      actions.appendChild(btnPlay);
      actions.appendChild(btnTail);
      actions.appendChild(btnRename);
      actions.appendChild(btnShare);
      card.appendChild(actions);

      el.recordsList.appendChild(card);
    }
  }

  // ===== 按手机系统精准提示“刚下载的视频在哪找” =====
  function renderPickLocationHint() {
    if (!el.pickLocationHint) return;
    const ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/i.test(ua)) {
      el.pickLocationHint.innerHTML =
        '刚从网页下载的视频在<strong>「选取文件 → 下载」</strong>（或「最近项目」第一条）；相册里的视频选<strong>「照片图库」</strong>。';
    } else if (/Android/i.test(ua)) {
      el.pickLocationHint.innerHTML =
        '刚从网页下载的视频在<strong>「最近」</strong>第一条，或<strong>「下载 / Download」</strong>文件夹里（不会都在相册里）。';
    } else {
      el.pickLocationHint.innerHTML =
        '刚从网页下载的视频默认在<strong>「下载 (Downloads)」</strong>文件夹里；手机上选<strong>「选取文件 → 下载」</strong>或<strong>「最近」</strong>第一条即可找到。';
    }
  }

  // ===== iOS 添加到主屏幕提示 + Service Worker 注册 =====
  function maybeShowIosInstallTip() {
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const isStandalone = window.navigator.standalone === true ||
      window.matchMedia('(display-mode: standalone)').matches;
    const dismissed = localStorage.getItem(PREF_IOS_TIP_DISMISSED) === '1';
    if (isIos && !isStandalone && !dismissed) {
      el.iosTip.hidden = false;
    }
  }

  el.btnCloseIosTip.addEventListener('click', () => {
    el.iosTip.hidden = true;
    try {
      localStorage.setItem(PREF_IOS_TIP_DISMISSED, '1');
    } catch (_) {}
  });

  el.btnCloseBanner.addEventListener('click', hideBanner);

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // 初始渲染
  renderTrimControls();
  renderPickLocationHint();
  renderRecords();
  maybeShowIosInstallTip();
  sourceManager.initAndProbe();
})();
