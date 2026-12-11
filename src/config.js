import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function deepMerge(base, over) {
  if (over === undefined) return base;
  if (base === null || typeof base !== 'object' || Array.isArray(base)) return over;
  if (over === null || typeof over !== 'object' || Array.isArray(over)) return over;
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = deepMerge(base[k], over[k]);
  return out;
}

const DEFAULTS = {
  onebot: { wsPath: '/onebot/v11/ws', listenPort: 8080, listenHost: '127.0.0.1', accessToken: '' },
  llm: {
    provider: 'rule', baseUrl: '', apiKey: '', model: '',
    temperature: 0.9, maxTokens: 700, timeoutMs: 60000, fallback: { provider: 'rule' },
  },
  persona: { name: '大飞鱼', promptFile: 'prompts/dafeiyu.txt', selfQq: 0 },
  chat: {
    whitelist: [], blacklist: [], replyInGroup: true, groupNeedAt: true,
    privateAlwaysReply: true, replyProbabilityPrivate: 1.0, replyProbabilityGroup: 0.35,
    minReplyDelayMs: 900, maxReplyDelayMs: 4200, maxContextMessages: 24,
    splitLongMessages: true, splitMaxChars: 120,
  },
  proactive: {
    enabled: true, targets: [], minIntervalMinutes: 45, maxIntervalMinutes: 150,
    quietHours: [1, 8], maxPerDay: 12, shareVideoProbability: 0.45,
    shareHotTopicProbability: 0.25, recallWindowMinutes: 720,
  },
  feed: { bilibili: true, weibo: true, zhihu: true, ytdlp: true, videoCacheMinutes: 180 },
  storage: { dataDir: 'data', logFile: 'data/dafeiyu.log' },
  safety: { maxMessagesPerMinute: 8, allowFileSend: false, allowImageSend: true },
};

export function loadConfig(explicitPath) {
  const candidates = [
    explicitPath,
    process.env.FEIYU_CONFIG,
    path.join(ROOT, 'config.json'),
    path.join(ROOT, 'config.example.json'),
  ].filter(Boolean);
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  let source = null;
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        cfg = deepMerge(cfg, JSON.parse(fs.readFileSync(c, 'utf8')));
        source = c;
        break;
      }
    } catch (e) {
      // 坏配置不静默跳过
      throw new Error(`配置文件解析失败: ${c} -> ${e.message}`);
    }
  }
  // 环境变量覆盖（部署时最方便）
  const env = process.env;
  if (env.FEIYU_WS_PORT) cfg.onebot.listenPort = Number(env.FEIYU_WS_PORT);
  if (env.FEIYU_WS_HOST) cfg.onebot.listenHost = env.FEIYU_WS_HOST;
  if (env.FEIYU_TOKEN) cfg.onebot.accessToken = env.FEIYU_TOKEN;
  if (env.FEIYU_LLM_BASE) cfg.llm.baseUrl = env.FEIYU_LLM_BASE;
  if (env.FEIYU_LLM_KEY) cfg.llm.apiKey = env.FEIYU_LLM_KEY;
  if (env.FEIYU_LLM_MODEL) cfg.llm.model = env.FEIYU_LLM_MODEL;
  if (env.FEIYU_LLM_PROVIDER) cfg.llm.provider = env.FEIYU_LLM_PROVIDER;
  if (env.FEIYU_SELF_QQ) cfg.persona.selfQq = Number(env.FEIYU_SELF_QQ);
  if (env.FEIYU_WHITELIST) {
    cfg.chat.whitelist = env.FEIYU_WHITELIST.split(',').map((s) => Number(s.trim())).filter(Boolean);
  }
  if (env.FEIYU_PROACTIVE_TARGETS) {
    cfg.proactive.targets = env.FEIYU_PROACTIVE_TARGETS.split(',').map((s) => Number(s.trim())).filter(Boolean);
  }

  cfg.persona.promptFile = path.resolve(ROOT, cfg.persona.promptFile);
  cfg.storage.dataDir = path.resolve(ROOT, cfg.storage.dataDir);
  cfg.storage.logFile = path.resolve(ROOT, cfg.storage.logFile);
  fs.mkdirSync(cfg.storage.dataDir, { recursive: true });
  return { cfg, source };
}
