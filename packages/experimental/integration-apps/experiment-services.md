# TensorBoard and LangGraph

[中文](experiment-services.zh.md)

In Plugins → Apps, connect a server reachable from the Orsus Host. A loopback address refers to that Host. Supply the deployment base URL including any path prefix. Use HTTPS for credentials except on loopback. Choose no sign-in only for a server that explicitly allows it. Grant agents access to selected runs, assistants or threads on the app page. The server account determines what the member can see.

## TensorBoard

Use the [scalar plugin](https://github.com/tensorflow/tensorboard/blob/master/tensorboard/plugins/scalar/http_api.md), typically at a TensorBoard base URL such as `http://127.0.0.1:6006`. A proxy can require a bearer token or HTTP Basic credentials. The connection checks the scalar tag index. An empty index can mean the server has no runs with scalar summaries.

1. Read `runs.list` to get run names and tag counts.
2. Use `tags.list` with an exact run, for example `{"run":"train"}`. The connector omits tag descriptions.
3. Run `scalars.history` with a run and tag, for example `{"run":"train","tag":"loss","fromStep":100,"throughStep":500}`. Both step limits are optional and inclusive. Each point includes Unix time in seconds, step and value. Repeated steps keep their server order.

The two lists accept a zero-based offset. History defaults to the last page and counts the offset backwards from the end of the filtered series. Increase it by the number of points returned to read the previous page. TensorBoard may sample events before returning them. The Host applies its response byte limit before local filtering. A smaller step interval cannot reduce the server response size.

## LangGraph Agent Server

Choose a LangSmith API key, custom bearer token or no sign-in as required by the deployment. Connecting checks [assistant search](https://docs.langchain.com/langsmith/agent-server-api/assistants/search-assistants). Reading threads additionally requires [thread search](https://docs.langchain.com/langsmith/agent-server-api/threads/search-threads) access. Both operations use read-only POST requests with selected fields.

- `assistants.search` accepts an optional graph ID and offset. Results show the assistant ID, graph ID, name, version and resource key.
- `threads.search` accepts an optional status of `idle`, `busy`, `interrupted` or `error` and an offset. Results show the thread ID, resource key, status and update time. Both searches start at offset zero. Advance by the number of returned rows on an unrestricted page.
- `threads.status` takes the `resource` key from a thread result, including its `thread:` prefix. An empty result means the server returned no matching visible thread.
- `resources.list` provides a bounded first page for selecting access. Assistant and thread keys have different prefixes even if their UUIDs match. Choosing an assistant grants no thread access. Restricted lists can omit rows after the server has paged them.

To [create an assistant](https://docs.langchain.com/langsmith/agent-server-api/assistants/create-assistant), sign in with lookup and creation permissions. Pass `resource` and `graphId` from an authorized assistant plus a new `name` to `assistants.create`. After individual approval, Orsus [checks the source assistant](https://docs.langchain.com/langsmith/agent-server-api/assistants/get-assistant) and creates a separate assistant using graph defaults. The new ID is not added to the selection. If the outcome is unclear, check the assistant list before retrying.

The connector discards extra fields even when a server ignores the projection. It never requests thread state, message history, interrupt contents or run execution. It discards assistant settings returned during lookup or creation. IDs, names and scalar tags are still visible to authorized readers.
