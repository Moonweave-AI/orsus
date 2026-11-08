/** Official Shiki tokenization uses the shared light/dark syntax colors. */
import { $isTextNode } from 'lexical'
import { ShikiTokenizer, type Tokenizer } from '@lexical/code-shiki'
import githubLight from 'shiki/dist/themes/github-light.mjs'

const foregrounds = new Map<string, string>()
for (const rule of githubLight.tokenColors ?? []) {
  const foreground = rule.settings.foreground
  if (foreground === undefined) continue
  const scopes = (Array.isArray(rule.scope) ? rule.scope.join(' ') : rule.scope ?? '').toLowerCase()
  const category = scopes.includes('comment') ? 'comment'
    : scopes.includes('string') ? 'string'
      : scopes.includes('entity.name.function') ? 'function'
        : scopes.includes('constant') ? 'constant'
          : scopes.includes('variable') || scopes.includes('attribute-name') ? 'parameter'
            : scopes.includes('keyword') || scopes.includes('storage') || scopes.includes('entity.name.tag') ? 'keyword' : 'foreground'
  const color = foreground.toLowerCase()
  if (foregrounds.get(color) === undefined || foregrounds.get(color) === 'var(--shiki-foreground)')
    foregrounds.set(color, `var(--shiki-${category === 'foreground' ? category : `token-${category}`})`)
}

/** Token styles contain theme variables; code backgrounds remain owned by editor CSS. */
export const documentCodeTokenizer: Tokenizer = {
  ...ShikiTokenizer,
  defaultLanguage: null,
  defaultTheme: 'github-light',
  $tokenize(node, language) {
    const tokens = ShikiTokenizer.$tokenize.call(this, node, language)
    node.setStyle('')
    for (const token of tokens) if ($isTextNode(token)) token.setStyle(token.getStyle().replace(
      /color:\s*(#[\da-f]+)\s*;?/gi,
      (_declaration: string, color: string) => `color: ${foregrounds.get(color.toLowerCase()) ?? 'var(--shiki-foreground)'};`,
    ))
    return tokens
  },
}
