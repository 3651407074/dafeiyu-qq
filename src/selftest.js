import fs from 'node:fs';
import { loadConfig } from './config.js';
import { initLog, logger } from './log.js';
import { Store } from './store.js';
import { LLM } from './llm.js';
import { Brain } from './brain.js';
import { biliHot, baiduHot, pickVideo, videoMaterial } from './feed.js';

initLog('/tmp/feiyu-selftest.log');
const log = logger('selftest');
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
};

const { cfg } = loadConfig();
console.log('\n=== 1. 配置 ===');
ok('config 载入', !!cfg.llm.provider, `provider=${cfg.llm.provider} model=${cfg.llm.model || '-'}`);
ok('人格文件存在', (() => { try { return fs.readFileSync(cfg.persona.promptFile, 'utf8').length > 100; } catch { return false; } })());

console.log('\n=== 2. 存储 ===');
const store = new Store(cfg.storage.dataDir);
store.append('private:10001', 'user', '我最近在学 Rust，有点卡在所有权');
store.append('private:10001', 'assistant', '所有权就是谁持有谁负责释放，你先别急着clone');
const s = store.session('private:10001');
ok('写入/读取会话', s.messages.length >= 2, `${s.messages.length} 条`);
ok('事实抽取', Array.isArray(s.facts));

console.log('\n=== 3. LLM ===');
const llm = new LLM(cfg.llm);
const brain = new Brain(cfg, llm, store);
const r = await brain.reply(s, '今天累死了，加班到现在');
ok('生成回复', r.parts.length > 0, `[${r.provider}] ${r.parts.join(' / ').slice(0, 60)}`);
ok('分段器', brain.split('第一句。第二句！第三句？').length === 1 || brain.split('第一句。\n第二句').length === 2);

console.log('\n=== 4. 内容源 ===');
try {
  const hot = await biliHot(5);
  ok('B站热门', hot.length > 0, `${hot.length} 条，例：${hot[0]?.title?.slice(0, 24)}`);
} catch (e) { ok('B站热门', false, e.message); }
try {
  const b = await baiduHot(5);
  ok('百度热搜', b.length > 0, b.slice(0, 2).map((x) => x.word).join(' / '));
} catch (e) { ok('百度热搜', false, e.message); }
try {
  const v = await pickVideo({ interest: ['科技'], seen: new Set() });
  ok('挑选视频', !!v, v?.title?.slice(0, 30));
  if (v) {
    const m = await videoMaterial(v);
    ok('视频素材', m.brief.length > 20, `${m.comments.length} 条热评`);
    const react = await brain.reactionToVideo(s, m);
    ok('视频感想生成', react.length > 0, react.join(' / ').slice(0, 50));
  }
} catch (e) { ok('视频链路', false, e.message); }

console.log(`\n结果: ${pass} 通过, ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
