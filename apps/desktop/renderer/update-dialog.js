/** Main-owned copy and responses; Escape is cancellation, never acceptance. */
const api = window.orsusUpdateDialog
const element = id => document.getElementById(id)
let view
let responding = false
function respond(index) {
  if (responding || view === undefined) return
  responding = true
  void api.respond(view.revision, index, element('remember').checked).catch(() => { responding = false })
}
element('close').addEventListener('click', () => { if (view !== undefined) respond(view.cancelId) })
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && view !== undefined) { event.preventDefault(); respond(view.cancelId) }
  if (event.key !== 'Tab') return
  const controls = [...document.querySelectorAll('button, #remember-label:not([hidden]) > input, details:not([hidden]) > summary, details[open]:not([hidden]) > pre')]
  if (controls.length === 0) return
  const current = controls.indexOf(document.activeElement)
  const next = current < 0 ? (event.shiftKey ? controls.length - 1 : 0)
    : (current + (event.shiftKey ? -1 : 1) + controls.length) % controls.length
  event.preventDefault()
  controls[next].focus()
})
function renderProgress(progress) {
  element('progress-label').hidden = progress === undefined
  element('progress-label').textContent = progress?.label ?? ''
  element('progress').hidden = progress === undefined
  if (progress?.percent === undefined) element('progress').removeAttribute('value')
  else element('progress').value = progress.percent
}
function render(state) {
  if (state === null) {
    responding = true
    document.body.classList.remove('visible')
    return
  }
  if (view !== undefined && state.revision <= view.revision) {
    if (state.revision === view.revision && !responding) renderProgress(state.progress)
    return
  }
  responding = false
  view = state
  document.documentElement.lang = state.locale
  document.title = state.title
  const dialog = element('dialog')
  dialog.dataset.kind = state.kind
  document.getElementById('title').textContent = state.message
  document.getElementById('detail').textContent = state.detail
  document.getElementById('detail').hidden = state.detail === ''
  document.getElementById('close').setAttribute('aria-label', state.closeLabel)
  element('release-label').textContent = state.notesLabel
  element('release-label').hidden = state.notes.length === 0
  const notes = element('release-notes')
  notes.replaceChildren(...state.notes.map(note => {
    const item = document.createElement('li')
    item.textContent = note
    return item
  }))
  notes.hidden = state.notes.length === 0
  renderProgress(state.progress)
  element('notice').hidden = state.notice === ''
  element('notice-text').textContent = state.notice
  element('remember-label').hidden = state.checkboxLabel === ''
  element('remember-label').lastElementChild.textContent = state.checkboxLabel
  element('remember').checked = false
  document.getElementById('technical-details').hidden = state.technicalDetails === ''
  document.getElementById('technical-details-label').textContent = state.technicalDetailsLabel
  document.getElementById('technical-details-content').textContent = state.technicalDetails
  document.getElementById('technical-details').open = false
  document.getElementById('actions').replaceChildren()
  // Decisions read left to right with the affirmative action at the end.
  for (const [index, label] of [...state.buttons.entries()].reverse()) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.className = index === 0 ? (state.kind === 'quit' ? 'destructive' : 'primary') : 'secondary'
    button.addEventListener('click', () => { respond(index) })
    document.getElementById('actions').append(button)
  }
  dialog.hidden = false
  dialog.scrollTop = 0
  document.body.classList.add('visible')
  element('close').focus()
}
let received = false
const unsubscribe = api.subscribe(state => { received = true; render(state) })
window.addEventListener('pagehide', unsubscribe, { once: true })
void api.status().then(state => { if (!received) render(state) })
