#!/usr/bin/env node
/**
 * 九龍第 1201 旅 — 九龍地域通告及專科／海空自學資源每日自動爬蟲腳本
 * Zero-dependency Node.js 20+ script executed daily by GitHub Actions.
 *
 * Crawls:
 * 1. 九龍地域通告及表格: https://krscout.org/%E9%80%9A%E5%91%8A%E5%8F%8A%E8%A1%A8%E6%A0%BC/
 * 2. 九龍地域海上活動組: https://krscout.org/%E6%B5%B7%E4%B8%8A%E6%B4%BB%E5%8B%95%E7%B5%84/
 * 3. 九龍地域航空活動組: https://krscout.org/%E8%88%AA%E7%A9%BA%E6%B4%BB%E5%8B%95%E7%B5%84/
 *
 * Output: ./krscout-notices.json (automatically read by index.html on load)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.resolve(__dirname, '..', 'krscout-notices.json');

const KRSCOUT_NOTICE_URL = 'https://krscout.org/%E9%80%9A%E5%91%8A%E5%8F%8A%E8%A1%A8%E6%A0%BC/';
const KRSCOUT_SEA_URL = 'https://krscout.org/%E6%B5%B7%E4%B8%8A%E6%B4%BB%E5%8B%95%E7%B5%84/';
const KRSCOUT_AIR_URL = 'https://krscout.org/%E8%88%AA%E7%A9%BA%E6%B4%BB%E5%8B%95%E7%B5%84/';

function decodeEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFirstHref(html, fallback = '') {
  const m = String(html || '').match(/<a\b[^>]*\bhref=["']([^"']+)["']/i);
  if (!m) return fallback;
  let href = decodeEntities(m[1].trim());
  if (href.startsWith('/')) href = 'https://krscout.org' + href;
  return href || fallback;
}

async function fetchHtml(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Scout1201-AutoFeedBot/1.0 (+https://meifooit.github.io/scout1201/)',
        'Accept': 'text/html,application/xhtml+xml'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function parseNoticeTable(rawHtml) {
  const tbodyMatch = rawHtml.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i);
  const bodyHtml = tbodyMatch ? tbodyMatch[1] : rawHtml;
  const rowRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const cellRegex = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;

  const notices = [];
  const seenTitles = new Set();
  let rowMatch;

  while ((rowMatch = rowRegex.exec(bodyHtml)) !== null) {
    const trHtml = rowMatch[1];
    const cells = [];
    let tdMatch;
    while ((tdMatch = cellRegex.exec(trHtml)) !== null) {
      cells.push(tdMatch[1]);
    }
    if (cells.length < 5) continue;

    const issueDate = stripTags(cells[0]);
    const rawTitle = stripTags(cells[1]);
    if (!issueDate || !rawTitle || rawTitle.includes('[海報]')) continue;
    if (seenTitles.has(rawTitle)) continue;

    const deadline = stripTags(cells[2]);
    const category = stripTags(cells[3]) || '地域通告';
    const targetRaw = stripTags(cells[4]);

    const hasScoutExplicit = /(?:^|[,\s、])童軍(?:$|[,\s、])|所有成員/.test(targetRaw);
    const hasVentureExplicit = /深資童軍|所有成員/.test(targetRaw);
    if (!hasScoutExplicit && !hasVentureExplicit) continue;

    const targets = [];
    if (hasScoutExplicit) targets.push('scout');
    if (hasVentureExplicit) targets.push('venture');

    const linkUrl =
      extractFirstHref(cells[1], '') ||
      extractFirstHref(cells[5] || '', '') ||
      KRSCOUT_NOTICE_URL;

    seenTitles.add(rawTitle);
    notices.push({
      date: issueDate,
      title: rawTitle,
      deadline: deadline || '',
      category,
      targets,
      targetLabel:
        hasScoutExplicit && hasVentureExplicit
          ? '童軍・深資'
          : hasVentureExplicit
          ? '深資童軍'
          : '童軍',
      url: linkUrl
    });

    if (notices.length >= 20) break;
  }

  return notices;
}

function extractResourceLinks(rawHtml, defaultMeta) {
  const anchorRegex = /<a\b[^>]*\bhref=["']([^"']+\.pdf)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const tools = [];
  const seenUrls = new Set();
  let m;

  while ((m = anchorRegex.exec(rawHtml)) !== null) {
    let url = decodeEntities(m[1].trim());
    if (url.startsWith('/')) url = 'https://krscout.org' + url;
    const label = stripTags(m[2]);
    if (!url || !label || label.length < 4 || seenUrls.has(url)) continue;
    if (!/講義|手冊|綱要|指南|章|訓練|安全|守則/.test(label)) continue;

    seenUrls.add(url);
    tools.push({
      id: 'crawl_' + Buffer.from(url).toString('base64url').slice(0, 14),
      title: label,
      desc: defaultMeta.desc,
      category: '海空及專章資源',
      sections: ['scout', 'venture'],
      url,
      thumbTheme: defaultMeta.thumbTheme,
      linkedBadgeHint: defaultMeta.linkedBadgeHint
    });
    if (tools.length >= 4) break;
  }
  return tools;
}

async function main() {
  let previous = { notices: [], crawledTools: [] };
  if (fs.existsSync(OUT_FILE)) {
    try {
      previous = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    } catch {}
  }

  console.log('Crawling Kowloon Region Scout Notices...');
  let notices = [];
  try {
    const noticeHtml = await fetchHtml(KRSCOUT_NOTICE_URL);
    notices = parseNoticeTable(noticeHtml);
    console.log(`Parsed ${notices.length} Scout/Venture notices.`);
  } catch (err) {
    console.warn('Notice crawl failed, preserving previous notices:', err.message);
    notices = previous.notices || [];
  }

  if (notices.length === 0 && Array.isArray(previous.notices) && previous.notices.length > 0) {
    notices = previous.notices;
  }

  let crawledTools = [];
  try {
    const [seaHtml, airHtml] = await Promise.all([
      fetchHtml(KRSCOUT_SEA_URL).catch(() => ''),
      fetchHtml(KRSCOUT_AIR_URL).catch(() => '')
    ]);
    crawledTools = [
      ...extractResourceLinks(seaHtml, {
        desc: '九龍地域海上活動組自動同步之海事／水上活動章訓練資源及講義。',
        thumbTheme: 'sea',
        linkedBadgeHint: '自動爬蟲：海上活動徽章資源'
      }),
      ...extractResourceLinks(airHtml, {
        desc: '九龍地域航空活動組自動同步之航空活動章／飛行訓練資源及講義。',
        thumbTheme: 'air',
        linkedBadgeHint: '自動爬蟲：航空活動徽章資源'
      })
    ];
  } catch (err) {
    console.warn('Resource crawl warning:', err.message);
  }

  if (crawledTools.length === 0 && Array.isArray(previous.crawledTools)) {
    crawledTools = previous.crawledTools;
  }

  const hktFormatter = new Intl.DateTimeFormat('zh-HK', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

  const payload = {
    updatedAt: `${hktFormatter.format(new Date())} HKT`,
    source: KRSCOUT_NOTICE_URL,
    notices,
    crawledTools
  };

  fs.writeFileSync(OUT_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${OUT_FILE} (${notices.length} notices, ${crawledTools.length} crawled resources).`);
}

main().catch(err => {
  console.error('Fatal error in sync-scout-feeds:', err);
  process.exit(1);
});
