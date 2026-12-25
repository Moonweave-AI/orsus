/** Creating a rule: three ways side by side, template cards with the flow each one creates, and the template strip. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, ArrowUp, Bot, LayoutTemplate, Puzzle, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import { Button, IconButton, IconTile, Tabs, TrayCard, isComposingKey, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { CustomizeT } from '../locales.ts'
import type { AutomationConnection } from './apps.ts'
import { fieldValues, withoutUnknown, type Names, type RuleForm } from './model.ts'
import type { ProposalContext, Proposer } from './proposal.ts'
import { FlowPreview } from './summary.tsx'
import { CATEGORIES, TEMPLATES, exampleKey, formOfTemplate, type Category } from './templates.ts'
import css from '../Automations.module.css'

const { Menu } = kit

/** A rule opened in the editor before it is saved. */
export interface Draft {
  /** `own` shows every field; `ask` and `template` read as sentences with the agent's values marked. */
  readonly mode: 'own' | 'ask' | 'template'
  readonly form?: RuleForm | undefined
  /** Values an agent filled, keyed as {@link fieldValues} keys them. */
  readonly filled?: ReadonlyMap<string, string> | undefined
  readonly preview?: string | undefined
  readonly template?: string | undefined
}

type Card = (typeof TEMPLATES)[number]
type CreationWay = 'ask' | 'template'

type State =
  | { readonly kind: 'idle' }
  | { readonly kind: 'working' }
  | { readonly kind: 'question'; readonly text: string; readonly sessionId: string }
  | { readonly kind: 'failed'; readonly sessionId?: string | undefined }

/** One template as a card. */
function TemplateCard({ t, template, active, onPreview, onPick }: {
  readonly t: CustomizeT
  readonly template: Card
  readonly active?: boolean | undefined
  readonly onPreview?: ((template: Card) => void) | undefined
  readonly onPick: (template: Card) => void
}): ReactNode {
  const Mark = template.icon
  const From = template.fromIcon
  const To = template.toIcon
  return (
    <button
      type="button"
      className={css.card}
      data-active={active || undefined}
      aria-label={t(exampleKey(template.id))}
      onMouseEnter={() => { onPreview?.(template) }}
      onFocus={() => { onPreview?.(template) }}
      onClick={() => { onPick(template) }}
    >
      <IconTile icon={<Mark size={16} />} hue={template.hue} size={28} />
      <span className={css.cardTitle}>{t(exampleKey(template.id))}</span>
      <span className={css.cardBody}>{t(exampleKey(template.id, '.body'))}</span>
      <span className={css.flow}>
        <span className={css.flowPart}><From size={14} aria-hidden="true" />{t(exampleKey(template.id, '.from'))}</span>
        <span className={css.flowPart}>
          <ArrowRight size={12} aria-hidden="true" />
          <To size={14} aria-hidden="true" />
          {t(exampleKey(template.id, '.to'))}
        </span>
      </span>
    </button>
  )
}

const STRIP = ['answers', 'wrapup', 'bugs', 'check']

/**
 * Four templates above the table, with "All templates" and a close button.
 * @param props - copy and callbacks.
 * @returns the strip.
 */
export function TemplateStrip({ t, onPick, onAll, onClose }: {
  readonly t: CustomizeT
  readonly onPick: (template: Card) => void
  readonly onAll: () => void
  readonly onClose: () => void
}): ReactNode {
  return (
    <section className={css.strip} aria-label={t('au.templates')}>
      <div className={css.stripHead}>
        <h2 className={css.stripTitle}>{t('au.templates')}</h2>
        <Button variant="ghost" size="sm" onClick={onAll}>{t('au.templatesAll')}</Button>
        <IconButton icon={X} label={t('au.templatesHide')} onClick={onClose} />
      </div>
      <div className={css.stripCards}>
        {STRIP.flatMap(id => TEMPLATES.find(template => template.id === id) ?? []).map(template => (
          <TemplateCard key={template.id} t={t} template={template} onPick={onPick} />
        ))}
      </div>
    </section>
  )
}

/**
 * The "Create an automation" page: three ways side by side, then templates beside the flow of the pointed one.
 * @param props - copy, drafting, names, model availability, and the callbacks that open the editor.
 * @returns the creation view.
 */
