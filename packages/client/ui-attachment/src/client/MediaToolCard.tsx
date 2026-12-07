/** Attachment cards for media tool calls, built from recorded result blocks. */
import { useMemo } from 'react'
import { Button, DisclosureRow, IconInspectOutlineRegular, IconSparkleRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsLocale, PropsRenderFactories } from '@moonweaveai/cantilune-client-ui-slots'
import type { ToolCallViewProps } from '@moonweaveai/cantilune-client-ui-tool/client'
import type { AttachmentGalleryKey, NS } from './locales.ts'
import css from './MediaToolCard.module.css'

type MediaToolCardProps = ToolCallViewProps & PropsLocale<typeof NS> & PropsRenderFactories

const TITLES: Readonly<Partial<Record<string, readonly [AttachmentGalleryKey, AttachmentGalleryKey]>>> = {
  image_generate: ['tool.imageGenerate.call', 'tool.imageGenerate.result'],
  image_edit: ['tool.imageEdit.call', 'tool.imageEdit.result'],
  speech_synthesize: ['tool.speechSynthesize.call', 'tool.speechSynthesize.result'],
}

/**
 * Present a media tool call with localized titles and its Session-authorized image loader.
 * @param props - recorded call stage, disclosure state, locale, and Factory renderer.
 * @returns a tool card with the settled result and any returned images.
 */
export function MediaToolCard({ toolName, phase, block, loadImage, useDisclosure, inspect, t, renderFactorySlot }:
MediaToolCardProps) {
  const { expanded, toggle } = useDisclosure()
  const result = phase === 'result' ? block : undefined
  const args = phase === 'start' ? block.argsRaw : result?.call?.argsRaw
  const { images, output } = useMemo(() => {
    const images = (result?.content ?? []).flatMap(part => part.type === 'image' ? [{ attachment: part.attachment }] : [])
    const lines = (result?.content ?? []).flatMap((part) => {
      switch (part.type) {
        case 'image': return []
        case 'text': return [part.text]
        case 'file': return [part.attachment.name]
        default: return [JSON.stringify(part)]
      }
    })
    const output = lines.length === 0 && result?.error !== undefined ? result.error.code : lines.join('\n')
    return { images, output }
  }, [result])
  const titles = TITLES[toolName]
  const succeeded = result?.isError === false
  const title = titles === undefined ? toolName : t(titles[succeeded ? 1 : 0])
  const displayTitle = result?.error?.code === 'interrupted' ? t('tool.stopped', { title })
    : result?.isError === true ? t('tool.failed', { title }) : title
  const expandable = args !== undefined || output.length > 0 || images.length > 0 || inspect !== undefined
  return <DisclosureRow
    icon={<IconSparkleRegular size={14} />}
    title={displayTitle}
    running={result === undefined}
    open={expanded && expandable}
    expandable={expandable}
    onToggle={toggle}
    expandOnRowClick
  >
    <div className={css.details}>
      {images.length > 1
        ? renderFactorySlot('attachment.gallery.content', { images, loadImage })
        : images.length === 1 && renderFactorySlot('conversation.images.content', { images, loadImage, align: 'start' })}
      {args !== undefined && <pre className={css.text}>{args}</pre>}
      {output.length > 0 && <pre className={css.text}>{output}</pre>}
      {inspect !== undefined && <Button type="button" size="sm" icon={<IconInspectOutlineRegular />} onClick={inspect}>
        {t('tool.inspect')}
      </Button>}
    </div>
  </DisclosureRow>
}
