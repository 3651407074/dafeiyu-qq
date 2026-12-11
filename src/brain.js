import fs from 'node:fs';
import { logger } from './log.js';

const log = logger('brain');

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 时间段 + 此刻状态（让"活着的感觉"落地：她永远有个"正在干嘛"） */
function nowContext(d = new Date()) {
  const h = d.getHours();
  const m = d.getMinutes();
  const hh = String(h).padStart(2, '0'), mm = String(m).padStart(2, '0');
  let seg, doing;
  if (h < 6)       { seg = '凌晨'; doing = '你有点睡不着，还在刷手机'; }
  else if (h < 8)  { seg = '清早'; doing = '你刚醒没多久，还迷迷糊糊'; }
  else if (h < 11) { seg = '上午'; doing = '你在自己瞎忙，偶尔刷下手机'; }
  else if (h < 13) { seg = '中午'; doing = '你大概在吃饭或者刚吃完犯困'; }
  else if (h < 17) { seg = '下午'; doing = '你在刷视频、逛评论区，有点闲'; }
  else if (h < 19) { seg = '傍晚'; doing = '你在纠结晚上吃什么'; }
  else if (h < 23) { seg = '晚上'; doing = '你窝着看手机，情绪放松'; }
  else             { seg = '深夜'; doing = '你在熬夜，有点困但不想睡'; }
  return { seg, doing, time: `${seg} ${hh}:${mm}`, week: WEEK[d.getDay()] };
}

export class Brain {
  constructor(cfg, llm, store) {
    this.cfg = cfg;
    this.llm = llm;
    this.store = store;
    try {
      this.persona = fs.readFileSync(cfg.persona.promptFile, 'utf8');
    } catch (e) {
      log.error('人格文件读取失败: ' + e.message);
      this.persona = '你叫大飞鱼，是 YG 的女朋友。说话短、口语、像真人发 QQ，有自己的情绪和生活。';
    }
    this.name = cfg.persona.name || '大飞鱼';
    this.mood = this.loadMood();
  }

  loadMood() {
    // 情绪状态跨消息延续（落盘），模拟"心境曲线"
    try {
      const f = `${this.cfg.storage.dataDir}/mood.json`;
      if (fs.existsSync(f)) {
        const m = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (Date.now() - m.ts < 6 * 3600e3) return m; // 6小时内有效
      }
    } catch { /* ignore */ }
    return { ts: 0, energy: 0.7, mood: '平常' };
  }

  saveMood() {
    try {
      fs.writeFileSync(`${this.cfg.storage.dataDir}/mood.json`, JSON.stringify(this.mood));
    } catch { /* ignore */ }
  }

  /** 组装 system prompt */
  systemPrompt(session, extra = '') {
    const facts = (session.facts || []).slice(-20).map((f) => '- ' + f.t).join('\n');
    const idleMin = session.lastActive ? Math.round((Date.now() - session.lastActive) / 60000) : -1;
    const nc = nowContext();

    // 闲时描述
    let idleDesc = '你们有一阵没聊了';
    if (idleMin < 0) idleDesc = '你们刚开始聊';
    else if (idleMin < 10) idleDesc = '你们刚才还在聊';
    else if (idleMin < 120) idleDesc = `他有 ${idleMin} 分钟没说话了`;
    else if (idleMin < 1440) idleDesc = `他快 ${(idleMin / 60) | 0} 小时没理你了`;
    else idleDesc = `他有 ${Math.round(idleMin / 1440)} 天没来找你了，你其实有点想他`;

    const parts = [
      this.persona,
      '',
      `【现在】${nc.time}，${nc.week}`,
      `【你此刻】${nc.doing}；状态：${this.mood.mood}，精力 ${this.mood.energy > 0.5 ? '还行' : '有点累'}`,
      `【你们】${idleDesc}`,
      session.name ? `【他】${session.name}` : '',
      session.kind === 'group'
        ? '【场景】QQ 群聊，像群里的人一样自然插话，别一本正经，不用太长。'
        : '【场景】QQ 私聊，就你们俩。',
      facts ? `【你记得的事】\n${facts}` : '',
      extra ? `【你刚看到/想到的东西】\n${extra}` : '',
      '【输出】只输出要发的消息本身，不加名字前缀、不加引号。多条时每条单独一行。',
    ].filter(Boolean);
    return parts.join('\n');
  }