export function CreateColumn({ t, propose, context, hasModel, connections, onDraft, onPick, onOpenSession }: {
  readonly t: CustomizeT
  /** Absent where no Session can be opened. */
  readonly propose?: Proposer | undefined
  readonly context: ProposalContext
  /** False when no model is set up; undefined while that is unknown. */
  readonly hasModel: boolean | undefined
  readonly connections: readonly AutomationConnection[]
  readonly onDraft: (draft: Draft) => void
  readonly onPick: (template: Card) => void
  readonly onOpenSession?: ((sessionId: string) => void) | undefined
}): ReactNode {
  const unavailable = propose === undefined || hasModel === false
  const [way, setWay] = useState<CreationWay>(unavailable ? 'template' : 'ask')
  const [sentence, setSentence] = useState('')
  const [state, setState] = useState<State>({ kind: 'idle' })
  const [category, setCategory] = useState<Category>('forYou')
  const [agent, setAgent] = useState<string | null>(null)
  const [left, setLeft] = useState<readonly string[]>([])
  const [previewedId, setPreviewedId] = useState<Card['id']>(TEMPLATES[0]?.id ?? 'bugs')
  const askRef = useRef<HTMLTextAreaElement>(null)
  const templatesRef = useRef<HTMLDivElement>(null)
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => { running.current?.abort() }, [])

  const chosen = context.agents.find(candidate => candidate.id === agent) ?? context.agents[0]
  const allowed = connections.filter(connection => !left.includes(connection.id))
  const visibleTemplates = TEMPLATES.filter(template => template.categories.includes(category))
  const previewTemplate = visibleTemplates.find(item => item.id === previewedId)
    ?? TEMPLATES.find(item => item.id === previewedId)
    ?? visibleTemplates[0]
    ?? TEMPLATES[0]

  const submit = (): void => {
    if (unavailable || sentence.trim() === '' || state.kind === 'working') return
    const controller = new AbortController()
    running.current = controller
    setState({ kind: 'working' })
    const agents = chosen === undefined ? context.agents : [chosen, ...context.agents.filter(other => other.id !== chosen.id)]
    void propose(sentence, { ...context, agents, connections: allowed }, controller.signal).then((result) => {
      if (running.current !== controller) return
      running.current = null
      if (result.kind === 'rule') {
        setState({ kind: 'idle' })
        const form = withoutUnknown(result.form, allowed, context.agents)
        onDraft({ mode: 'ask', form, filled: fieldValues(form), ...(result.preview === undefined ? {} : { preview: result.preview }) })
      } else if (result.kind === 'aborted') setState({ kind: 'idle' })
      else setState(result)
    })
  }
  const stop = (): void => {
    running.current?.abort()
    running.current = null
    setState({ kind: 'idle' })
  }
  const sessionId = state.kind === 'question' || state.kind === 'failed' ? state.sessionId : undefined
  const apps = allowed.length === connections.length || allowed.length === 0
    ? t('au.appsButton')
    : allowed.map(connection => connection.label).join(t('au.w.list'))

  const names: Names = { t, connections: allowed, agents: context.agents }
  return (
    <section className={css.create} aria-label={t('au.createTitle')}>
      <div className={css.createHead}>
        <div className={css.grow}>
          <h2 className={css.createTitle}>{t('au.createTitle')}</h2>
          <p className={css.lead}>{t('au.createLead')}</p>
        </div>
      </div>

      <div className={css.wayGrid} role="group" aria-label={t('au.createTitle')}>
        <button
          type="button"
          className={css.wayCard}
          data-active={way === 'ask' || undefined}
          onClick={() => {
            setWay('ask')
            askRef.current?.focus()
          }}
        >
          <IconTile icon={<Sparkles size={20} />} hue="indigo" size={36} />
          <span className={css.wayTitle}>{t('au.way.ask')}</span>
          <span className={css.wayBody}>{t('au.way.askBody')}</span>
        </button>

        <button
          type="button"
          className={css.wayCard}
          data-active={way === 'template' || undefined}
          onClick={() => {
            setWay('template')
            templatesRef.current?.querySelector('button')?.focus()
          }}
        >
          <IconTile icon={<LayoutTemplate size={20} />} hue="teal" size={36} />
          <span className={css.wayTitle}>{t('au.way.template')}</span>
          <span className={css.wayBody}>{t('au.way.templateBody')}</span>
        </button>

        <button
          type="button"
          className={css.wayCard}
          onClick={() => {
            stop()
            onDraft({ mode: 'own' })
          }}
        >
          <IconTile icon={<SlidersHorizontal size={20} />} hue="emerald" size={36} />
          <span className={css.wayTitle}>{t('au.way.own')}</span>
          <span className={css.wayBody}>{t('au.way.ownBody')}</span>
        </button>
      </div>

      <div className={css.composer}>
        <textarea
          ref={askRef}
          className={css.askText}
          rows={3}
          aria-label={t('au.describe')}
          placeholder={t('au.describePlaceholder')}
          value={sentence}
          readOnly={state.kind === 'working'}
          disabled={unavailable}
          onFocus={() => { setWay('ask') }}
          onChange={(event) => { setSentence(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || isComposingKey(event.nativeEvent)) return
            event.preventDefault()
            submit()
          }}
        />
        <div className={css.composerFoot}>
          {chosen !== undefined && (
            <Menu
              items={context.agents.map(candidate => ({
                id: candidate.id, label: candidate.name, checked: candidate.id === chosen.id,
                role: 'menuitemradio', onSelect: () => { setAgent(candidate.id) },
              }))}
              trigger={props => (
                <Button
                  {...props}
                  variant="ghost"
                  size="sm"
                  aria-label={`${t('au.draftAgent')}: ${chosen.name}`}
                  icon={<Bot size={14} />}
                >
                  {chosen.name}
                </Button>
              )}
            />
          )}
          {connections.length > 0 && (
            <Menu
              items={connections.map(connection => ({
                id: connection.id, label: connection.label, checked: !left.includes(connection.id),
                onSelect: () => {
                  setLeft(left.includes(connection.id)
                    ? left.filter(id => id !== connection.id)
                    : [...left, connection.id])
                },
              }))}
              trigger={props => <Button {...props} variant="ghost" size="sm" icon={<Puzzle size={14} />}>{apps}</Button>}
            />
          )}
          <span className={css.askStatus} role="status">{state.kind === 'working' ? t('au.making') : ''}</span>
          {state.kind === 'working'
            ? <Button variant="secondary" size="sm" onClick={stop}>{t('au.stop')}</Button>
            : <IconButton icon={ArrowUp} label={t('au.make')} disabled={unavailable || sentence.trim() === ''} onClick={submit} />}
        </div>
      </div>
      {propose !== undefined && hasModel === false && (
        <div className={css.notice}>
          <span className={css.grow}>{t('au.noModel')}</span>
          <Button variant="secondary" size="sm" onClick={() => { window.location.hash = '#/settings/models' }}>
            {t('au.openModels')}
          </Button>
        </div>
      )}
      {(state.kind === 'question' || state.kind === 'failed') && (
        <div className={css.notice} data-v={state.kind === 'failed' ? 'danger' : undefined} role="alert">
          <div className={css.grow}>
            <div>{t(state.kind === 'question' ? 'au.askedBack' : 'au.draftFailed')}</div>
            {state.kind === 'question' && (
              <>
                <p className={css.reply}>{state.text}</p>
                <p className={css.help}>{t('au.answerHint')}</p>
              </>
            )}
          </div>
          {sessionId !== undefined && onOpenSession !== undefined && (
            <Button variant="secondary" size="sm" onClick={() => { onOpenSession(sessionId) }}>{t('au.openSession')}</Button>
          )}
        </div>
      )}
      <div className={css.createSplit}>
        <div className={css.createMain}>
          <div ref={templatesRef} className={css.templateBlock}>
            <Tabs
              ariaLabel={t('au.examples')}
              value={category}
              onChange={(id) => {
                const next = id as Category
                setCategory(next)
                setWay('template')
                const first = TEMPLATES.find(item => item.categories.includes(next))
                if (first !== undefined) setPreviewedId(first.id)
              }}
              tabs={CATEGORIES.map(id => ({ id, label: t(`au.cat.${id}`) }))}
            />
            <div className={css.cards}>
              {visibleTemplates.map(template => (
                <TemplateCard
                  key={template.id}
                  t={t}
                  template={template}
                  active={previewTemplate?.id === template.id}
                  onPreview={(picked) => { setPreviewedId(picked.id) }}
                  onPick={(picked) => { stop(); onPick(picked) }}
                />
              ))}
            </div>
          </div>
        </div>

        <aside className={css.createPreview}>
          {previewTemplate !== undefined && (
            <TrayCard
              icon={<Sparkles size={16} />}
              title={t(exampleKey(previewTemplate.id))}
              actions={(
                <Button variant="ghost" size="xs" onClick={() => { stop(); onPick(previewTemplate) }}>
                  {t('au.useTemplate')}
                </Button>
              )}
            >
              <FlowPreview form={formOfTemplate(previewTemplate, t, chosen?.id ?? '', allowed)} names={names} />
            </TrayCard>
          )}
        </aside>
      </div>
    </section>
  )
}
