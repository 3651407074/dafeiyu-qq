import fs from 'node:fs';
import path from 'node:path';

/**
 * 轻量持久化：一个会话一个 json 文件。
 * 结构：
 *   { id, kind, name, messages: [{role, content, ts}], facts: [..], lastActive, counters }
 */
export class Store {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'sessions');
    fs.mkdirSync(this.dir, { recursive: true });
    this.cache = new Map();
    this.stateFile = path.join(dataDir, 'state.json');
    this.state = this.readJson(this.stateFile, { proactiveLog: [], bootAt: Date.now() });
  }

  readJson(file, fallback) {
    try {
      if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { /* 坏文件重建 */ }
    return fallback;
  }

  writeJson(file, obj) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 1));
    fs.renameSync(tmp, file);
  }

  fileFor(id) {
    return path.join(this.dir, String(id).replace(/[^\w.-]/g, '_') + '.json');
  }

  session(id, kind = 'private', name = '') {
    if (this.cache.has(id)) return this.cache.get(id);
    const s = this.readJson(this.fileFor(id), {
      id, kind, name, messages: [], facts: [], lastActive: 0, counters: {},
    });
    if (name) s.name = name;
    this.cache.set(id, s);
    return s;
  }

  append(id, role, content, meta = {}) {
    const s = this.session(id, meta.kind, meta.name);
    s.messages.push({ role, content: String(content).slice(0, 4000), ts: Date.now() });
    // 只保留近 400 条，其余压缩进 facts
    if (s.messages.length > 400) {
      const drop = s.messages.splice(0, s.messages.length - 400);
      this.compactFacts(s, drop);
    }
    s.lastActive = Date.now();
    this.save(id);
  }

  compactFacts(s, dropped) {
    // 极简事实抽取：保留带具体名词/偏好的句子
    for (const m of dropped) {
      if (m.role !== 'user') continue;
      const t = m.content;
      if (t.length > 8 && /我(喜欢|讨厌|在|要|想|刚|明|后|下|已经|不)/.test(t)) {
        s.facts.push({ t: t.slice(0, 160), ts: m.ts });
      }
    }
    if (s.facts.length > 60) s.facts = s.facts.slice(-60);
  }

  save(id) {
    const s = this.cache.get(id);
    if (!s) return;
    this.writeJson(this.fileFor(id), s);
  }

  recent(id, n = 20) {
    const s = this.session(id);
    return s.messages.slice(-n);
  }

  lastActive(id) {
    return this.session(id).lastActive || 0;
  }

  /** 所有聊过的会话 id */
  sessionIds() {
    try {
      return fs.readdirSync(this.dir).filter((f) => f.endsWith('.json'))
        .map((f) => f.replace(/\.json$/, ''));
    } catch { return []; }
  }

  markProactive(id, kind) {
    const today = new Date().toISOString().slice(0, 10);
    this.state.proactiveLog = (this.state.proactiveLog || []).filter((r) => r.day === today);
    this.state.proactiveLog.push({ day: today, id, kind, ts: Date.now() });
    this.writeJson(this.stateFile, this.state);
  }

  proactiveCountToday() {
    const today = new Date().toISOString().slice(0, 10);
    return (this.state.proactiveLog || []).filter((r) => r.day === today).length;
  }

  cacheGet(key, maxAgeMs) {
    const c = path.join(this.dir, '..', 'cache.json');
    const all = this.readJson(c, {});
    const v = all[key];
    if (!v) return null;
    if (Date.now() - v.ts > maxAgeMs) return null;
    return v.data;
  }

  cacheSet(key, data) {
    const c = path.join(this.dir, '..', 'cache.json');
    const all = this.readJson(c, {});
    all[key] = { ts: Date.now(), data };
    // 限制体积
    const keys = Object.keys(all);
    if (keys.length > 300) for (const k of keys.slice(0, 100)) delete all[k];
    this.writeJson(c, all);
  }
}
