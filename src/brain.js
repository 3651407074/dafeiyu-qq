import fs from 'node:fs';
import { logger } from './log.js';

const log = logger('brain');

function timeHint(d = new Date()) {
  const h = d.getHours();
  const seg =
    h < 5 ? '凌晨' : h < 8 ? '清早' : h < 11 ? '上午' : h < 13 ? '中午' : h < 17 ? '下午' : h < 19 ? '傍晚' : h < 23 ? '晚上' : '深夜';
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
  return `${seg}，${week} ${String(h).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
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
      this.persona = '你叫大飞鱼，是 YG 的女朋友，说话短、口语、像真人发 QQ。';
    }
    this.name = cfg.persona.name || '大飞鱼';
  }

  /** 组装 system prompt：人格 + 时间 + 记忆 + 现状 */
  systemPrompt(session, extra = '') {
    const facts = (session.facts || []).slice(-18).map((f) => '- ' + f.t).join('\n');
    const last = session.messages?.slice(-1)[0];
    const idleMin = session.lastActive ? Math.round((Date.now() - session.lastActive) / 60000) : -1;

    const parts = [
      this.persona,
      '',
      '【现在】' + timeHint(),
      idleMin >= 0 ? `【距上次说话】${idleMin} 分钟` : '',
      session.name ? `【对方】${session.name}（QQ ${session.id}）` : '',
      session.kind === 'group' ? '【场景】QQ 群聊，你要像群里的人一样自然插话，别一本正经。' : '【场景】QQ 私聊。',
      facts ? `【你记得的事】\n${facts}` : '',
      extra ? `【此刻的素材/情况】\n${extra}` : '',
      '【输出格式】只输出要发的消息本身，不要加说话人前缀，不要引号，不要解释。需要分多条时用换行分隔，每条单独一行。',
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

  /** 生成对某条消息的回复，返回字符串数组（每条一段） */
  async reply(session, userText, extra = '') {
    const msgs = this.buildMessages(session, userText, extra);
    const { text, provider, degraded } = await this.llm.chat(msgs);
    return { parts: this.split(text), text, provider, degraded };
  }

  /** 生成主动发出的消息 */
  async proactive(session, situation, extra = '') {
    const msgs = [
      ...this.buildMessages(session, '', extra),
      {
        role: 'user',
        content:
          `（现在没人跟你说话，你自己想发条消息给他。情况：${situation}）\n` +
          '用你自己的话发出去，不要提到"主动""情况""素材"这些词。只输出消息内容。',
      },
    ];
    const { text } = await this.llm.chat(msgs);
    const clean = text.replace(/^（.*?）\s*/g, '').trim();
    return this.split(clean);
  }

  /** 让模型"看完视频"说感受 */
  async reactionToVideo(session, material) {
    const msgs = [
      { role: 'system', content: this.systemPrompt(session) },
      {
        role: 'user',
        content:
          '你刚在 B 站刷到一个视频，看完有点想法，想跟他说一句。\n' +
          '（这是你看到的全部信息）\n' + material.brief + '\n\n' +
          '要求：第一人称，像随口分享，不要复述标题，不要说"我看到一个视频说"，直接讲你注意到的点或者你的感受，' +
          '可以带一句评价或吐槽。1-2 句，最多 60 字。只输出消息内容。',
      },
    ];
    const { text } = await this.llm.chat(msgs);
    return this.split(text.replace(/^（.*?）\s*/g, '').trim());
  }

  /** 把长回复切成多条，去掉模型爱加的格式垃圾 */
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
      // 按句号切长段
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
