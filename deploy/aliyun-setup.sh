#!/usr/bin/env bash
set -e

echo "=== XFreeDesk 阿里云服务器一键部署脚本 ==="
APP_DIR="/opt/xfreedesk"
DATA_DIR="/opt/xfreedesk-data"

mkdir -p "$DATA_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "[1/4] 安装 Node.js 20..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

echo "[2/4] 安装服务端依赖并编译..."
cd "$(dirname "$0")/.."
npm install --omit=dev --ignore-scripts
npm install --no-save typescript @types/node @types/ws @types/nodemailer @types/qrcode --ignore-scripts
npx tsc -p tsconfig.server.json

if ! command -v pm2 >/dev/null 2>&1; then
  echo "[3/4] 安装 PM2 进程守护..."
  npm install -g pm2
fi

echo "[4/4] 启动 XFreeDesk 信令与认证服务 (端口 9420)..."
PORT=9420 DATA_DIR="$DATA_DIR" pm2 start dist/server/signaling.js --name xfreedesk-server --update-env
pm2 save
pm2 startup || true

echo "部署完成！请确保阿里云安全组已放行 TCP 9420 端口。"
echo "客户端服务器地址填入：ws://$(curl -s ifconfig.me || echo '<你的公网IP>'):9420"
