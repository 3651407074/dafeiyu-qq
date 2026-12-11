import { WebSocketServer } from 'ws';
import { EventEmitter } from 'node:events';
import { logger } from './log.js';

const log = logger('onebot');

/**
 * OneBot v11 反向 WebSocket 服务端。
 * Lagrange / NapCat / go-cqhttp 都支持这种接法：协议端主动连上来，我们在同一连接上收发 action。
 */
export class OneBot extends EventEmitter {
  constructor(cfg) {
    super();
    this.cfg = cfg;
    this.wss = null;
    this.conn = null;
    this.seq = 0;
    this.pending = new Map();
    this.selfId = cfg.persona?.selfQq || 0;
    this.lastEventAt = 0;
  }

  start() {
    const { listenPort, listenHost, wsPath } = this.cfg.onebot;
    this.wss = new WebSocketServer({
      host: listenHost,
      port: listenPort,
      path: wsPath || '/onebot/v11/ws',
      verifyClient: (info, cb) => {
        const token = this.cfg.onebot.accessToken;
        if (!token) return cb(true);
        const url = new URL(info.req.url, 'http://x');
        const got = url.searchParams.get('access_token')
          || (info.req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (got === token) return cb(true);
        log.warn('拒绝未授权连接');
        return cb(false, 401, 'unauthorized');
      },
    });

    this.wss.on('connection', (ws, req) => {
      log.info(`协议端已连接 ${req.socket.remoteAddress}`);
      this.conn = ws;
      ws.on('message', (buf) => this.onMessage(buf));
      ws.on('close', () => {
        if (this.conn === ws) this.conn = null;
        log.warn('协议端断开，等待重连');
        this.emit('disconnect');
      });
      ws.on('error', (e) => log.error('ws 错误: ' + e.message));
      this.emit('connect');
    });

    this.wss.on('error', (e) => log.error('WSS 启动失败: ' + e.message));
    this.wss.on('listening', () => {
      log.info(`监听 ws://${listenHost}:${listenPort}${wsPath}  等待协议端连接`);
    });
  }

  onMessage(buf) {
    let data;
    try { data = JSON.parse(buf.toString()); } catch { return; }
    this.lastEventAt = Date.now();

    if (data.echo !== undefined && data.echo !== null) {
      const p = this.pending.get(String(data.echo));
      if (p) {
        this.pending.delete(String(data.echo));
        clearTimeout(p.timer);
        if (data.status === 'ok' || data.retcode === 0) p.resolve(data.data ?? data);
        else p.reject(new Error(`retcode=${data.retcode} ${data.wording || data.message || ''}`));
      }
      return;
    }
    if (data.post_type) this.handleEvent(data);
  }

  handleEvent(ev) {
    switch (ev.post_type) {
      case 'message':
      case 'message_sent':
        this.emit('message', ev);
        break;
      case 'notice':
        this.emit('notice', ev);
        break;
      case 'meta_event':
        if (ev.meta_event_type === 'lifecycle' && this.conn) {
          log.info(`协议端上线 self_id=${ev.self_id}`);
          this.selfId = this.selfId || ev.self_id;
        }
        break;
      case 'request':
        this.emit('request', ev);
        break;
      default:
        break;
    }
  }

  get connected() {
    return !!this.conn && this.conn.readyState === 1;
  }

  call(action, params = {}, timeoutMs = 20000) {
    if (!this.connected) return Promise.reject(new Error('协议端未连接'));
    const echo = `e${++this.seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error(`action ${action} 超时`));
      }, timeoutMs);
      this.pending.set(echo, { resolve, reject, timer });
      this.conn.send(JSON.stringify({ action, params, echo }));
    });
  }

  /** 文本消息（自动转义成 OneBot 消息段） */
  async sendText(target, text, kind = 'private') {
    const message = [{ type: 'text', data: { text } }];
    return this.sendSegments(target, message, kind);
  }

  async sendSegments(target, message, kind = 'private') {
    if (kind === 'group') return this.call('send_group_msg', { group_id: Number(target), message });
    return this.call('send_private_msg', { user_id: Number(target), message });
  }

  async sendImage(target, image, kind = 'private') {
    // image: 支持 base64:// 、http(s):// 、file://
    return this.sendSegments(target, [{ type: 'image', data: { file: image } }], kind);
  }

  async getLoginInfo() {
    return this.call('get_login_info', {});
  }

  async getFriendList() {
    return this.call('get_friend_list', {});
  }

  async getGroupList() {
    return this.call('get_group_list', {});
  }

  async getMsg(messageId) {
    return this.call('get_msg', { message_id: Number(messageId) });
  }

  async setTyping() {
    // OneBot 无标准打字状态接口；保留空实现便于替换协议端
  }

  stop() {
    try { this.wss?.close(); } catch { /* ignore */ }
  }
}

/** 从消息段数组里抽纯文本（含 @、图片占位） */
export function extractText(ev) {
  const segs = Array.isArray(ev.message) ? ev.message : [];
  let out = '';
  for (const s of segs) {
    if (s.type === 'text') out += s.data?.text ?? '';
    else if (s.type === 'at') out += `@${s.data?.qq === 'all' ? '全体成员' : s.data?.qq} `;
    else if (s.type === 'image') out += '[图片]';
    else if (s.type === 'face') out += '';
    else if (s.type === 'reply') out += '';
  }
  if (!out && typeof ev.raw_message === 'string') out = ev.raw_message;
  return out.trim();
}

/** 判断是否 @ 了机器人 */
export function isAtMe(ev, selfId) {
  const segs = Array.isArray(ev.message) ? ev.message : [];
  return segs.some((s) => s.type === 'at' && String(s.data?.qq) === String(selfId));
}
