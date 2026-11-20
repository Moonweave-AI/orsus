import { Button, EmptyState, IconSearch } from '../ds/index.ts'
import { useT } from '../i18n/index.ts'
import { Page } from './Page.tsx'
import { navigate } from './router.ts'
import { ROUTES } from './routes.ts'

/** Shown for routes no screen has registered yet (domain builders add them with registerScreen). */
export function NotBuilt({ route }: { route: string }) {
  const t = useT()
  return (
    <Page title={t('shell.notBuilt')}>
      <EmptyState icon={<IconSearch size={20} />} title={t('shell.notBuilt')} body={t('shell.notBuiltBody', { route })} primary={<Button variant="primary" onClick={() => { navigate(ROUTES.home) }}>{t('shell.goHome')}</Button>} />
    </Page>
  )
}
