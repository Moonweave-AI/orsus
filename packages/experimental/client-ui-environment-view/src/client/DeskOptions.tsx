/** Local computer size, setup and network status shared by settings, the dock and the device picker. */

import type { ContainerRuntimeReadiness, DeskLifecycleRequest } from '../types.ts'
import css from './environment-view.module.css'
import { Button, type SelectOption } from '@moonweaveai/orsus-client-ui-primitives'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'

/**
 * Size presets of a new agent computer.
 * @param t - translator of the environment view dictionary.
 * @returns the options of a size select.
 */
export function deskSizeOptions(t: EnvironmentTranslate): readonly SelectOption[] {
  return [
    { id: 'small', label: t('lifecycle.size.small') },
    { id: 'medium', label: t('lifecycle.size.medium') },
    { id: 'large', label: t('lifecycle.size.large') },
  ]
}

/**
 * Whether one request can start a local computer, including first-time setup.
 * @param runtime - current runtime capabilities.
 * @returns whether the Host can start provisioning.
 */
export function canCreateComputer(runtime: ContainerRuntimeReadiness): boolean {
  return runtime.canProvisionLocalContainer || runtime.canBootstrapLocalContainer === true
}

/**
 * One line saying how agent computers reach the internet, with the person's VPN permission beside it.
 * @param props - route reported by the Host and the member action.
 * @returns the line, or nothing without a reported route.
 */
export function NetworkLine({ network, busy, onLifecycle, t, className = css.settingsHint }: {
  readonly network: ContainerRuntimeReadiness['network']
  readonly busy: boolean
  readonly onLifecycle: (request: DeskLifecycleRequest) => void
  readonly t: EnvironmentTranslate
  /** Placement class; the settings hint by default. */
  readonly className?: string | undefined
}) {
  if (network === undefined) return null
  const asking = network.cause === 'vpn-consent' || network.cause === 'proxy-dns-consent'
  return (
    <p className={className} role="status" data-network={network.route}>
      {t(network.route === 'none' ? `network.cause.${network.cause ?? 'offline'}` : `network.${network.route}`)}
      {(asking || network.vpnConsent) && <>
        {' '}
        <Button type="button" variant={asking ? 'primary' : 'ghost'} size="xs" disabled={busy}
          onClick={() => { onLifecycle({ action: 'vpn-access', allowed: asking }) }}>
          {t(asking ? 'network.vpnAllow' : 'network.vpnStop')}
        </Button>
      </>}
    </p>
  )
}

/**
 * Describe the setup needed on first use and the network route.
 * @param props - current Host capabilities, member action and localized copy.
 * @returns setup progress and the route line.
 */
export function ComputerSetup({ runtime, busy, onLifecycle, t }: {
  readonly runtime: ContainerRuntimeReadiness
  readonly busy: boolean
  readonly onLifecycle: (request: DeskLifecycleRequest) => void
  readonly t: EnvironmentTranslate
}) {
  // Image steps happen after the engine already answers.
  const image = runtime.setup?.stage === 'download-image' || runtime.setup?.stage === 'import-image' || runtime.setup?.stage === 'no-image'
  const setup = image || !runtime.canProvisionLocalContainer ? runtime.setup : undefined
  return <>
    {setup !== undefined && (
      <p className={css.settingsHint} role="status" data-setup-failed={setup.failed === true || undefined}>
        {setup.stage === 'no-image' ? t('setup.no-image')
          : t(setup.failed === true ? 'setup.failed' : 'setup.running', {
            step: setup.percent === undefined ? t(`setup.${setup.stage}`) : `${t(`setup.${setup.stage}`)} ${setup.percent}%`,
          })}
      </p>
    )}
    {setup?.problem !== undefined && (
      <p className={css.settingsHint} data-setup-problem={setup.problem}>
        {t(`setup.problem.${setup.problem}`)}
        {setup.detail ? <><br />{t('setup.problem.read', { detail: setup.detail })}</> : null}
      </p>
    )}
    {!runtime.canProvisionLocalContainer && runtime.canBootstrapLocalContainer === true && (
      <p className={css.settingsHint}>{t('lifecycle.bootstrap')}</p>
    )}
    <NetworkLine network={runtime.network} busy={busy} onLifecycle={onLifecycle} t={t} />
  </>
}

/**
 * Whether an option is the engine Orsus sets up itself.
 * @param id - install option id.
 * @returns whether it is Orsus's own.
 */
export function isManagedRuntime(id: string): boolean {
  return id.endsWith('-orsus')
}

/**
 * Installed runtime launchers and platform-specific setup links.
 * @param props - Host detection, current operation state and member action.
 * @returns setup choices shared by the picker, dock and settings.
 */
export function RuntimeOptions(props: {
  readonly runtime: ContainerRuntimeReadiness
  readonly busy: boolean
  readonly onStart: (request: Extract<DeskLifecycleRequest, { action: 'start-runtime' }>) => void
  readonly t: EnvironmentTranslate
}) {
  return (
    <ul className={css.runtimeOptionList}>
      {props.runtime.installOptions.map(option => (
        <li key={option.id} className={css.runtimeOptionRow}>
          {option.canStart ? (
            <Button type="button" variant="secondary" size="sm" disabled={props.busy}
              onClick={() => { props.onStart({ action: 'start-runtime', runtimeId: option.id }) }}>
              {isManagedRuntime(option.id) ? props.t('setup.button') : props.t('lifecycle.startRuntime', { runtime: option.label })}
            </Button>
          ) : option.url?.startsWith('https://') ? (
            <a className={css.runtimeOptionName} href={option.url} target="_blank" rel="noopener noreferrer">{option.label}</a>
          ) : <span className={css.runtimeOptionName}>{option.label}</span>}
          {option.command !== undefined && <code className={css.runtimeOptionCmd}>{option.command}</code>}
        </li>
      ))}
    </ul>
  )
}
