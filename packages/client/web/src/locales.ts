/**
 * Copy of the boot page, which is drawn before the locale service exists: it follows the system language.
 * @module @moonweaveai/orsus-client-web/src/locales
 */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  starting: '正在启动 Orsus：加载各个组件…',
  slow: '仍在启动。安装或更新后的第一次启动可能需要几分钟，请保持窗口打开。',
  failed: 'Orsus 启动失败。请关闭后重新打开；如果仍然失败，请把下面的内容发给支持人员。',
}

/** English dictionary. */
export const en: typeof zh = {
  starting: 'Starting Orsus: loading its parts…',
  slow: 'Still starting. The first start after installing or updating can take a few minutes. Keep this window open.',
  failed: 'Orsus could not start. Close it and open it again. If it still fails, send the text below to support.',
}
