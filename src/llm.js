import { logger } from './log.js';

const log = logger('llm');

/**
 * 统一的聊天补全接口。
 * provider:
 *   openai     —— OpenAI 兼容 /chat/completions（DeepSeek、Moonshot、通义、中转站、Ollama 全走这个）
 *   anthropic  —— Claude messages API
 *   rule       —— 无模型兜底（关键词规则，保证机器人不哑）
 */
export class LLM {
  constructor(cfg) {
    this.cfg = cfg;
    this.failCount = 0;
    this.coolUntil = 0;
  }

  get provider() {
    if (this.coolUntil > Date.now()) return 'rule';
    return this.cfg.provider || 'rule';
  }

  async chat(messages, opts = {}) {
    const provider = opts.provider || this.provider;
    const t0 = Date.now();
    try {
      let text;
      if (provider === 'anthropic') text = await this.callAnthropic(messages, opts);
      else if (provider === 'openai') text = await this.callOpenAI(messages, opts);
      else text = ruleReply(messages);
      this.failCount = 0;
      log.debug(`生成完成 provider=${provider} ${Date.now() - t0}ms len=${text.length}`);
      return { text: text.trim(), provider };
    } catch (e) {
      this.failCount++;
      log.error(`provider=${provider} 调用失败(${this.failCount}): ${e.message}`);
      if (this.failCount >= 3) {
        // 连续失败进冷却，避免拖慢每条消息
        this.coolUntil = Date.now() + 3 * 60 * 1000;
        log.warn('连续失败 3 次，切规则兜底 3 分钟');
      }
      if (opts.noFallback) throw e;
      return { text: ruleReply(messages), provider: 'rule', degraded: true, error: e.message };
    }
  }

  buildBody(messages, opts) {
    return {
      model: opts.model || this.cfg.model,
      messages,
      temperature: opts.temperature ?? this.cfg.temperature,
      max_tokens: opts.maxTokens ?? this.cfg.maxTokens,
      stream: false,
    };
  }

  async callOpenAI(messages, opts) {
    const base = (this.cfg.baseUrl || '').replace(/\/+$/, '');
    if (!base) throw new Error('baseUrl 未配置');
    if (!this.cfg.apiKey && !base.includes('127.0.0.1') && !base.includes('localhost')) {
      throw new Error('apiKey 未配置');
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs || 60000);
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}),
        },
        body: JSON.stringify(this.buildBody(messages, opts)),
        signal: ctrl.signal,
      });
      const raw = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${raw.slice(0, 200)}`);
      const data = JSON.parse(raw);
      const msg = data.choices?.[0]?.message;
      if (!msg) throw new Error(`响应结构异常: ${raw.slice(0, 200)}`);
      return msg.content || msg.reasoning_content || '';
    } finally {
      clearTimeout(timer);
    }
  }

  async callAnthropic(messages, opts) {
    const base = (this.cfg.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
    const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const rest = messages.filter((m) => m.role !== 'system');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs || 60000);
    try {
      const res = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.cfg.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: opts.model || this.cfg.model,
          system: sys,
          messages: rest,
          max_tokens: opts.maxTokens ?? this.cfg.maxTokens,
          temperature: opts.temperature ?? this.cfg.temperature,
        }),
        signal: ctrl.signal,
      });
      const raw = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${raw.slice(0, 200)}`);
      const data = JSON.parse(raw);
      return (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    } finally {
      clearTimeout(timer);
    }
  }
}

/** 无模型时的兜底：按关键词接话，保证不断线 */
function ruleReply(messages) {
  const last = [...messages].reverse().find((m) => m.role === 'user');
  const s = (last?.content || '').toString();
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  if (!s) return pick(['嗯？', '在的', '怎么啦']);
  if (/[?？]$/.test(s) || /吗|呢|什么|怎么|为什么|哪/.test(s)) {
    return pick(['我想想…你说得具体点？', '这个我得慢慢想，你先说说是哪种情况', '嗯…我脑子里有个大概，但不确定对不对']);
  }
  if (/累|困|忙|烦|难受|emo|不爽/.test(s)) {
    return pick(['先歇会儿吧，别硬撑', '那先别想了，喝口水', '累了就放一放，我又不催你']);
  }
  if (/吃|饭|饿|夜宵/.test(s)) {
    return pick(['吃了没啊你', '别又随便对付', '我也有点饿…']);
  }
  if (/在吗|在不在|hi|hello|你好/i.test(s)) return pick(['在', '在呢', '嗯我在']);
  return pick(['嗯嗯', '然后呢', '我在听', '接着说', '这个我记下了']);
}
