# Orsus 常驻记忆的 PostgreSQL、pgvector 和 ParadeDB BM25 基础设施

[English](README.md) | 中文

本目录提供团队或企业可选的 PostgreSQL 17、`pgvector`、ParadeDB `pg_search`（BM25）、`btree_gist` 基础设施，以及 `@moonweaveai/orsus-experimental-memory-pg` 使用的可选 OpenSearch BM25 适配器配置。个人版 Orsus 桌面默认使用 `@moonweaveai/orsus-experimental-memory-embedded`（`node:sqlite` 与 FTS5 BM25），无需 Docker。

## 服务

- **PostgreSQL、pgvector 与 ParadeDB BM25（`postgres`）**：
  - 镜像为 `paradedb/paradedb:0.28.0-pg17`，支持 `linux/amd64` 和 `linux/arm64`。
  - 宿主端口为 `${MEMORY_PG_PORT:-5439}`，映射到容器端口 `5432`。
  - 初始化时启用 `vector`、`pg_search` 和 `btree_gist`。
  - 角色按规范第 22.5 节配置：
    - `memory_migrator` 是模式和数据表所有者，具有 `NOSUPERUSER` 和 `NOBYPASSRLS`，仅用于 DDL 迁移。
    - `memory_app` 是应用运行角色，具有 `NOSUPERUSER` 和 `NOBYPASSRLS`，且并非所有者。所有租户范围内的表均启用 `FORCE ROW LEVEL SECURITY`。连接池事务必须执行 `SET LOCAL app.tenant_id`，并可在事务内执行 `SET LOCAL app.scope_set`，以防连接在租户之间泄漏数据。
    - `memory_readonly` 是只读审计和报表角色，具有 `NOBYPASSRLS`。
- **OpenSearch（`opensearch`，可选配置）**：
  - 执行 `docker compose --profile opensearch up -d` 启用。
  - 宿主端口为 `${MEMORY_OPENSEARCH_PORT:-9209}`，映射到容器端口 `9200`。

## 快速开始

```sh
docker compose up -d postgres
```

## 备份与重放墓碑恢复

备份会导出 `pg_dump --format=custom` 归档和外部持久墓碑 JSONL 账本：

```sh
./backup.sh ./backups
```

恢复快照时会重放最新的外部墓碑账本，并在重放期间启用范围读取屏障。恢复脚本应用递归删除闭包 `D_closure`、重置投影偏移，并重建 ParadeDB BM25 和 pgvector 索引，随后解除屏障：

```sh
./restore_with_tombstones.sh ./backups/agent_memory_<ts>.dump ./backups/tombstones_<latest>.jsonl agent_memory_restored
```

恢复后会重新设置应用和审计权限。运行角色能够读取迁移账本、插入上下文包回执，以及插入或删除 Retain 操作回执。更新回执需要模式所有者权限。

## 定向变异检查

在已安装工作区依赖且可使用 Docker 的环境下，从仓库根目录运行。脚本对临时副本中的源码执行变异，使用一次性的 PostgreSQL 17 容器和文件型 SQLite 数据库。每次运行需要指定新的报告路径。

```sh
python3 -B memory-system/eval/runner/storage_mutation_check.py --report /tmp/orsus-storage-mutations-2026-12-11.json
```
