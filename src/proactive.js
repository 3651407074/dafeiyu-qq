import { logger } from './log.js';
import { pickVideo, videoMaterial, baiduHot } from './feed.js';

const log = logger('proactive');

const rand = (a, b) => a + Math.random() * (b - a);
const pickOne = (arr) => arr[Math.floor(Math.random() * arr.length)];

export class Proactive {
  constructor({ cfg, store, brain, onebot, onSend }) {
    this.cfg = cfg;
    this.store = store;
    this.brain = brain;
    this.onebot = onebot;
    this.onSend = onSend || (() => {});
    this.timer = null;
    this.nextAt = 0;
    this.seenVideos = new Set();
    this.activity = new Map(); // id -> 最后一条消息时间
  }

  start() {
    if (!this.cfg.proactive.enabled) {
      log.info('主动发言已关闭');
      return;
    }
    this.scheduleNext(true);
    this.timer = setInterval(() => this.tick(), 60 * 1000);
    log.info(`主动发言已启动：${this.cfg.proactive.minIntervalMinutes}~${this.cfg.proactive.maxIntervalMinutes} 分钟一次，静默时段 ${this.cfg.proactive.quietHours.join('-')} 点`);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  noteActivity(id) {
    this.activity.set(String(id), Date.now());
  }

  scheduleNext(jitter = false) {
    const { minIntervalMinutes, maxIntervalMinutes } = this.cfg.proactive;
    const ms = rand(minIntervalMinutes, maxIntervalMinutes) * 60 * 1000 * (jitter ? 0.6 : 1);
    this.nextAt = Date.now() + ms;
    log.debug(`下次主动发言约 ${new Date(this.nextAt).toLocaleTimeString('zh-CN', { hour12: false })}`);
  }

  inQuietHours(d = new Date()) {
    const [a, b] = this.cfg.proactive.quietHours || [];
    if (a === undefined || b === undefined) return false;
    const h = d.getHours();
    return a <= b ? (h >= a && h < b) : (h >= a || h < b);
  }

  targets() {
    const explicit = (this.cfg.proactive.targets || []).map(String);
    if (explicit.length) return explicit;
    // 没有显式配置：给最近 3 天内聊过的私聊对象发
    return this.store.sessionIds().filter((id) => {
      const s = this.store.session(id);
      return s.kind !== 'group' && Date.now() - (s.lastActive || 0) < 3 * 86400000;
    });
  }

  async tick() {
    try {
      if (!this.onebot.connected) return;
      if (Date.now() < this.nextAt) return;
      if (this.inQuietHours()) { this.scheduleNext(true); return; }
      const count = this.store.proactiveCountToday();
      if (count >= this.cfg.proactive.maxPerDay) {
        log.debug(`今日主动次数已达上限 ${count}`);
        this.scheduleNext();
        return;
      }
      const list = this.targets();
      if (!list.length) { this.scheduleNext(); return; }

      const target = pickOne(list);
      const last = Math.max(this.activity.get(target) || 0, this.store.lastActive(target) || 0);
      const idleMin = (Date.now() - last) / 60000;
      if (last && idleMin < this.cfg.proactive.minIntervalMinutes) {
        this.scheduleNext(true);
        return;
      }

      await this.fire(target);
      this.scheduleNext();
    } catch (e) {
      log.error('主动发言失败: ' + e.message);
      this.scheduleNext();
    }
  }

  async fire(target) {
    const session = this.store.session(target, 'private');
    const p = this.cfg.proactive;
    const roll = Math.random();
    let parts = [];
    let kind = '';

    if (roll < p.shareVideoProbability && this.cfg.feed.bilibili) {
      kind = 'video';
      parts = await this.shareVideo(session);
      if (!parts.length) parts = await this.fallbackChat(session);
    } else if (roll < p.shareVideoProbability + p.shareHotTopicProbability) {
      kind = 'hot';
      parts = await this.shareHot(session);
      if (!parts.length) parts = await this.fallbackChat(session);
    } else if (roll < p.shareVideoProbability + p.shareHotTopicProbability + 0.15) {
      kind = 'recall';
      parts = await this.recall(session);
      if (!parts.length) parts = await this.fallbackChat(session);
    } else {
      kind = 'miss';
      parts = await this.missYou(session);
    }

    if (!parts.length) return;
    for (let i = 0; i < parts.length; i++) {
      await this.onSend(target, parts[i], 'private');
      if (i < parts.length - 1) await sleep(rand(900, 2600));
    }
    this.store.append(target, 'assistant', parts.join('\n'), { kind: 'private' });
    this.store.markProactive(target, kind);
    this.noteActivity(target);
    log.info(`主动(${kind}) -> ${target}: ${parts.join(' / ').slice(0, 60)}`);
  }

  async shareVideo(session) {
    const interest = this.extractInterest(session);
    const v = await pickVideo({ interest, seen: this.seenVideos });
    if (!v) return [];
    const m = await videoMaterial(v);
    this.seenVideos.add(v.bvid);
    if (this.seenVideos.size > 500) this.seenVideos = new Set([...this.seenVideos].slice(-300));
    this.store.cacheSet('lastVideo:' + session.id, { bvid: v.bvid, title: v.title, url: v.url, pic: v.pic });
    return this.brain.reactionToVideo(session, m);
  }

  async shareHot(session) {
    if (!this.cfg.feed.weibo && !this.cfg.feed.zhihu) { /* 仍可用百度 */ }
    const list = await baiduHot(12);
    if (!list.length) return [];
    const items = list.slice(0, 6).map((x) => `- ${x.word}${x.desc ? '：' + x.desc : ''}`).join('\n');
    const msgs = [
      ...this.brain.buildMessages(session, ''),
      {
        role: 'user',
        content:
          '你刚刷到今天的几个热搜：\n' + items + '\n\n' +
          '挑一个你最有感觉的，用自己的话说一句（可以吐槽、可以好奇、可以联想到他）。' +
          '不要念新闻，不要说"热搜上写"，1-2 句，最多 50 字。只输出消息。',
      },
    ];
    const { text } = await this.brain.llm.chat(msgs);
    return this.brain.split(text);
  }

  async recall(session) {
    const facts = (session.facts || []).slice(-6);
    if (!facts.length) return [];
    const f = pickOne(facts);
    const msgs = [
      ...this.brain.buildMessages(session, ''),
      {
        role: 'user',
        content:
          `你突然想起他之前说过："${f.t}"。\n` +
          '顺着这个想起的事，发一句自然的话（可能只是提一句、问一句进展、或者接个茬）。1 句，不超过 40 字。只输出消息。',
      },
    ];
    const { text } = await this.brain.llm.chat(msgs);
    return this.brain.split(text);
  }

  async missYou(session) {
    const hour = new Date().getHours();
    const situation = hour >= 22 || hour < 2
      ? '快睡了，有点想他，语气软一点'
      : hour < 12
        ? '白天，随口问一句他在干嘛'
        : '下午/傍晚，自己有点无聊';
    return this.brain.proactive(session, situation);
  }

  async fallbackChat(session) {
    return this.brain.proactive(session, '随便找个话头');
  }

  extractInterest(session) {
    const text = (session.messages || []).map((m) => m.content).join(' ');
    const bank = ['游戏', '原神', '科技', '数码', '手机', '电脑', '编程', '代码', '猫', '狗', '音乐', '唱歌',
      '电影', '动漫', '美食', '做饭', '健身', '跑步', '学习', '考研', '工作', '加班', '汽车', '摄影', '旅行',
      '历史', '军事', '球', '篮球', '足球', '鬼畜', '搞笑'];
    return bank.filter((k) => text.includes(k));
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
