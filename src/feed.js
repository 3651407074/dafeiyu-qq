import { logger } from './log.js';

const log = logger('feed');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

async function getJson(url, { referer = 'https://www.bilibili.com', timeout = 15000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'user-agent': UA,
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9',
        ...(referer ? { referer } : {}),
        ...headers,
      },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return JSON.parse(text);
  } finally {
    clearTimeout(t);
  }
}

/** B站全站热门 */
export async function biliHot(ps = 30) {
  const d = await getJson('https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all');
  if (d.code !== 0) throw new Error('bili ranking code=' + d.code);
  return (d.data.list || []).slice(0, ps).map(normVideo);
}

/** 分区热门；rid: 1动画 4游戏 36知识 188科技 21生活 211美食 119鬼畜 181影视 5娱乐 3音乐 */
export async function biliRegion(rid = 21, ps = 20) {
  const d = await getJson(`https://api.bilibili.com/x/web-interface/ranking/v2?rid=${rid}&type=all`);
  if (d.code !== 0) throw new Error('bili region code=' + d.code);
  return (d.data.list || []).slice(0, ps).map(normVideo);
}

function normVideo(v) {
  return {
    bvid: v.bvid,
    aid: v.aid,
    title: v.title,
    desc: (v.desc || '').slice(0, 300),
    up: v.owner?.name || '',
    tname: v.tname || '',
    play: v.stat?.view ?? 0,
    danmaku: v.stat?.danmaku ?? 0,
    like: v.stat?.like ?? 0,
    pic: v.pic,
    duration: v.duration,
    pubdate: v.pubdate,
    url: v.bvid ? `https://www.bilibili.com/video/${v.bvid}` : '',
  };
}

/** 单个视频详情 */
export async function biliDetail(bvid) {
  const d = await getJson(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`);
  if (d.code !== 0) throw new Error('bili view code=' + d.code);
  const v = d.data;
  return {
    ...normVideo(v),
    pages: (v.pages || []).map((p) => p.part),
    tname: v.tname,
  };
}

/** 热评（前 n 条一级评论 + 点赞数） */
export async function biliComments(aid, n = 6) {
  const d = await getJson(`https://api.bilibili.com/x/v2/reply?type=1&oid=${aid}&sort=1&ps=${Math.min(n, 20)}&pn=1`);
  if (d.code !== 0) return [];
  return (d.data.replies || []).slice(0, n).map((r) => ({
    user: r.member?.uname || '',
    text: String(r.content?.message || '').replace(/\n+/g, ' ').slice(0, 160),
    like: r.like || 0,
  }));
}

/** 百度实时热搜 */
export async function baiduHot(n = 12) {
  const d = await getJson('https://top.baidu.com/api/board?platform=wise&tab=realtime', { referer: null });
  const cards = d?.data?.cards || [];
  const out = [];
  for (const c of cards) {
    for (const item of c.content || []) {
      const list = item.content || [];
      for (const h of list) {
        const word = h.word || h.query || h.title;
        if (word) out.push({ word, desc: (h.desc || '').slice(0, 120), hot: h.hotScore || '' });
      }
    }
    if (out.length >= n) break;
  }
  return out.slice(0, n);
}

/**
 * 挑一个"刚刷到"的视频。
 * - interest: 兴趣关键词数组，命中标题的加权
 * - seen: 已发过的 bvid 集合
 */
export async function pickVideo({ interest = [], seen = new Set(), regions = [21, 4, 36, 188, 181, 5] } = {}) {
  const pools = [];
  try { pools.push(...(await biliHot(40))); } catch (e) { log.warn('热门拉取失败: ' + e.message); }
  for (const rid of regions.sort(() => Math.random() - 0.5).slice(0, 2)) {
    try { pools.push(...(await biliRegion(rid, 15))); } catch { /* 单分区失败不影响 */ }
  }
  const fresh = pools.filter((v) => v.bvid && !seen.has(v.bvid));
  if (!fresh.length) return null;

  const keywords = interest.filter(Boolean);
  const scored = fresh.map((v) => {
    let score = 1 + Math.random();
    const blob = (v.title + ' ' + v.desc + ' ' + v.tname).toLowerCase();
    for (const k of keywords) if (k && blob.includes(String(k).toLowerCase())) score += 3;
    if (v.play > 500000) score += 1;
    if (v.duration > 3600) score -= 0.5;      // 太长的视频"看不完"
    if (v.duration < 30) score -= 0.3;
    return { v, score };
  }).sort((a, b) => b.score - a.score);

  // 取前几名里随机一个，避免总是同一类
  const top = scored.slice(0, Math.min(6, scored.length));
  return top[Math.floor(Math.random() * top.length)].v;
}

/** 把视频整理成给模型看的"观看素材" */
export async function videoMaterial(v) {
  let comments = [];
  try { if (v.aid) comments = await biliComments(v.aid, 6); } catch { /* 评论非必需 */ }
  const dur = v.duration ? `${Math.floor(v.duration / 60)}分${v.duration % 60}秒` : '';
  return {
    ...v,
    comments,
    brief: [
      `标题：${v.title}`,
      `UP主：${v.up}`,
      `分区：${v.tname}`,
      v.duration ? `时长：${dur}` : '',
      v.play ? `播放：${v.play}` : '',
      v.desc ? `简介：${v.desc}` : '',
      comments.length ? `热评：\n${comments.map((c) => `- ${c.user}：${c.text}（${c.like}赞）`).join('\n')}` : '',
    ].filter(Boolean).join('\n'),
  };
}
