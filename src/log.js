import fs from 'node:fs';

let LOG_FILE = null;

export function initLog(file) {
  LOG_FILE = file;
  fs.mkdirSync(file.replace(/\/[^/]+$/, ''), { recursive: true });
}

function ts() {
  return new Date().toLocaleString('zh-CN', { hour12: false });
}

function write(level, scope, args) {
  const msg = args
    .map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()))
    .join(' ');
  const line = `[${ts()}] ${level} ${scope ? `(${scope}) ` : ''}${msg}`;
  if (level === 'ERROR') console.error(line); else console.log(line);
  if (LOG_FILE) {
    try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch { /* 日志失败不影响主流程 */ }
  }
}

export function logger(scope) {
  return {
    info: (...a) => write('INFO', scope, a),
    warn: (...a) => write('WARN', scope, a),
    error: (...a) => write('ERROR', scope, a),
    debug: (...a) => { if (process.env.FEIYU_DEBUG) write('DEBUG', scope, a); },
  };
}
