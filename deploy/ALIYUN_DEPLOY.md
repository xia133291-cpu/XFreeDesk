# 阿里云免费服务器部署指南 (XFreeDesk)

## 1. 领取阿里云免费服务器
1. 登录阿里云官网，进入「免费试用」领取 **ECS 云服务器** 或 **轻量应用服务器**（建议系统选 **Ubuntu 22.04 / 24.04**，地域选离你最近的如上海/杭州/北京）。
2. 在阿里云控制台 **安全组 / 防火墙** 中放行以下端口：
   - **TCP `9420`**：XFreeDesk 认证接口与 WebSocket 信令端口。
   - （可选）若配置 HTTPS/WSS 域名，放行 **TCP `80` / `443`** 并用 Nginx 反代到 `127.0.0.1:9420`。

## 2. 一键部署（二选一）

### 方式 A：直接脚本部署（推荐，最快）
将本项目上传到服务器（例如 `/opt/xfreedesk`）后执行：
```bash
chmod +x deploy/aliyun-setup.sh
sudo ./deploy/aliyun-setup.sh
```
数据会持久化保存在 `/opt/xfreedesk-data/`（`users.json` 与 `auth-config.json`）。

### 方式 B：Docker Compose 部署
```bash
cd deploy
docker compose up -d --build
```

## 3. 客户端连接
打开 **XFreeDesk** 客户端：
1. 在登录页右上角点击「**服务器设置**」（或登录后进入「**设置与安全 → 网络、中继与认证**」）。
2. 将服务器地址改为：
   `ws://<你的阿里云公网IP>:9420`
3. 点击保存并重连，即可实现两台电脑跨公网账号互通、查看在线状态与远程控制。
