# Orsus 协调服务中心（Coordination Hub）

[English](README.md) | 中文

可独立部署的自建 Orsus 协调服务，提供账号认证、跨设备 Space 成员同步与邀请管理。服务仅依赖 Node 22.19+ / 24+ 内置的 `node:http` 与 `node:sqlite`（`DatabaseSync`），零外部运行时依赖。

## 快速启动（Node）

复制示例文件后，编辑 `.env` 并设置强随机的 `TICKET_KEY`。

```bash
cd services/coordination-hub
cp .env.example .env
TICKET_KEY=change-me node src/server.mjs
```

验证服务状态：

```bash
curl http://127.0.0.1:8787/.well-known/orsus-coordination
```

## 快速启动（Docker Compose）

```bash
cd services/coordination-hub
cp .env.example .env
docker compose up -d --build
```

## 在 Orsus 中连接自建服务

打开 Orsus **登录弹窗** 或 **设置 -> 账号**，将协调服务切换为 **自建服务器 URL**，填写你的服务地址（例如 `https://hub.example.com` 或 `http://100.64.0.10:8787`），点击 **测试连接** 并保存即可。

## 运行测试

```bash
npm test
```
