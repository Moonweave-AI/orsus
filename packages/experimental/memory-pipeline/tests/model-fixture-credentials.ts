/** Resolved credentials for fixtures that intercept every model request. */

import { loadRuntimeCredentials } from '@moonweaveai/orsus-experimental-memory-models'

const loopback = 'http://127.0.0.1:1'

/** Fixture bindings isolated from the shell environment and local credential files. */
export const modelFixtureCredentials = loadRuntimeCredentials({
  envFilePaths: [],
  env: {
    GEMINI_API_KEY: 'stub',
    MEMORY_MODEL_WORKER_URL: loopback,
    DEEPSEEK_BASE_URL: loopback,
    OPENAI_BASE_URL: loopback,
    GEMINI_BASE_URL: loopback,
    VLLM_BASE_URL: loopback,
    LLAMACPP_BASE_URL: loopback,
  },
})
