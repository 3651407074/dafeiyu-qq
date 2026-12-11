#!/usr/bin/env bash
# 大飞鱼启动脚本：自动从 dsh 凭据里取 LLM key，不需要把密钥写进 config.json
set -euo pipefail
cd "$(dirname "$0")"

export FEIYU_CONFIG="${FEIYU_CONFIG:-$PWD/config.json}"

# 密钥解析优先级：已有环境变量 > dsh 凭据 > config.json 里的
if [ -z "${FEIYU_LLM_KEY:-}" ]; then
  if [ -f /root/.dsh/.credentials.yaml ]; then
    FEIYU_LLM_KEY="$(python3 - <<'PY' 2>/dev/null || true
import yaml
d = yaml.safe_load(open('/root/.dsh/.credentials.yaml'))
refs = d.get('refs', {})
for k in ('DEEPSEEK1_API_KEY',):
    if refs.get(k):
        print(refs[k]); break
PY
)"
  fi
fi
export FEIYU_LLM_KEY

# 默认走 deepseek1 中转，可用环境变量覆盖
export FEIYU_LLM_BASE="${FEIYU_LLM_BASE:-https://api.daapsaak.top/v1}"
export FEIYU_LLM_MODEL="${FEIYU_LLM_MODEL:-deepseek-v4.1-flash}"

exec node src/index.js "$@"