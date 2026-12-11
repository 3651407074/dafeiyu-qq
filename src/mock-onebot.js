/**
 * 模拟协议端（Lagrange/NapCat）连上来，验证整条链路。
 * 用法：node src/mock-onebot.js [消息文本]
 */
import { WebSocket } from 'ws';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const url = `ws://${cfg.onebot.listenHost}:${cfg.onebot.listenPort}${cfg.onebot.wsPath}?access_token=${encodeURIComponent(cfg.onebot.accessToken)}`;
const text = process.argv[2] || '在吗，今天好累';

console.log('连接', url);
const ws = new WebSocket(url);
let replied = [];

ws.on('open', () => {
  console.log('已连接，发送测试消息:', text);
  // 1. 模拟上线
  ws.send(JSON.stringify({
    post_type: 'meta_event', meta_event_type: 'lifecycle', sub_type: 'connect', self_id: 10000, time: Math.floor(Date.now() / 1000),
  }));
  // 2. 模拟一条私聊
  setTimeout(() => {
    ws.send(JSON.stringify({
      post_type: 'message',
      message_type: 'private',
      sub_type: 'friend',
      self_id: 10000,
      user_id: 20001,
      time: Math.floor(Date.now() / 1000),
      message_id: 1,
      raw_message: text,
      message: [{ type: 'text', data: { text } }],
      sender: { user_id: 20001, nickname: 'YG' },
    }));
  }, 400);
});

ws.on('message', (buf) => {
  const d = JSON.parse(buf.toString());
  if (d.action) {
    console.log('  [action]', d.action, JSON.stringify(d.params).slice(0, 120));
    // 回执
    ws.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 42 }, echo: d.echo }));
    if (d.action === 'send_private_msg' || d.action === 'send_group_msg') {
      const t = (d.params.message || []).filter((s) => s.type === 'text').map((s) => s.data.text).join('');
      replied.push(t);
      console.log('  >>> 大飞鱼:', t);
    }
  }
});

setTimeout(() => {
  console.log('\n收到回复条数:', replied.length);
  ws.close();
  process.exit(replied.length ? 0 : 1);
}, 25000);