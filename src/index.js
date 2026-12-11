import { loadConfig } from './config.js';
import { initLog, logger } from './log.js';
import { Store } from './store.js';
import { LLM } from './llm.js';
import { Brain } from './brain.js';
import { OneBot, extractText, isAtMe } from './onebot.js';
import { Proactive } from './proactive.js';

const { cfg, source } = loadConfig();
initLog(cfg.storage.logFile);
const log = logger('main');

log.info(`配置来源: ${source || '内置默认'}`);
log.info(`人格: ${cfg.persona.name} | LLM: ${cfg.llm.provider} ${cfg.llm.model || '(未设模型)'}`);

const store = new Store(cfg.storage.dataDir);
const llm = new LLM(cfg.llm);
const brain = new Brain(cfg, llm, store);
const onebot = new OneBot(cfg);

const rate = new Map(); // id -> [timestamps]

function allowChat(ev) {
  const id = ev.user_id;
  const { whitelist, blacklist } = cfg.chat;
  if (blacklist.includes(id)) return false;
  if (whitelist.length && !whitelist.includes(id)) return false;
  return true;
}

function rateLimited(id) {
  const now = Date.now();
  const arr = (rate.get(id) || []).filter((t) => now - t < 60000);
  if (arr.length >= cfg.safety.maxMessagesPerMinute) return true;
  arr.push(now);
  rate.set(id, arr);
  return false;
}

function humanDelay(text) {
  const { minReplyDelayMs, maxReplyDelayMs } = cfg.chat;
  const base = Math.min(maxReplyDelayMs, minReplyDelayMs + text.length * 60);
  return base + Math.random() * 700;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendParts(target, parts, kind) {
  for (let i = 0; i < parts.length; i++) {
    await onebot.sendText(target, parts[i], kind);
    if (i < parts.length - 1) await sleep(500 + Math.random() * 1800);
  }
}

onebot.on('connect', async () => {
  try {
    const info = await onebot.getLoginInfo();
    log.info(`登录账号: ${info.nickname || ''} (${info.user_id})`);
    if (info.user_id) cfg.persona.selfQq = Number(info.user_id);
  } catch (e) {
    log.warn('获取登录信息失败: ' + e.message);
  }
});

onebot.on('message', async (ev) => {
  try {
    if (ev.post_type === 'message_sent') return;              // 自己发的
    if (String(ev.user_id) === String(cfg.persona.selfQq)) return;
    if (!allowChat(ev)) return;

    const isGroup = ev.message_type === 'group';
    if (isGroup && !cfg.chat.replyInGroup) return;
    if (!isGroup && !cfg.chat.privateAlwaysReply) {
      if (Math.random() > cfg.chat.replyProbabilityPrivate) return;
    }
    const atMe = isAtMe(ev, cfg.persona.selfQq);
    if (isGroup) {
      if (cfg.chat.groupNeedAt && !atMe) return;
      if (!atMe && Math.random() > cfg.chat.replyProbabilityGroup) return;
    }
    if (rateLimited(ev.user_id)) {
      log.debug(`限速跳过 user=${ev.user_id}`);
      return;
    }

    let text = extractText(ev);
    text = text.replace(new RegExp(`@${cfg.persona.selfQq}\\s*`, 'g'), '').trim();
    if (!text) return;

    const sid = isGroup ? `group:${ev.group_id}` : `private:${ev.user_id}`;
    const kind = isGroup ? 'group' : 'private';
    const name = ev.sender?.card || ev.sender?.nickname || '';

    const session = store.session(sid, kind, name);
    store.append(sid, 'user', text, { kind, name });
    proactive.noteActivity(sid);
    if (proactive.activity) proactive.noteActivity(ev.user_id);

    log.info(`← ${isGroup ? '[群' + ev.group_id + ']' : ''}${ev.user_id} ${name}: ${text.slice(0, 60)}`);

    // 简单管理指令（只对白名单或私聊主人生效）
    if (text === '/status' || text === '状态') {
      const c = store.proactiveCountToday();
      await onebot.sendText(isGroup ? ev.group_id : ev.user_id,
        `在线｜协议端${onebot.connected ? '已连接' : '未连接'}｜今日主动 ${c} 次｜模型 ${llm.provider}/${cfg.llm.model || '-'}`, kind === 'group' ? 'group' : 'private');
      return;
    }

    const extra = isGroup ? `群里 ${name} 刚说话。` : '';
    const { parts, provider, degraded } = await brain.reply(session, text, extra);
    if (!parts.length) return;

    const delay = humanDelay(parts.join(''));
    log.debug(`等待 ${Math.round(delay)}ms 后回复 (${provider}${degraded ? ',兜底' : ''})`);
    await sleep(delay);

    await sendParts(isGroup ? ev.group_id : ev.user_id, parts, kind);
    store.append(sid, 'assistant', parts.join('\n'), { kind, name });
    log.info(`→ ${parts.join(' / ').slice(0, 80)}`);
  } catch (e) {
    log.error('处理消息失败: ' + e.stack?.split('\n')[0] + ' | ' + e.message);
  }
});

const proactive = new Proactive({
  cfg, store, brain, onebot,
  onSend: (target, text, kind) => onebot.sendText(target, text, kind),
});

onebot.start();
proactive.start();

// 心跳
setInterval(() => {
  log.debug(`心跳 connected=${onebot.connected} sessions=${store.cache.size} model=${llm.provider}`);
}, 5 * 60 * 1000).unref?.();

function shutdown(sig) {
  log.info(`收到 ${sig}，退出`);
  proactive.stop();
  onebot.stop();
  setTimeout(() => process.exit(0), 300);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => log.error('未捕获 Promise: ' + (e?.message || e)));
process.on('uncaughtException', (e) => log.error('未捕获异常: ' + (e?.stack || e)));

log.info('大飞鱼已启动，等待协议端接入…');
