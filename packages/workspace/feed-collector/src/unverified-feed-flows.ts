/** Research flows whose requested datasets still need confirmed readers. */
import type { FeedFlow } from './types.ts'

/** One research flow with a missing or partial reader. */
export interface UnverifiedFeedFlow {
  sourceName: string
  flow: FeedFlow
  status: 'oss_supported' | 'browser_capture_design' | 'unresolved'
  /** Dataset exposed by a narrower reader and the portion of the requested flow still missing. */
  partialReason?: string
}

/** Open-source, browser, and unresolved flows with remaining collection gaps. */
export const unverifiedFeedFlows: readonly UnverifiedFeedFlow[] = [
  { sourceName: 'OpenXLab', flow: 'F2', status: 'browser_capture_design',
    partialReason: '仅有已收藏数据集的公开修订读取；平台数据集转为只读归档，尚无原生关注或订阅更新读取。' },
  { sourceName: 'Fanbox', flow: 'F6', status: 'browser_capture_design',
    partialReason: '现有读取仅解析历史本地存储；当前网站已无可确认的访问历史入口或记录写入，尚不能持续读取原生历史更新。' },
  { sourceName: 'SSRN', flow: 'F4', status: 'unresolved',
    partialReason: '可读取明确指定期次的官方历史下载榜；当前论文、作者与机构排名已停止提供，历史榜单不代表实时排名。' },
  { sourceName: '机器之心', flow: 'F4', status: 'unresolved',
    partialReason: '可读取明确指定的 2021 年度开源事件榜；尚无当前热门内容榜读取，年度归档不代表实时热门信息流。' },
]
