#!/usr/bin/env node
/**
 * 视频号下载源自动巡检与新链接发现脚本（Node 18+，零外部依赖）
 *
 * 功能：
 * 1. 对 sources.json 中已有入口执行真实 HTTP 内容级健康检查（非仅看连通性）。
 * 2. 自动提取主站页面中指向“新版/移动端/备用地址”的跳转链接并验证收录。
 * 3. 当可用视频号下载源少于 2 个（或传 --discover）时，自动从公开搜索页发现新候选站、
 *    过滤攻略博客与无关站点，逐一验证“含输入框 + 视频号解析/下载特征”后自动补充进 sources.json。
 *
 * 用法：
 *   node scripts/refresh-sources.mjs            # 常规巡检，不足 2 个可用视频号源时自动发现
 *   node scripts/refresh-sources.mjs --discover # 强制运行一次新源发现
 *   node scripts/refresh-sources.mjs --dry-run  # 仅检测打印，不写回 sources.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOURCES_PATH = path.resolve(__dirname, '..', 'sources.json');

const ARGS = new Set(process.argv.slice(2));
const DRY_RUN = ARGS.has('--dry-run');
const FORCE_DISCOVER = ARGS.has('--discover');
const TIMEOUT_MS = 10000;

const USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

// 非在线工具类的资讯/社区/代码站黑名单，防止把教程文章当成在线下载工具
const BLOCKED_HOSTS = [
  'baidu.com', 'zhihu.com', 'csdn.net', 'cnblogs.com', 'juejin.cn', 'jianshu.com',
  'bilibili.com', 'youtube.com', 'youtu.be', 'douyin.com', 'kuaishou.com',
  'qq.com', 'weixin.qq.com', '163.com', 'sohu.com', 'sina.com.cn', 'ifeng.com',
  'toutiao.com', 'smzdm.com', 'douban.com', 'github.com', 'gitee.com',
  'bing.com', 'google.com', 'duckduckgo.com', 'microsoft.com', 'apple.com',
  'sspai.com', 'ithome.com', 'iqiyi.com', 'youku.com', 'xiaohongshu.com',
  'weibo.com', 'tencent.com', 'aliyun.com', 'cloud.tencent.com'
];

const DEAD_PATTERNS = [
  /domain\s+(is\s+)?for\s+sale/i,
  /buy\s+this\s+domain/i,
  /网站已关闭|站点已停止|暂停服务|服务已下线|404\s*not\s*found/i
];

async function fetchHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9'
      }
    });
    const html = await res.text();
    clearTimeout(timer);
    return {
      ok: res.ok,
      status: res.status,
      finalUrl: res.url || url,
      latencyMs: Date.now() - t0,
      html
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      status: 0,
      finalUrl: url,
      latencyMs: Date.now() - t0,
      html: '',
      error: err.message
    };
  }
}

function extractTitle(html) {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 60) : '';
}

function stripHiddenBlocks(html) {
  // 去掉明确 d-none / display:none 的隐藏提示，避免误判（例如主站里隐藏的“维护中”模板 div）
  return html.replace(/<div[^>]*class=["'][^"']*d-none[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, '');
}

function evaluateToolPage(res, requireSphKeyword) {
  if (!res.ok || res.status < 200 || res.status >= 400) {
    return { healthy: false, reason: `HTTP ${res.status || 'ERR'}` };
  }
  const visible = stripHiddenBlocks(res.html);
  if (visible.length < 300) {
    return { healthy: false, reason: '页面内容过短' };
  }
  for (const re of DEAD_PATTERNS) {
    if (re.test(visible)) {
      return { healthy: false, reason: '疑似停服或域名停泊页' };
    }
  }
  const hasDownloadKeyword = /视频号|短视频|去水印|视频下载|视频解析/i.test(visible);
  if (!hasDownloadKeyword) {
    return { healthy: false, reason: '缺少视频下载工具特征' };
  }
  if (requireSphKeyword && !/视频号|sph|weixin/i.test(visible)) {
    return { healthy: false, reason: '未提及视频号支持' };
  }
  // 必须包含真实输入框（过滤掉只有文案引导去微信搜小程序的引流页）
  const hasInteractive = /<(input|textarea)\b/i.test(visible);
  if (!hasInteractive) {
    return { healthy: false, reason: '缺少链接输入框（疑似纯介绍/引流页）' };
  }
  return { healthy: true, reason: 'OK', title: extractTitle(res.html) };
}

function extractPromotedLinksFromHtml(baseUrl, html) {
  const found = [];
  const regex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = regex.exec(html)) !== null) {
    const href = m[1].trim();
    const label = m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) continue;
    if (!/新版|移动端|新地址|备用|视频号.*下载|在线下载/i.test(label)) continue;
    try {
      const abs = new URL(href, baseUrl);
      if (abs.protocol !== 'https:' && abs.protocol !== 'http:') continue;
      if (abs.href === baseUrl) continue;
      found.push({ url: abs.href, label });
    } catch (_) {}
  }
  return found;
}

function isBlockedHost(hostname) {
  const h = hostname.toLowerCase();
  return BLOCKED_HOSTS.some((b) => h === b || h.endsWith('.' + b));
}

async function discoverCandidateUrlsFromSearch(queries) {
  const candidates = new Set();
  for (const q of queries) {
    const searchUrl = `https://www.bing.com/search?q=${encodeURIComponent(q)}`;
    const res = await fetchHtml(searchUrl);
    if (!res.ok) continue;
    const urlMatches = res.html.matchAll(/https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(?:\/[^\s"'<>)]*)?/g);
    for (const m of urlMatches) {
      try {
        const u = new URL(m[0]);
        if (isBlockedHost(u.hostname)) continue;
        // 优先收录站根或短工具路径，跳过明显长文章路径
        if (u.pathname.length > 48 || /\.(html|htm|php\?|png|jpg|css|js)$/i.test(u.pathname)) continue;
        const clean = `${u.origin}${u.pathname === '/' ? '/' : u.pathname}`;
        candidates.add(clean);
      } catch (_) {}
    }
  }
  return Array.from(candidates).slice(0, 12);
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(SOURCES_PATH, 'utf8'));
  const sources = Array.isArray(manifest.sources) ? manifest.sources : [];
  const existingUrls = new Set(sources.map((s) => s.url));
  const promotedCandidates = [];

  console.log(`开始巡检 ${sources.length} 个已有下载源...`);

  for (const src of sources) {
    const res = await fetchHtml(src.url);
    const check = evaluateToolPage(res, false);
    src.lastCheckedAt = new Date().toISOString();
    src.lastLatencyMs = res.latencyMs;
    if (check.healthy) {
      src.status = 'ok';
      src.failStreak = 0;
      console.log(`  [OK]   ${src.name} -> ${src.url} (${res.latencyMs}ms)`);
      // 若主入口发生永久域名跳转到新地址，顺手记为候选
      if (res.finalUrl && res.finalUrl !== src.url && !existingUrls.has(res.finalUrl)) {
        promotedCandidates.push({
          url: res.finalUrl,
          name: `${src.name}（自动跟踪新地址）`,
          origin: 'auto-redirect'
        });
      }
      // 自动抓取主站页面里官方推广的新版/移动端链接
      if (src.origin === 'user-primary') {
        for (const p of extractPromotedLinksFromHtml(res.finalUrl, res.html)) {
          if (!existingUrls.has(p.url)) {
            promotedCandidates.push({
              url: p.url,
              name: p.label || '官方新版入口',
              origin: 'discovered-from-primary'
            });
          }
        }
      }
    } else {
      src.failStreak = (src.failStreak || 0) + 1;
      src.status = src.failStreak >= 2 ? 'dead' : 'degraded';
      src.lastError = check.reason;
      console.log(`  [FAIL] ${src.name} -> ${src.url} (${check.reason})`);
    }
  }

  // 验证主站提取出的新链接
  for (const cand of promotedCandidates) {
    if (existingUrls.has(cand.url)) continue;
    const res = await fetchHtml(cand.url);
    const check = evaluateToolPage(res, true);
    if (check.healthy) {
      existingUrls.add(cand.url);
      sources.push({
        id: 'auto-' + new URL(cand.url).hostname.replace(/[^a-z0-9]/gi, '-'),
        name: cand.name,
        url: cand.url,
        platforms: ['视频号', '抖音'],
        mobileFriendly: true,
        priority: 2,
        status: 'ok',
        origin: cand.origin,
        lastCheckedAt: new Date().toISOString(),
        lastLatencyMs: res.latencyMs,
        note: '自动巡检从主站发现并校验通过'
      });
      console.log(`  [NEW]  从主站自动收录新入口：${cand.url}`);
    }
  }

  // 若可用视频号源少于 2 个（或指定 --discover），自动全网搜索新候选并验证
  const okSphCount = sources.filter(
    (s) => s.status === 'ok' && Array.isArray(s.platforms) && s.platforms.includes('视频号')
  ).length;

  if (FORCE_DISCOVER || okSphCount < 2) {
    console.log(`当前可用视频号源数量=${okSphCount}，启动自动发现新链接...`);
    const queries = manifest.discoveryQueries || ['微信视频号 在线下载 免费 支持移动端'];
    const foundUrls = await discoverCandidateUrlsFromSearch(queries);
    let added = 0;
    for (const url of foundUrls) {
      if (existingUrls.has(url) || added >= 3) continue;
      const res = await fetchHtml(url);
      const check = evaluateToolPage(res, true);
      if (check.healthy) {
        existingUrls.add(url);
        const host = new URL(url).hostname;
        sources.push({
          id: 'discovered-' + host.replace(/[^a-z0-9]/gi, '-'),
          name: (check.title || host).slice(0, 24),
          url: res.finalUrl || url,
          platforms: ['视频号'],
          mobileFriendly: true,
          priority: 10 + added,
          status: 'ok',
          origin: 'auto-discovered',
          lastCheckedAt: new Date().toISOString(),
          lastLatencyMs: res.latencyMs,
          note: '巡检自动发现并经页面特征校验'
        });
        added++;
        console.log(`  [DISCOVERED] 自动发现可用新入口：${url} (${check.title})`);
      }
    }
  }

  // 可用源优先排在前面，同时保持原始优先级顺序
  sources.sort((a, b) => {
    const score = (s) => (s.status === 'ok' ? 0 : s.status === 'degraded' ? 1 : 2);
    const diff = score(a) - score(b);
    if (diff !== 0) return diff;
    return (a.priority || 99) - (b.priority || 99);
  });

  manifest.updatedAt = new Date().toISOString();
  manifest.sources = sources;

  if (DRY_RUN) {
    console.log('[DRY-RUN] 未写入 sources.json。');
  } else {
    fs.writeFileSync(SOURCES_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`已更新 ${SOURCES_PATH}（当前可用源 ${sources.filter((s) => s.status === 'ok').length} 个）。`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
