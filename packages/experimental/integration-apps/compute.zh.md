# 连接计算资源

[English](compute.md) | 中文

在插件页填写 HTTPS 服务地址和有权列出工作负载的令牌。连接检查和应用概览使用同一个查询。`workloads.list` 无需参数，返回工作负载的 ID、名称和执行状态。返回条数受连接设置限制，不能用部分结果推算集群总量。结果不含命令、脚本、环境变量、日志或笔记本内容。

| 服务 | 连接地址与凭据 | 查询内容 |
| --- | --- | --- |
| [Kubernetes](https://kubernetes.io/docs/reference/kubernetes-api/workload-resources/pod-v1/) | API 根地址、一个命名空间及有权列出该命名空间内 Pod 的 Bearer 令牌 | Pod 所处阶段 |
| [Docker Engine](https://docs.docker.com/reference/api/engine/version/v1.45/) | 以版本号（如 `/v1.45`）结尾的 HTTPS 代理地址和代理的只读 Bearer 令牌 | 运行中和已停止的容器 |
| [Nomad](https://developer.hashicorp.com/nomad/api-docs/jobs) | API 根地址和在默认命名空间拥有 `list-jobs` 权限的 ACL 令牌 | 作业状态 |
| [Slurm](https://slurm.schedmd.com/rest_api.html) | 带版本号的 slurmrestd 地址（如 `https://cluster.example.org/slurm/v0.0.46`）、用户名和 JWT | 调度器中的作业状态 |
| [Ray](https://docs.ray.io/en/latest/cluster/running-applications/job-submission/api.html) | 通过 HTTPS 网关访问仪表盘，使用网关认可的只读 Bearer 令牌 | 提交的作业和驱动程序作业 |
| [JupyterLab](https://jupyter-server.readthedocs.io/en/latest/developers/rest-api.html) | Jupyter Server 根地址（保留用户路径前缀）和有权列出内核的令牌 | 运行中的内核及其执行状态 |

如果 Docker 守护进程要求客户端证书，请在网关配置证书。此连接器不打开 Docker 套接字，也不配置双向 TLS。请勿将 Ray 仪表盘或 Docker 守护进程暴露到公网。

## 调度 Nomad 作业

如需受控提交，请在连接中指定一个参数化作业的 ID，并在默认命名空间授予 `dispatch-job` 权限。留空则只能查询。`jobs.dispatch` 要求 `job` 与配置的 ID 完全一致，遵循连接的写入规则（默认询问），并发送空 JSON 对象。作业必须接受空输入。请仅允许可信管理员修改作业定义。计算可能产生费用，因此开启“仅免费”后会禁用此连接器。调度请求获接受后会返回子作业 ID。若提交结果不明，重试前请先在调度器中确认。其他计算资源连接仅支持查询状态。
