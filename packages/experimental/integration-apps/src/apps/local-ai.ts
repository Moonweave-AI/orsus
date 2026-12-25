/**
 * Shared schemas and presentation columns for local AI model servers (Ollama and OpenAI-compatible).
 * @module
 */

import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { z } from 'zod'

type TableColumns = NonNullable<Extract<ResultView, { readonly kind: 'table' }>['columns']>

/** Chat message object accepted by local AI chat operations. */
export const chatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']).describe('Speaker role'),
  content: z.string().min(1).describe('Message text'),
}).strict()

/** Common result table columns for embedding generation operations. */
export const EMBEDDING_RESULT_COLUMNS: TableColumns = [
  { field: 'model', label: { en: 'Model', zh: '模型' } },
  { field: 'count', label: { en: 'Vectors', zh: '向量数' } },
  { field: 'dimensions', label: { en: 'Dimensions', zh: '维度' } },
]
