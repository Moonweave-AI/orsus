# Compute connections

English | [中文](compute.zh.md)

Use the Plugins page to connect an HTTPS endpoint with a token scoped to the workload list. Each app checks its connection with the same read that populates its workload view. `workloads.list` takes no arguments and returns identifiers, names and execution states up to the connection's item limit. A partial list does not establish cluster totals. Commands, scripts, environment variables, logs and notebook contents stay out of results.

| Service | Connection address and credentials | Workload |
| --- | --- | --- |
| [Kubernetes](https://kubernetes.io/docs/reference/kubernetes-api/workload-resources/pod-v1/) | API root, bearer token with permission to list pods, one namespace | Pod phase |
| [Docker Engine](https://docs.docker.com/reference/api/engine/version/v1.45/) | HTTPS proxy URL with a version suffix such as `/v1.45`, read-only proxy bearer token | Running and stopped containers |
| [Nomad](https://developer.hashicorp.com/nomad/api-docs/jobs) | API root, ACL token with `list-jobs` in the default namespace | Job status |
| [Slurm](https://slurm.schedmd.com/rest_api.html) | Versioned slurmrestd URL such as `https://cluster.example.org/slurm/v0.0.46`, user name and JWT | Scheduler job states |
| [Ray](https://docs.ray.io/en/latest/cluster/running-applications/job-submission/api.html) | Dashboard behind an authenticated HTTPS gateway, read-only bearer token | Submission and driver jobs |
| [JupyterLab](https://jupyter-server.readthedocs.io/en/latest/developers/rest-api.html) | Jupyter Server root including any user prefix, token with kernel list access | Running kernels and their execution states |

Docker connections require a gateway that handles any daemon client certificates upstream. Orsus does not open the Docker socket or configure mutual TLS in this connector. Keep the Ray dashboard and Docker daemon private.

## Nomad dispatch

For controlled submission, configure a single parameterized job ID on the connection and grant `dispatch-job` in the default namespace. Leave the field blank for read-only access. `jobs.dispatch` accepts only the exact configured ID in `job`, follows the connection write rule (ask by default) and sends an empty JSON object. The job must accept empty input. Only trusted administrators should be able to change its definition. Compute charges may apply, so the free-only setting blocks this connector. An accepted dispatch returns a child job ID. Check the scheduler before retrying an uncertain submission. Other compute connections only read status.
