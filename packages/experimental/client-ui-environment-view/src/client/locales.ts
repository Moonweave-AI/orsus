/** Locale-owned copy of the Environment tab. @module */

/** Dictionary namespace for this plugin. */
export const NS = 'environmentView' as const

/** English copy and key source. */
export const en = {
  title: 'Environment',
  'guide.description': 'Watch the agent’s browser or desktop, and take over to sign in or correct a step',
  'surface.label': 'View',
  'surface.browser': 'Browser',
  'surface.desktop': 'Desktop',
  'control.agent': 'Agent in control',
  'control.human': 'You are in control',
  'control.paused': 'Agent paused for takeover',
  'action.takeover': 'Take over',
  'action.return': 'Return control',
  'action.reconnect': 'Reconnect',
  'action.retry': 'Retry',
  'notice.paused': 'The agent waits before its next action until you return control.',
  'notice.refused': 'Take over to type or click in this view.',
  'connection.connecting': 'Connecting…',
  'connection.waiting': 'Waiting for the browser to open a page.',
  'connection.ended': 'The view ended.',
  'connection.failed': 'The view could not connect.',
  'connection.unavailable': 'This environment does not offer this view.',
  loading: 'Loading the environment…',
  'empty.title': 'No environment to show',
  'empty.body': 'This session runs on the Host, so there is no separate screen to watch. Bind an environment with /environment to watch and take over its browser and desktop.',
  'noDisplay.title': 'This environment has no display',
  'noDisplay.body': 'Its image has no virtual display. Use an image that includes one to watch and take over the browser or desktop.',
  'error.status': 'The environment could not be read.',
  'error.takeover': 'Control could not change. Try again.',
  'error.returnLog': 'The session could not save the return. The agent is still paused. Try Return control again.',
  'error.inputRelease': 'The desktop could not receive the mouse button release. The agent is still paused. Try Return control again. If the view disconnected, end the session.',
  'error.takeoverActive': 'Another window already has control.',
  'screen.browser': 'Live browser of the environment',
  'screen.desktop': 'Live desktop of the environment',
}

/** Locale dictionary key union. */
export type EnvironmentViewKey = keyof typeof en

/** Chinese copy. */
export const zh: Record<EnvironmentViewKey, string> = {
  title: '环境',
  'guide.description': '观看智能体的浏览器或桌面，接管以登录或纠正某一步',
  'surface.label': '视图',
  'surface.browser': '浏览器',
  'surface.desktop': '桌面',
  'control.agent': '智能体控制中',
  'control.human': '由你控制',
  'control.paused': '智能体已暂停，等待交还控制权',
  'action.takeover': '接管',
  'action.return': '交还控制权',
  'action.reconnect': '重新连接',
  'action.retry': '重试',
  'notice.paused': '在你交还控制权之前，智能体会等待，不会执行下一步操作。',
  'notice.refused': '请先接管，再在此视图中输入或点击。',
  'connection.connecting': '正在连接…',
  'connection.waiting': '等待浏览器打开页面。',
  'connection.ended': '视图已结束。',
  'connection.failed': '无法连接到视图。',
  'connection.unavailable': '此环境不提供该视图。',
  loading: '正在载入环境…',
  'empty.title': '没有可显示的环境',
  'empty.body': '此会话运行在主机上，没有可单独观看的画面。使用 /environment 绑定环境后，即可观看并接管其浏览器和桌面。',
  'noDisplay.title': '此环境没有显示器',
  'noDisplay.body': '其镜像没有虚拟显示器。请使用包含虚拟显示器的镜像，才能观看并接管浏览器或桌面。',
  'error.status': '无法读取环境。',
  'error.takeover': '无法切换控制权，请重试。',
  'error.returnLog': '会话无法保存交还记录，智能体仍处于暂停状态，请重试交还控制权',
  'error.inputRelease': '桌面未能收到鼠标按钮释放操作，智能体仍处于暂停状态。请重试交还控制权。如果视图已断开，请结束会话。',
  'error.takeoverActive': '另一个窗口已持有控制权。',
  'screen.browser': '环境的实时浏览器',
  'screen.desktop': '环境的实时桌面',
}
