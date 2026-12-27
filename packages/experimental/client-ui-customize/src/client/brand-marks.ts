/** Names of the logos drawn in `brand-artwork.json`. */
export const drawnMarks = [
  'activepieces', 'aim', 'amazons3', 'apprise', 'bair', 'bangumi', 'biorxiv', 'cada', 'cninfo', 'cohere', 'comfyui',
  'corl', 'crates', 'crossref', 'dagster', 'datacommons', 'datagov', 'dingtalk', 'ecva', 'emnlp', 'emqx', 'eurlex',
  'europepmc', 'federalregister', 'feishu', 'flowise', 'fred', 'ft', 'gamespot', 'gdelt', 'gotify', 'hai',
  'headscale', 'hkex', 'icra', 'ifanr', 'ifeng', 'imf', 'infzm', 'invokeai', 'ithome', 'jmap', 'koboldcpp', 'kr36',
  'llamacpp', 'localai', 'mediamtx', 'medrxiv', 'microsoft-todo', 'mittr', 'mlx', 'mobbin', 'nature', 'netbird',
  'npr', 'oecd', 'onedrive', 'onenote', 'openalex', 'opendatalab', 'openmeteo', 'openml', 'openreview', 'openvsx',
  'outlook', 'playwright', 'qbitai', 'r12306', 'rss_conf', 'sec', 'sglang', 'sharepoint', 'shixiseng', 'shlab',
  'slack', 'slurm', 'sspai', 'stalwart', 'teams', 'tencent-meeting', 'twilio', 'unsdg', 'verge', 'vscode', 'wecom',
  'worldbank', 'wps', 'xigua', 'zhipu',
] as const

/** Name of one drawn logo. */
export type DrawnMarkSlug = typeof drawnMarks[number]
