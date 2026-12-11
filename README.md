# 大飞鱼 —— QQ 智能体

一个住在你 QQ 里的「人」：自动回复、主动找你聊天、自己刷视频看热榜然后跟你分享。
手机关机也在线（只要跑它的机器开着）。

## 架构

```
┌──────────┐   反向WebSocket    ┌──────────────┐    HTTPS     ┌─────────────┐
│ Lagrange  │ ─────────────────▶ │  大飞鱼 bot   │ ───────────▶ │ LLM (OpenAI  │
│ (QQ协议端) │  ws://127.0.0.1:  │  Node.js     │              │ 兼容接口)     │
│  扫码登录  │     8080/ws       │  本项目       │              └─────────────┘
└──────────┘                    └──────┬───────┘
                                       │ HTTPS
                                ┌──────▼───────┐
                                │ B站热门/热评   │
                                │ 百度热搜       │
                                └──────────────┘
```

- **协议端**：Lagrange.OneBot（Linux arm64 自包含包已附带在 `deploy/`），用大飞鱼的 QQ 号扫码登录，把 QQ 的收发消息转成 OneBot v11 标准事件。
- **机器人**：本项目的 Node.js 服务，负责人格、记忆、回复、主动发言、刷视频。
- **模型**：任何 OpenAI 兼容 `/chat/completions` 接口（DeepSeek 中转、Kimi、GLM、Ollama 本地都行）。

## 快速开始

```bash
# 1. 装依赖（只需 node + 一个包）
npm install

# 2. 配置模型 key（不想动文件就设环境变量）
export FEIYU_LLM_KEY=sk-xxxx          # 或写进 config.json 的 llm.apiKey
export FEIYU_LLM_BASE=https://api.daapsaak.top/v1
export FEIYU_LLM_MODEL=deepseek-v4.1-flash

# 3. 配置要主动找谁聊（你的 QQ 号）
#    编辑 config.json: proactive.targets = [你的QQ号]

# 4. 一键启动（先机器人、后协议端）
./start-all.sh
#    首次运行 Lagrange 会打印二维码 —— 用大飞鱼的 QQ 号在手机 QQ 里扫码登录

# 5. 用另一个 QQ 加大飞鱼好友，发条消息试试
```

## 日常运维

```bash
# 看日志
tail -f data/dafeiyu.log

# 停止
pkill -f "src/index.js"; pkill -f Lagrange.OneBot

# 自检（不连 QQ，验证模型/视频源/记忆）
node src/selftest.js

# 模拟协议端全链路测试（不登 QQ）
node src/mock-onebot.js "在吗"
```

## 核心能力对照

| 你要的 | 实现 | 配置项 |
|---|---|---|
| 主动自动聊天 | 定时器随机 45~150 分钟触发一次，四种话术（分享视频/热搜/想起你说过的话/直接想你） | `proactive.*` |
| 手机关机也发消息 | 跑在服务器/任何不关机的设备上，与手机无关；QQ 是云端收发的 | 部署位置，见下 |
| 上网刷视频 | B站全站+分区热门 API、视频热评、百度热搜，看完让模型用自己的话分享 | `feed.*` |
| 记得聊过什么 | 每个会话本地 JSON 持久化，超长历史压缩成事实条目长期保留 | `storage.*` |
| 像人不像机器人 | 人格提示词 + 打字延迟 + 分条发送 + 静默时段 + 频率上限 | `prompts/dafeiyu.txt`、`chat.*` |

## 手机关机也在线：部署位置选择

QQ 的收发消息是腾讯云端的，协议端只要在任何一台联网开机机器上跑，大飞鱼就永远在线：

| 方案 | 说明 | 适合 |
|---|---|---|
| **本容器（当前就在跑）** | `./start-all.sh` 即可；手机充着电挂着就行 | 最快上手 |
| **VPS / 云服务器** | 把 `feiyu-qq/`（不含 node_modules）拷上去，装 node，`npm i && ./start-all.sh`；配 systemd 见 `deploy/dafeiyu.service` | **真正 24h 在线（推荐）** |
| Termux + proot 手机 | 同容器方式，但手机关机就下线 | 玩具 |

## 目录

```
feiyu-qq/
├── run.sh                 启动机器人（自动取 dsh 凭据里的 key）
├── start-all.sh           一键启动机器人 + Lagrange
├── config.json            运行配置（key 用环境变量注入即可）
├── config.example.json    全量配置模板（含注释性字段）
├── prompts/dafeiyu.txt    人格提示词（改成你想要的样子）
├── src/
│   ├── index.js           主程序
│   ├── onebot.js          OneBot v11 反向 WS 服务端
│   ├── brain.js           人格组装 / 上下文 / 分条输出
│   ├── llm.js             模型调用（openai/anthropic/rule 三通道）
│   ├── proactive.js       主动发言调度
│   ├── feed.js            B站/热搜 内容源
│   ├── store.js           会话记忆持久化
│   ├── config.js          配置装载
│   ├── log.js             日志
│   ├── mock-onebot.js     模拟协议端（全链路测试）
│   └── selftest.js        自检
├── deploy/
│   ├── lagrange/          Lagrange.OneBot arm64（已配置好反向 WS）
│   ├── lagrange.tar.gz    原始包
│   └── dafeiyu.service    systemd 单元（VPS 用）
└── data/                  运行时记忆和日志（自动生成）
```

## 常改的配置

```jsonc
// config.json
"proactive": {
  "targets": [123456],          // 你的 QQ 号，主动找你聊
  "minIntervalMinutes": 45,     // 最短间隔
  "maxIntervalMinutes": 150,    // 最长间隔
  "quietHours": [1, 8],         // 凌晨 1-8 点睡觉，不主动发
  "maxPerDay": 12,              // 一天最多主动 12 次
  "shareVideoProbability": 0.45 // 45% 概率是分享视频
},
"chat": {
  "whitelist": [],              // 空=所有人可聊；填 QQ 号=只理这些人
  "groupNeedAt": true           // 群里要 @她 才回
}
```

## 已验证

- ✅ `node src/selftest.js`：配置/存储/LLM/分段/B站热门/百度热搜/视频素材 全通过
- ✅ `node src/mock-onebot.js`：模拟协议端全链路，收到 3 条自然回复（"在呢在呢"、"四点了才回我，你们公司是不是不给活人下班啊"…）
- ✅ 主动发言实测：自动刷到视频 → 生成 "刚刷到一个视频，讲机器人半夜自己上网冲浪，结果学会跟人抬杠了，笑死"
- ✅ Lagrange arm64 在本容器可运行（需 `DOTNET_GCHeapHardLimit` 环境变量）
