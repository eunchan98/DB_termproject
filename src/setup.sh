#!/usr/bin/env bash
# JamRoom 서버 설치·실행 스크립트 (실습 서버 203.252.136.17 기준)
#   bash setup.sh          처음 설치: .env 작성 → DB 초기화(스키마+초기 데이터) → 웹 서버 실행
#   bash setup.sh start    웹 서버만 다시 실행
#   bash setup.sh stop     웹 서버 중지
#   bash setup.sh reset    DB만 다시 초기화
set -e
cd "$(dirname "$0")"
export TZ=Asia/Seoul

# 1) Node.js: 서버에 18 이상이 있으면 그것을, 없으면 함께 들어 있는 실행 파일을 쓴다
if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 18 ]; then
  NODE_BIN="$(command -v node)"
else
  if [ ! -x runtime/node ]; then
    if [ ! -f node-runtime.tar.gz ]; then
      echo "[setup] Node.js 18 이상이 필요합니다. 설치한 뒤 npm ci && npm run build 를 하고 다시 실행하세요." >&2
      exit 1
    fi
    echo "[setup] 서버에 Node.js가 없어 동봉된 Node.js를 풉니다..."
    mkdir -p runtime && tar -xzf node-runtime.tar.gz -C runtime
  fi
  NODE_BIN="$(pwd)/runtime/node"
fi
export PATH="$(dirname "$NODE_BIN"):$PATH"
echo "[setup] Node.js $(node -v) ($NODE_BIN)"
if [ ! -f dist/server.js ]; then
  echo "[setup] 빌드 결과(dist/)가 없습니다. 먼저 npm ci && npm run build 를 실행하세요." >&2
  exit 1
fi

# 2) .env (DB 접속 정보) - 비밀번호는 화면에 표시하지 않고 입력받아 이 파일에만 저장
if [ ! -f .env ]; then
  ID="$(whoami)"
  read -r -s -p "[setup] DB 비밀번호 입력 (DB 비밀번호, 바꿨다면 바꾼 것. 화면에 안 보임): " PW; echo
  # 비밀번호에 @ : / 같은 특수문자가 있어도 주소가 깨지지 않도록 URL 인코딩
  PW_ENC="$(python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$PW" 2>/dev/null || printf '%s' "$PW")"
  cat > .env <<EOF
DATABASE_URL=postgres://${ID}:${PW_ENC}@127.0.0.1:5433/${ID}
PORT=60037
EOF
  chmod 600 .env
  echo "[setup] .env 작성 완료 (DB: ${ID}@127.0.0.1:5433/${ID})"
fi

# 3) 로그인 쿠키 서명 키: .env에 없으면 무작위로 만들어 추가 (기존 설치를 덮어쓴 경우도 여기서 채워진다)
if ! grep -q '^SESSION_SECRET=' .env; then
  SECRET="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  echo "SESSION_SECRET=${SECRET}" >> .env
  chmod 600 .env
  echo "[setup] .env에 로그인 쿠키 서명 키(SESSION_SECRET) 추가"
fi

port_in_use() { (ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null) | grep -q ":$1 "; }

start() {
  stop quiet
  PORT=$(grep '^PORT=' .env | cut -d= -f2)
  while port_in_use "$PORT"; do PORT=$((PORT+1)); done        # 다른 사람이 쓰는 포트면 다음 번호로
  sed -i "s/^PORT=.*/PORT=${PORT}/" .env
  nohup node dist/server.js > server.log 2>&1 &
  echo $! > server.pid
  sleep 1.5
  if kill -0 "$(cat server.pid)" 2>/dev/null; then
    echo "[setup] 웹 서버 실행 중 (PID $(cat server.pid), 포트 ${PORT})"
    echo "        브라우저: http://203.252.136.17:${PORT}"
    echo "        외부에서 안 열리면 내 PC에서: ssh -p 22222 -L ${PORT}:localhost:${PORT} $(whoami)@203.252.136.17"
    echo "                          그다음 브라우저로 http://localhost:${PORT}"
  else
    echo "[setup] 웹 서버 실행 실패. server.log:"; tail -20 server.log; exit 1
  fi
}
stop() {
  if [ -f server.pid ] && kill -0 "$(cat server.pid)" 2>/dev/null; then kill "$(cat server.pid)"; [ "$1" = quiet ] || echo "[setup] 웹 서버 중지"; fi
  rm -f server.pid
}

case "${1:-install}" in
  install) ./jamroom db-init; start ;;
  start)   start ;;
  stop)    stop ;;
  reset)   ./jamroom db-init ;;
  *) echo "사용법: bash setup.sh [install|start|stop|reset]" ;;
esac
