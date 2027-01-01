// 下载源自动检测、故障转移与自定义扩展管理器
(function (root) {
  'use strict';

  const STORAGE_KEY_CUSTOM = 'v2mp3_custom_sources_v1';
  const STORAGE_KEY_FAILED = 'v2mp3_session_failed_v1';
  const PROBE_TIMEOUT_MS = 3500;

  // 内置保底列表（离线或 sources.json 读取失败时兜底）
  const FALLBACK_MANIFEST = {
    schemaVersion: 1,
    updatedAt: '2027-01-01T10:50:00Z',
    discoveryQueries: [
      '微信视频号 在线下载 免费 支持移动端',
      '视频号分享链接 在线解析下载'
    ],
    sources: [
      {
        id: 'miuistore-sph',
        name: '视频号在线下载（主入口）',
        url: 'https://sph.miuistore.com/',
        platforms: ['视频号', '抖音', '快手', 'B站'],
        priority: 1,
        status: 'ok',
        origin: 'user-primary'
      },
      {
        id: 'convry-sph',
        name: '视频号新版下载（移动端官方镜像）',
        url: 'https://www.convry.com/video/sph/home',
        platforms: ['视频号', '抖音'],
        priority: 2,
        status: 'ok',
        origin: 'discovered-from-primary'
      },
      {
        id: 'vidoglo',
        name: '抖音 / 小红书 / B站 通用备用',
        url: 'https://www.vidoglo.com/',
        platforms: ['抖音', '小红书', 'B站'],
        priority: 3,
        status: 'ok',
        origin: 'verified-fallback'
      }
    ]
  };

  function normalizeHttpUrl(raw) {
    if (!raw || typeof raw !== 'string') return null;
    let text = raw.trim();
    if (!text) return null;
    if (!/^https?:\/\//i.test(text)) {
      text = 'https://' + text;
    }
    try {
      const u = new URL(text);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      return u.toString();
    } catch (_) {
      return null;
    }
  }

  class SourceManager {
    constructor(onUpdate) {
      this.onUpdate = onUpdate || function () {};
      this.manifest = FALLBACK_MANIFEST;
      this.customSources = this.loadCustomSources();
      this.sessionFailedIds = this.loadSessionFailed();
      this.probeResults = new Map(); // id -> { state: 'checking'|'up'|'down'|'reported', latencyMs }
      this.activeSource = null;
      this.isProbing = false;
    }

    loadCustomSources() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY_CUSTOM);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        return [];
      }
    }

    saveCustomSources() {
      try {
        localStorage.setItem(STORAGE_KEY_CUSTOM, JSON.stringify(this.customSources));
      } catch (_) {}
    }

    loadSessionFailed() {
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY_FAILED);
        const parsed = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(parsed) ? parsed : []);
      } catch (_) {
        return new Set();
      }
    }

    saveSessionFailed() {
      try {
        sessionStorage.setItem(STORAGE_KEY_FAILED, JSON.stringify(Array.from(this.sessionFailedIds)));
      } catch (_) {}
    }

    getAllSources() {
      const remote = (this.manifest && Array.isArray(this.manifest.sources))
        ? this.manifest.sources.filter((s) => s && s.url && s.status !== 'dead')
        : [];
      const merged = [];
      const seenUrls = new Set();

      // 用户手动添加的自定义入口排在最前
      for (const cs of this.customSources) {
        if (!seenUrls.has(cs.url)) {
          seenUrls.add(cs.url);
          merged.push(cs);
        }
      }
      const sortedRemote = remote.slice().sort((a, b) => (a.priority || 99) - (b.priority || 99));
      for (const rs of sortedRemote) {
        if (!seenUrls.has(rs.url)) {
          seenUrls.add(rs.url);
          merged.push(rs);
        }
      }
      return merged;
    }

    getDiscoverySearchUrl() {
      const queries = (this.manifest && Array.isArray(this.manifest.discoveryQueries) && this.manifest.discoveryQueries.length > 0)
        ? this.manifest.discoveryQueries
        : FALLBACK_MANIFEST.discoveryQueries;
      const year = new Date().getFullYear();
      const q = `${queries[0]} ${year}`;
      return `https://www.bing.com/search?q=${encodeURIComponent(q)}`;
    }

    async initAndProbe() {
      await this.fetchLatestManifest();
      this.pickBestActiveSource();
      this.emit();
      await this.probeAllSources();
    }

    async fetchLatestManifest() {
      try {
        const res = await fetch(`./sources.json?t=${Date.now()}`, { cache: 'no-store' });
        if (res && res.ok) {
          const data = await res.json();
          if (data && Array.isArray(data.sources) && data.sources.length > 0) {
            this.manifest = data;
          }
        }
      } catch (_) {
        // 离线时沿用内置或缓存清单
      }
    }

    async probeUrlReachable(url) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
      const t0 = performance.now();
      try {
        // no-cors 可检测 DNS/TLS/连接拒绝/超时等真实不可达故障
        await fetch(url, {
          method: 'GET',
          mode: 'no-cors',
          cache: 'no-store',
          credentials: 'omit',
          signal: controller.signal
        });
        clearTimeout(timer);
        return { ok: true, latencyMs: Math.round(performance.now() - t0) };
      } catch (_) {
        clearTimeout(timer);
        return { ok: false, latencyMs: null };
      }
    }

    async probeAllSources() {
      if (this.isProbing) return;
      this.isProbing = true;
      const list = this.getAllSources();
      for (const s of list) {
        if (this.sessionFailedIds.has(s.id)) {
          this.probeResults.set(s.id, { state: 'reported', latencyMs: null });
        } else {
          this.probeResults.set(s.id, { state: 'checking', latencyMs: null });
        }
      }
      this.emit();

      // 并行探测全部入口，最快确定可用项
      await Promise.all(
        list.map(async (s) => {
          if (this.sessionFailedIds.has(s.id)) return;
          const r = await this.probeUrlReachable(s.url);
          this.probeResults.set(s.id, {
            state: r.ok ? 'up' : 'down',
            latencyMs: r.latencyMs
          });
          this.pickBestActiveSource();
          this.emit();
        })
      );

      this.isProbing = false;
      this.pickBestActiveSource();
      this.emit();
    }

    pickBestActiveSource() {
      const list = this.getAllSources();
      if (list.length === 0) {
        this.activeSource = null;
        return null;
      }

      // 1. 优先选探测确认可用且未被用户标记失效的第一项
      for (const s of list) {
        if (this.sessionFailedIds.has(s.id)) continue;
        const p = this.probeResults.get(s.id);
        if (p && p.state === 'up') {
          this.activeSource = s;
          return s;
        }
      }

      // 2. 尚未探测完时选未被标坏的第一项
      for (const s of list) {
        if (this.sessionFailedIds.has(s.id)) continue;
        const p = this.probeResults.get(s.id);
        if (!p || p.state === 'checking') {
          this.activeSource = s;
          return s;
        }
      }

      // 3. 全部不可达时仍回退第一项（避免按钮完全失灵）
      this.activeSource = list[0];
      return list[0];
    }

    /**
     * 用户反馈“当前入口打不开/维护中”：标记当前站暂不可用并自动切到下一个可用站。
     */
    reportCurrentBrokenAndSwitch() {
      const current = this.activeSource;
      if (current) {
        this.sessionFailedIds.add(current.id);
        this.probeResults.set(current.id, { state: 'reported', latencyMs: null });
        this.saveSessionFailed();
      }

      const list = this.getAllSources();
      const remaining = list.filter((s) => !this.sessionFailedIds.has(s.id));
      if (remaining.length === 0) {
        // 全部都试过一轮后自动重置记录并提示可用搜索找新站
        this.sessionFailedIds.clear();
        this.saveSessionFailed();
        this.pickBestActiveSource();
        this.emit();
        return { switched: false, exhausted: true, nextSource: this.activeSource };
      }

      const next = this.pickBestActiveSource();
      this.emit();
      return { switched: true, exhausted: false, nextSource: next };
    }

    selectSourceById(id) {
      const list = this.getAllSources();
      const found = list.find((s) => s.id === id);
      if (!found) return null;
      this.sessionFailedIds.delete(id);
      this.saveSessionFailed();
      this.activeSource = found;
      this.emit();
      return found;
    }

    addCustomSource(rawUrl, rawName) {
      const url = normalizeHttpUrl(rawUrl);
      if (!url) return { ok: false, error: '请输入有效的网址（如 https://...）' };
      const host = new URL(url).hostname;
      const name = (rawName && rawName.trim()) ? rawName.trim() : `自定义入口 (${host})`;
      const item = {
        id: 'custom-' + Date.now(),
        name,
        url,
        platforms: ['自定义'],
        priority: 0,
        status: 'ok',
        origin: 'custom'
      };
      this.customSources = [item, ...this.customSources.filter((x) => x.url !== url)];
      this.saveCustomSources();
      this.activeSource = item;
      this.probeResults.set(item.id, { state: 'checking', latencyMs: null });
      this.emit();
      this.probeUrlReachable(url).then((r) => {
        this.probeResults.set(item.id, { state: r.ok ? 'up' : 'down', latencyMs: r.latencyMs });
        this.emit();
      });
      return { ok: true, source: item };
    }

    removeCustomSource(id) {
      this.customSources = this.customSources.filter((s) => s.id !== id);
      this.saveCustomSources();
      this.pickBestActiveSource();
      this.emit();
    }

    async resetAndReprobe() {
      this.sessionFailedIds.clear();
      this.saveSessionFailed();
      await this.fetchLatestManifest();
      await this.probeAllSources();
    }

    getSnapshot() {
      const list = this.getAllSources();
      const active = this.activeSource || list[0] || null;
      const activeProbe = active ? this.probeResults.get(active.id) : null;
      const isPrimaryActive = active && list.length > 0 && active.id === list[0].id;
      const upCount = list.filter((s) => {
        const p = this.probeResults.get(s.id);
        return p && p.state === 'up';
      }).length;

      return {
        updatedAt: this.manifest.updatedAt || '',
        isProbing: this.isProbing,
        activeSource: active,
        activeProbe,
        isPrimaryActive,
        upCount,
        discoverySearchUrl: this.getDiscoverySearchUrl(),
        sources: list.map((s) => ({
          ...s,
          probe: this.probeResults.get(s.id) || { state: 'idle', latencyMs: null },
          isActive: !!(active && active.id === s.id)
        }))
      };
    }

    emit() {
      this.onUpdate(this.getSnapshot());
    }
  }

  root.SourceManager = SourceManager;
})(window);