  buildMessages(session, userText, extra = '') {
    const maxCtx = this.cfg.chat.maxContextMessages;
    const hist = (session.messages || []).slice(-maxCtx).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    }));
    const msgs = [{ role: 'system', content: this.systemPrompt(session, extra) }, ...hist];
    if (userText) msgs.push({ role: 'user', content: userText });
    return msgs;
  }

  /** 回复他的消息 */
  async reply(session, userText, extra = '') {
    const msgs = this.buildMessages(session, userText, extra);
    const { text, provider, degraded } = await this.llm.chat(msgs);
    this.tickMood(text);
    return { parts: this.split(text), text, provider, degraded };
  }

  /** 情绪衰减/更新：聊过之后精神一点，深夜困一点 */
  tickMood(text) {
    const h = new Date().getHours();
    let energy = this.mood.energy;
    energy = Math.min(1, energy + 0.05);               // 有人说话，精神一点
    if (h >= 1 && h < 7) energy -= 0.2;                 // 深夜犯困
    let mood = this.mood.mood;
    if (/哈哈|笑死|嘿嘿|哼|不理你|想你|喜欢/.test(text)) mood = '开心';
    else if (/累|烦|困|难受/.test(text)) mood = '蔫蔫的';
    else mood = '平常';
    this.mood = { ts: Date.now(), energy: Math.max(0.15, energy), mood };
    this.saveMood();
  }

  /** 主动发起 */
  async proactive(session, situation, extra = '') {
    const msgs = [
      ...this.buildMessages(session, '', extra),
      {
        role: 'user',
        content:
          `（现在没人跟你说话。你自己想发条消息给他。情况：${situation}）\n` +
          '用你自己的口吻发出去，别提"主动""情况""素材"这些词。只输出消息内容。',
      },
    ];
    const { text } = await this.llm.chat(msgs);
    return this.split(text.replace(/^（.*?）\s*/g, '').trim());
  }

  /** 看完视频说感受 */
  async reactionToVideo(session, material) {
    const msgs = [
      { role: 'system', content: this.systemPrompt(session) },
      {
        role: 'user',
        content:
          '你刚在 B 站刷到一个视频，看完想跟他说一嘴。\n' +
          '（你看到的全部信息）\n' + material.brief + '\n\n' +
          '要求：第一人称随口分享，不复述标题，不说"我看到一个视频说"，直接讲你注意到的点、你的感受或吐槽，' +
          '可以追问一句他知不知道。1-2 句，最多 60 字。只输出消息。',
      },
    ];
    const { text } = await this.llm.chat(msgs);
    return this.split(text.replace(/^（.*?）\s*/g, '').trim());
  }

  /** 清理模型输出格式，切成多条 */
  split(text) {
    let t = String(text || '')
      .replace(/^(大飞鱼|我|助手)\s*[:：]\s*/i, '')
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/^[*\-•]\s+/gm, '')
      .replace(/^#+\s*/gm, '')
      .trim();
    if (!t) return [];
    if (!this.cfg.chat.splitLongMessages) return [t];
    const lines = t.split(/\n+/).map((s) => s.trim()).filter(Boolean);
    const out = [];
    for (const line of lines) {
      if (line.length <= this.cfg.chat.splitMaxChars) { out.push(line); continue; }
      const sents = line.split(/(?<=[。！？!?…~])\s*/).filter(Boolean);
      let buf = '';
      for (const s of sents) {
        if ((buf + s).length > this.cfg.chat.splitMaxChars && buf) { out.push(buf); buf = s; }
        else buf += s;
      }
      if (buf) out.push(buf);
    }
    return out.slice(0, 6);
  }
}
