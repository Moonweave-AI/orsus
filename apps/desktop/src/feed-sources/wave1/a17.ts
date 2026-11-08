/** Desktop session feeds for wave 1 group a17. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

/** Ranked job recommendations read through the retained 51job window. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('招聘职位变动', 'https://we.51job.com', {
    F4: { site: '51job', name: 'hot', args: { sort: '综合' }, fields: { id: 'jobId', title: 'title', url: 'url', publishedAt: 'issueDate' } },
  }),
]
