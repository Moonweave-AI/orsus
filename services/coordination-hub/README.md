# Orsus Coordination Hub

English | [中文](README.zh.md)

Standalone self-hostable Coordination Hub for Orsus accounts, cross-device Space rosters, and invitations. It runs on Node 22.19+ / 24+ using only built-in `node:http` and `node:sqlite` (`DatabaseSync`) with zero external runtime dependencies.

## Quick start (Node)

After copying the example file, edit `.env` and set a strong `TICKET_KEY`.

```bash
cd services/coordination-hub
cp .env.example .env
TICKET_KEY=change-me node src/server.mjs
```

Verify the server:

```bash
curl http://127.0.0.1:8787/.well-known/orsus-coordination
```

## Quick start (Docker Compose)

```bash
cd services/coordination-hub
cp .env.example .env
docker compose up -d --build
```

## Connect Orsus to your server

Open Orsus **Sign in** or **Settings -> Account**, switch Coordination Server to **Self-hosted server URL**, enter your server URL (for example `https://hub.example.com` or `http://100.64.0.10:8787`), click **Test connection**, and save.

## Tests

```bash
npm test
```
