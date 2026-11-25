/**
 * Space Files & All-Type Document Preview (/space/files):
 * Reuses the native DSH `FilesBody` and `PreviewBody` from `ui-sidebar-right` so mounted Space folders
 * and all supported formats (Markdown, Code, Excel/CSV, Office DOCX, PDF, HTML, Image, Text/Log) share
 * one unified preview surface across Space and Conversation.
 */
import { useState } from 'react'
import { Button, Card, IconPlus, StatusChip } from '../../ds/index.ts'
import { Page } from '../../app/Page.tsx'
import { navigate } from '../../app/router.ts'
import { loc, useLang } from '../../i18n/index.ts'
import { useCurrentSpace } from '../../store/index.ts'
import { FilesBody, PreviewBody } from '../../domain/ui-sidebar-right/RightSidebar.tsx'
import { DEMO_FILES, FS_TREE } from '../../store/domains/conversation.ts'
import css from './files.module.css'

const EMPTY_CHANGED = new Set(DEMO_FILES.map((f) => f.path))

export function FilesScreen() {
  const lang = useLang()
  const zh = lang === 'zh'
  const space = useCurrentSpace()
  const [selected, setSelected] = useState<string>(() => FS_TREE.find((n) => n.kind === 'file')?.path ?? 'README.md')
  const mounts = space?.mounts ?? []

  return (
    <Page
      width="full"
      title={zh ? '文件夹与文件预览' : 'Folders & File Preview'}
      subtitle={space ? `${loc(space.name, lang)} · ${zh ? '支持代码、Markdown、Excel/CSV、Word、PDF、HTML、图片与日志原生预览' : 'Native preview for Code, Markdown, Excel/CSV, Office, PDF, HTML, Images & Logs'}` : undefined}
      breadcrumb={[{ label: zh ? '空间' : 'Space', onClick: () => { navigate('/space') } }, { label: zh ? '文件与预览' : 'Files' }]}
      actions={
        <>
          <Button variant="ghost" onClick={() => { navigate('/space/settings?tab=folders') }}>
            {zh ? '管理挂载目录' : 'Manage mounts'}
          </Button>
          <Button
            variant="accent"
            icon={<IconPlus size={14} />}
            onClick={() => {
              const seed = zh ? `请帮我分析文件 ${selected} 的核心内容并提出改进建议` : `Analyze ${selected} and suggest improvements`
              navigate(`/session/new?seed=${encodeURIComponent(seed)}`)
            }}
          >
            {zh ? '在原生会话中讨论此文件' : 'Discuss in Conversation'}
          </Button>
        </>
      }
    >
      {mounts.length > 0 && (
        <div className={css.mountsBar}>
          <span className={css.mountsLabel}>{zh ? '已挂载目录' : 'Mounted folders'}</span>
          {mounts.map((m) => (
            <span key={m.id} className={css.mountChip}>
              <code>{m.path}</code>
              <StatusChip status={m.synced ? 'done' : 'running'} label={m.synced ? (zh ? '已同步' : 'Synced') : (zh ? '同步中' : 'Syncing')} />
            </span>
          ))}
        </div>
      )}

      <div className={css.split}>
        <Card padded={false} className={css.treeCard}>
          <div className={css.paneHead}>
            <strong>{zh ? '目录树' : 'Explorer'}</strong>
            <span className={css.paneCount}>{FS_TREE.filter((x) => x.kind === 'file').length} {zh ? '个文件' : 'files'}</span>
          </div>
          <div className={css.treeScroll}>
            <FilesBody changed={EMPTY_CHANGED} current={selected} onOpen={setSelected} />
          </div>
        </Card>

        <Card padded={false} className={css.previewCard}>
          <PreviewBody path={selected} />
        </Card>
      </div>
    </Page>
  )
}
