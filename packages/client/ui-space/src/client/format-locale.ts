/** Active product locale for dates, times, and numbers rendered by Space pages. */

let active: string | undefined

/**
 * Bind the formatting locale to the product locale service.
 * @param locale - product locale runtime.
 * @returns disposer that clears the binding.
 */
export function bindFormatLocale(locale: {
  getLocale(): { active: string }
  subscribe(listener: () => void): () => void
}): () => void {
  const read = (): void => {
    const { active: language } = locale.getLocale()
    active = language === 'zh' ? 'zh-CN' : language
  }
  read()
  const unsubscribe = locale.subscribe(read)
  return () => { unsubscribe(); active = undefined }
}

/**
 * Read the locale to pass to `Intl` and `toLocale*` formatters.
 * @returns the active BCP 47 locale, or undefined before the binding exists so the environment default applies.
 */
export function appLocale(): string | undefined {
  return active
}
