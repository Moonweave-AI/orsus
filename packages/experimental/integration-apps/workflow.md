# Workflow connections

English | [中文](workflow.zh.md)

Add an HTTPS connection in Plugins. Enter the service root shown below, including its deployment prefix, and a dedicated read token. Use the credential field for the token. Check the connection, open its workflow view, then limit agent access to selected workflow IDs. For a service without suitable token authentication, use a private gateway that authenticates the token and permits only the documented list request.

The free classification covers the self-hosted community software. Hosted plans, infrastructure and access gateways can have separate costs.

| Service | Connection and permissions | Returned metadata |
| --- | --- | --- |
| [Flowise](https://docs.flowiseai.com/api-reference/chatflows) | Server root and bearer token with permission to list chatflows in the active workspace. A prediction-only key cannot list flows. | Chatflow ID, name and deployment state when available |
| [Langflow](https://docs.langflow.org/api-flows) | Server root and a user API key sent in `x-api-key`. The request asks for flow headers and excludes examples. | Flow ID and name |
| [Activepieces](https://www.activepieces.com/docs/endpoints/flows/list) | Server root, project ID and an admin-console API key with project read access. Community Edition installations without API key support need a compatible gateway. A mismatched project invalidates the response. | Flow ID, current version name and enabled state |
| [Node-RED](https://nodered.org/docs/api/admin/methods/get/flows/) | Admin API root and bearer token granting `flows.read`. Orsus requests version 2 and keeps only tabs. | Tab ID, label and enabled state |
| [Prefect](https://github.com/PrefectHQ/prefect/blob/main/src/prefect/server/api/flows.py) | Workspace API root, including its account and workspace path for Cloud, or the server API root ending in `/api`. Use a Cloud API key or a gateway bearer token. | Registered flow ID and name from a read-only `POST flows/filter` |
| [Dagster](https://github.com/dagster-io/dagster/blob/master/python_modules/dagster-graphql/dagster_graphql/client/client_queries.py) | Deployment root before `/graphql`. Use a [Dagster+ user token](https://docs.dagster.io/api/graphql/graphql-client) or a gateway accepting `Dagster-Cloud-Api-Token`. The fixed GraphQL query asks for job names by repository. | Job name and an ID composed of URL-encoded location, repository and job names |
| [Temporal](https://github.com/temporalio/api/blob/master/temporal/api/workflowservice/v1/service.proto) | HTTP API root, namespace and a bearer token permitted to list executions. A gRPC-only endpoint needs an HTTP gateway. | Workflow ID, type name and execution state. Repeated runs can share a workflow ID. |

## Limits

`workflows.list` reads the first provider page, optionally selects an exact `workflow` ID from that page and returns at most the Host item limit. An empty filtered result does not establish that the workflow is absent. A provider may include entire definitions in its list response. Orsus discards nodes, scripts, settings, inputs, credentials and run payloads before returning metadata. Keep sensitive content out of workflow names and IDs. Overlarge or malformed responses fail the check. These connections cannot edit or deploy workflows.

For Flowise [prediction](https://docs.flowiseai.com/using-flowise/prediction), supply a separate [flow key](https://docs.flowiseai.com/configuration/authorization/chatflow-level) in the connection. Keep the workspace token for listing and lookup. Choose a trusted deployed `CHATFLOW`. Each `chatflows.predict` approval covers its exact `workflow` UUID, `name` and one `question`. Orsus rechecks the ID, name, deployment and type before sending. The server can change nodes under the same ID and name. Review its tools and possible charges before approving. The connector accepts no uploads or configuration overrides and returns only the flow ID and response text. Check the server before repeating a call whose outcome is unknown.

The tests use simulated HTTPS responses. Verify the service version, access rights and visible IDs on your deployment.
