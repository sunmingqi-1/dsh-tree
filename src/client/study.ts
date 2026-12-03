import { TreeLog, quoteText, VISIBILITY_RECORD, NOTE_RECORD, branchIds } from '../treeLog.js'
import { isQuoteBranch, nearestTurn, readTurn, type CanvasNode, type Material, type MaterialRef, type Turn, type Anchor } from './tree'
import { NativeDrafts } from './nativeDrafts'
import { MaterialDrafts } from './materialDrafts'
import { markdownCardTitle } from '../material.js'
import { applyCodemapReply, extractCodemapFromMarkdown, parseCodemap, serializeCodemap } from '../codemap.js'
import { NativeTurns, NativeInteractions } from './nativeState'
import { bindBranchInput, sendBranchPrompt } from './branchPrompt'
import { exportNodes, loadExportAnswers, type ExportCard } from './exportContent'
import type { ExportMode, ExportScope } from './exportMarkdown'
export interface CardNote { id: string; sessionId: string; revision: number; content: string }
export type CodemapRequestKind = 'generate' | 'patch' | 'drilldown' | 'examples'
type CodemapRequest = {
  kind: CodemapRequestKind
  label: string
  status: 'pending' | 'done' | 'error'
}

// A generation owns its session subscription even when the user leaves the canvas.
function waitForCodemapAnswer(source, receipt: { requestId: string; fromSeq: number }, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    let nextSeq = receipt.fromSeq
    let startSeq: number | undefined
    let turn: number | undefined
    let unsubscribe = () => {}
    const cleanup = () => { unsubscribe(); signal.removeEventListener('abort', abort) }
    const abort = () => { cleanup(); reject(new Error('调用图任务已关闭')) }
    const read = () => {
      const entries = source.getSnapshot().entries
      let first = entries.length
      while (first && entries[first - 1].event.seq >= nextSeq) first--
      for (let i = first; i < entries.length; i++) {
        const { type, event } = entries[i]
        if (type === 'transient') continue
        nextSeq = event.seq + 1
        if (event.type === 'turn/start' && event.data.requestId === receipt.requestId) {
          startSeq = event.seq
          turn = event.data.turn
        }
        if (startSeq === undefined || event.type !== 'turn/end' || event.data.turn !== turn) continue
        cleanup()
        if (event.data.reason.kind === 'completed') resolve(readTurn(entries, receipt.requestId, startSeq).answer)
        else reject(new Error(event.data.reason.error?.message || '调用图生成已中止或失败'))
        return
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    unsubscribe = source.subscribe(read)
    read()
  })
}

export class Study {
  codemapJobs = new Map<string, CodemapRequest>()
  private codemapLifetime = new AbortController()

  // Older clients submitted generation as a follow-up. Reuse an unambiguous completed
  // reply on retry so the user can recover the empty map without another model call.
  private async previousCodemapAnswer(material: Material, parent: Turn, prompt: string) {
    const matches = this.nodes.filter((n): n is Turn => !n.kind && n.status === 'complete' &&
      n.parentId === parent.id && n.question === prompt && n.created >= material.created)
    if (matches.length !== 1) return
    const turn = matches[0]
    const card = { node: turn, original: this.answers.get(turn.id) ?? '' }
    if (!card.original) {
      try { await loadExportAnswers(this.ctx.sessions, [card], false) } catch { return }
    }
    const reply = extractCodemapFromMarkdown(card.original)
    if (reply?.kind === 'full' && Array.isArray(reply.data.nodes) && reply.data.nodes.some(n => typeof n?.id === 'string' && n.id.trim())) return card.original
  }

  async requestCodemap(material: Material, parent: Turn, prompt: string, kind: CodemapRequestKind, label: string, targetId?: string) {
    if (this.codemapJobs.get(material.id)?.status === 'pending') return
    const job: CodemapRequest = { kind, label, status: 'pending' }
    this.codemapJobs.set(material.id, job)
    this.emit()
    try {
      if (parent.sessionId !== material.sessionId || parent.endSeq == null) throw new Error('调用图的来源问答不可用')
      const previous = kind === 'generate' ? await this.previousCodemapAnswer(material, parent, prompt) : undefined
      const answer = previous ?? await this.ctx.sessions.using(material.sessionId, { source: 'studyTree.codemap' }, async ref => {
        const binding = await ref.ready
        const receipt = await this.call('startCodemap', { request: { sessionId: material.sessionId, materialId: material.id, prompt } })
        await binding.session.loadThrough(receipt.fromSeq)
        return waitForCodemapAnswer(binding.eventSource, receipt, this.codemapLifetime.signal)
      })
      const current = this.nodes.find(n => n.id === material.id && n.kind === 'codemap') as Material | undefined
      if (!current) throw new Error('调用图已移除')
      const draft = this.materialDrafts.read(current)
      const next = applyCodemapReply(parseCodemap(draft.content, draft.question), answer, job.kind, targetId)
      this.materialDrafts.edit(current, { content: serializeCodemap(next) })
      await this.materialDrafts.flush(current)
      job.status = 'done'
      job.label = job.kind === 'generate' ? `已生成 ${next.nodes.length} 个函数节点` : '已定点更新调用图'
    } catch (err) {
      job.status = 'error'
      job.label = err instanceof Error ? err.message : '调用图更新失败'
    }
    this.emit()
  }

  notes = new Map<string, CardNote>()
  finalAnswers = new Map<string, string>()
  noteDrafts = new MaterialDrafts<CardNote>(async note => {
    const saved = await this.call('saveNote', { request: note })
    this.acceptNote(saved)
    this.emit()
    return saved
  }, error => { this.error = error.message; this.emit() })
  noteFor(node): CardNote {
    return this.notes.get(node.id) ?? { id: node.id, sessionId: node.sessionId, revision: 0, content: this.finalAnswers.get(node.id) ?? '' }
  }
  snapshotNote(node) {
    const note = this.noteDrafts.read(this.noteFor(node))
    // An untouched note shares the final answer until a quote needs a stable revision.
    if (!note.revision) this.noteDrafts.edit(note, { content: note.content })
    return this.noteDrafts.flush(note)
  }
  private acceptNote(note: CardNote) {
    if (note && note.revision > (this.notes.get(note.id)?.revision ?? 0)) {
      this.notes.set(note.id, note)
      return true
    }
    return false
  }
  materialDrafts = new MaterialDrafts(node => this.saveMaterial(
    node.kind === 'markdown' ? { ...node, question: markdownCardTitle(node.content) }
      : node.kind === 'codemap' ? { ...node, question: parseCodemap(node.content, node.question).title }
        : node), error => {
    this.error = error.message
    this.emit()
  })
  composers = new NativeDrafts(this)
  turns = new NativeTurns()
  interactions = new NativeInteractions(this)
  private answerSources = new Map<string, any>()
  answerSource(id: string) {
    if (!this.answerSources.has(id)) {
      const listeners = new Set<() => void>()
      this.answerSources.set(id, {
        subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
        getSnapshot: () => this.answers.get(id) || '',
        emit: () => { for (const listener of listeners) listener() },
      })
    }
    return this.answerSources.get(id)
  }
  version = 0
  enabled = false
  creating = false
  pendingSession: string | null = null
  pendingStop = () => {}
  nativeTarget: string | null = null
  // Keep existing temporary IDs out of the workspace list after upgrading.
  readerDrafts = (() => {
    try {
      return JSON.parse(localStorage.getItem('dsh-study-tree:reader-drafts') || '{}')
    } catch {
      return {}
    }
  })()
  active: string | null = null
  navigation: { id: string | null; revision: number } | null = null
  workspaceId: string | undefined
  turnNumbers = new Map<string, number>()
  private allNodes: CanvasNode[] = []
  private visibility = new Map<string, { deleted: boolean; seq: number }>()
  nodes: CanvasNode[] = []
  deletedSessions: string[] = []
  private generatedTitles = new Map<string, string>()
  private titleCandidates = new Map<'canvas' | Element, CanvasNode[]>()
  private titleAttempts = new Set<string>()
  private naming = false

  titleFor(node?: CanvasNode) {
    return node ? node.title || this.generatedTitles.get(node.id) || node.question : ''
  }

  needsTitle(node: CanvasNode) {
    return !node.kind && node.status !== 'preparing' && node.status !== 'sending'
      && !!node.sessionId && !node.title && !this.generatedTitles.has(node.id)
  }

  scheduleTitles(candidates: CanvasNode[], source: 'canvas' | Element = 'canvas') {
    this.titleCandidates.set(source, candidates.slice().reverse())
    if (!this.naming) void this.generateTitles()
  }

  stopTitles(source: 'canvas' | Element = 'canvas') {
    this.titleCandidates.delete(source)
    if (source === 'canvas') this.titleAttempts.clear()
  }

  private async generateTitles() {
    this.naming = true
    try {
      while (!this.closing && this.titleCandidates.size) {
        const source = this.titleCandidates.has('canvas') ? 'canvas' : this.titleCandidates.keys().next().value!
        const group = this.titleCandidates.get(source)!
        const node = group.pop()
        if (!group.length) this.titleCandidates.delete(source)
        if (!node || !this.needsTitle(node) || this.titleAttempts.has(node.id)) continue
        this.titleAttempts.add(node.id)
        try {
          const { generatedTitle } = await this.call('generateTitle', { request: { sessionId: node.sessionId, id: node.id } })
          if (generatedTitle && !this.closing && !this.generatedTitles.has(node.id)) {
            this.generatedTitles.set(node.id, generatedTitle)
            this.emit()
          }
        } catch {
          // Keep the question readable offline. Reopening the tree can retry.
        }
      }
    } finally { this.naming = false }
  }

  private updateNodes(rows: CanvasNode[]) {
    this.allNodes = rows
    const roots = [...this.visibility].filter(([, mark]) => mark.deleted).map(([id]) => id)
    const hidden = roots.length && branchIds(rows, roots)
    this.nodes = hidden ? rows.filter(row => !hidden.has(row.id)) : rows
    this.deletedSessions = rows.filter(row => !row.parentId && hidden && hidden.has(row.id)).map(row => row.sessionId!)
  }

  private applyVisibility(id, state) {
    if (!state || (this.visibility.get(id)?.seq ?? -1) >= state.seq) return false
    this.visibility.set(id, state)
    return true
  }

  async setBranchDeleted(node, deleted: boolean, count: number, expectedSeq = this.visibility.get(node.id)?.seq ?? null) {
    if (deleted) {
      const affected = branchIds(this.nodes, [node.id])
      for (const row of this.nodes) {
        if (!affected.has(row.id)) continue
        if (row.kind) await this.materialDrafts.flush(row)
        else await this.noteDrafts.flush(this.noteFor(row))
      }
    }
    const state = await this.call('setBranchDeleted', { request: { sessionId: node.sessionId, id: node.id, deleted, count, expectedSeq } })
    this.applyVisibility(node.id, state)
    this.updateNodes(this.allNodes)
    this.emit()
    return state.seq
  }
  answers = new Map<string, string>()
  private turnAnswers = new Map<string, Map<number, string>>()
  answerFor(node: Turn) {
    const parts = this.turnAnswers.get(node.id)
    return parts && node.activeTurns
      ? node.activeTurns.map(turn => parts.get(turn)).filter(Boolean).join('\n\n')
      : this.answers.get(node.id)
  }
  issues = new Map<string, string>()
  listeners = new Set<() => void>()
  watches = new Map<string, () => void>()
  private historyQueue: Turn[] = []
  private reading = new Set<string>()
  closing = false
  loaded = false
  error = ''
  constructor(readonly ctx) {}
  workspaceFor(sessionId) {
    return this.ctx.workspaces.list
      .getSnapshot()
      .items.find((workspace) => workspace.sessionIds.includes(sessionId))?.workspaceId
  }
  startNew(workspaceId = this.workspaceId) {
    this.enabled = false
    this.stopFollowing()
    this.creating = true
    this.pendingStop()
    this.pendingSession = null
    this.workspaceId = workspaceId
    this.ctx.uiWorkspace.startSession(workspaceId)
    this.emit()
  }
  rootReady = false
  private followed: string | null = null
  private stopFollowing = () => {}
  private sent = new Map<string, { active: string | null; revision: number; root: boolean; requestId: string }>()
  private selectionRevision = 0
  setActive(id: string | null) {
    if (this.active !== id) this.selectionRevision++
    this.active = id
  }
  onSubmission(id: string, root = false) {
    const active = this.active, revision = this.selectionRevision
    return (requestId: string) => { this.sent.set(id, { active, revision, root, requestId }) }
  }
  forgetSubmission(id: string) { this.sent.delete(id) }
  armRoot(sessionId) {
    if (this.pendingSession === sessionId) return
    this.pendingStop()
    this.rootReady = false
    this.creating = true
    this.pendingSession = sessionId
    this.follow(sessionId)
    const ref = this.ctx.sessions.retain(sessionId, { source: 'studyTree.root' })
    let alive = true, unbind = () => {}
    this.pendingStop = () => {
      if (!alive) return
      alive = false
      this.rootReady = false
      this.pendingSession = null
      unbind()
      ref.release()
    }
    void ref.ready.then(binding => {
      if (!alive) return
      unbind = bindBranchInput(this, binding, sessionId, () => {
        const id = crypto.randomUUID()
        return { parentSeq: null, metadata: { studyTree: { id } }, onRequest: this.onSubmission(id, true) }
      })
      this.rootReady = true
      this.emit()
    }).catch(error => { if (alive) { this.error = error.message; this.emit() } })
    this.emit()
  }
  cancelRoot() {
    this.pendingStop()
    this.stopFollowing()
    this.creating = false
    this.error = ''
    this.emit()
  }
  /** A single resident subscription learns about submissions from every window. */
  follow(sessionId) {
    if (this.followed === sessionId) return
    this.stopFollowing()
    this.followed = sessionId
    const ref = this.ctx.sessions.retain(sessionId, { source: 'studyTree.log' })
    let alive = true, off = () => {}
    this.stopFollowing = () => {
      if (!alive) return
      alive = false
      off()
      ref.release()
      this.followed = null
    }
    void ref.ready.then(async binding => {
      await binding.session.loadThrough(0)
      if (!alive) return
      const log = new TreeLog(sessionId)
      let revision = -1
      const read = () => {
        const window = binding.eventSource.getSnapshot()
        const delta = revision >= 0 && revision + 1 === window.revision ? window.change : null
        revision = window.revision
        const entries = delta?.kind === 'append' ? delta.entries : delta?.kind === 'settle-assistant'
          ? (delta.entry ? [delta.entry] : []) : window.entries
        let first = entries.length
        while (first && entries[first - 1].event.seq >= log.nextSeq) first--
        const changes = new Map()
        const previousTitle = log.firstPromptTitle
        let visibilityChanged = false, notesChanged = false
        for (let i = first; i < entries.length; i++) {
          if (entries[i].type === 'transient') continue
          const row = log.append(entries[i].event)
          if (row) changes.set(row.id, row)
          if (entries[i].event.type === NOTE_RECORD) {
            const { id, revision } = entries[i].event.data
            if (this.acceptNote(log.notes.get(id)?.get(revision))) notesChanged = true
          }
          if (entries[i].event.type === VISIBILITY_RECORD) {
            const id = entries[i].event.data.id
            if (this.applyVisibility(id, log.visibility.get(id))) visibilityChanged = true
          }
        }
        const titleChanged = log.rootId && log.firstPromptTitle && log.firstPromptTitle !== previousTitle
        if (titleChanged) this.generatedTitles.set(log.rootId, log.firstPromptTitle)
        if (!changes.size && !visibilityChanged) { if (notesChanged || titleChanged) this.emit(); return }
        const merged = new Map(this.allNodes.map(row => [row.id, row]))
        for (const row of changes.values()) {
          const old = merged.get(row.id)
          if (row.kind) {
            if (!old || old.revision < row.revision) merged.set(row.id, row)
            continue
          }
          if (row.continuations?.length && (old?.endSeq !== row.endSeq || old?.activeTurns?.at(-1) !== row.activeTurns?.at(-1)))
            this.answers.delete(row.id)
          merged.set(row.id, { ...old, ...row, revision: old?.revision || 0 })
          this.turnNumbers.set(row.id, row.turn)
        }
        this.updateNodes([...merged.values()])
        for (const row of changes.values()) {
          const intent = this.sent.get(row.id)
          if (!intent || row.requestId !== intent.requestId) continue
          this.sent.delete(row.id)
          if (intent.root && this.creating && this.pendingSession === sessionId) {
            this.creating = false
            this.pendingStop()
            this.open(row.id)
          } else if (!intent.root && this.enabled && intent.active === this.active && intent.revision === this.selectionRevision) this.open(row.id)
        }
        this.emit()
      }
      off = binding.eventSource.subscribe(read)
      read()
    }).catch(error => { if (alive) { this.error = error.message; this.emit() } })
  }
  showSession(sessionId) {
    if (this.ctx.uiSession.adapter.current.getSnapshot().key === sessionId) {
      this.nativeTarget = null
      return
    }
    if (this.nativeTarget === sessionId) return
    this.nativeTarget = sessionId
    this.ctx.uiWorkspace.openSession(sessionId)
  }
  open(id: string | null) {
    if (!id) {
      this.startNew()
      return
    }
    const node = this.nodes.find((item) => item.id === id)
    if (!node) return
    const root = this.nodes.find((item) => item.id === node.treeId)
    this.workspaceId = this.workspaceFor(root?.sessionId)
    this.navigation = { id, revision: (this.navigation?.revision || 0) + 1 }
    this.setActive(id)
    if ((node.kind || node.logged) && node.sessionId) this.follow(node.sessionId)
    this.enabled = true
    if (node.sessionId) this.showSession(node.sessionId)
    this.emit()
  }
  emit() {
    this.version++
    for (const f of this.listeners) f()
  }
  async call(method, args = {}) {
    const r = await this.ctx.connection.rpc.call('/api', 'studyTree/' + method, { args })
    if (!r.ok) throw new Error(r.error.message)
    return r.value
  }
  refreshing: Promise<void> | null = null
  refresh() {
    if (!this.refreshing)
      this.refreshing = this.load().finally(() => {
        this.refreshing = null
      })
    return this.refreshing
  }
  private async load() {
    const [rows] = await Promise.all([this.call('list'), this.ctx.sessions.refresh()])
    const revisions = new Map(this.allNodes.map((n) => [n.id, n]))
    for (const row of rows) {
      if (row.generatedTitle) this.generatedTitles.set(row.id, row.generatedTitle)
      this.applyVisibility(row.id, row.visibility)
      this.acceptNote(row.note)
      const previous = revisions.get(row.id)
      if (row.logged) {
        this.turnNumbers.set(row.id, row.turn)
        const priorTurn = previous && !previous.kind && previous.logged ? previous : undefined
        const turn = priorTurn && (priorTurn.boundarySeq ?? -1) > (row.boundarySeq ?? -1) ? priorTurn : row
        const annotation = priorTurn && priorTurn.revision > row.revision ? priorTurn : row
        revisions.set(row.id, { ...turn, revision: annotation.revision, title: annotation.title, mark: annotation.mark })
      } else if ((previous?.revision ?? -1) < row.revision) revisions.set(row.id, row)
    }
    this.updateNodes(Array.from(revisions.values()))
    this.issues.clear()
    this.loaded = true
    this.error = ''
    this.emit()
  }
  merge(node: CanvasNode) {
    const prev = this.allNodes.find((n) => n.id === node.id)
    if (!prev) this.updateNodes([...this.allNodes, node])
    else if (prev.revision < node.revision)
      this.updateNodes(this.allNodes.map((n) => (n.id === node.id ? node : n)))
  }
  async save(n: CanvasNode) {
    if (n.kind) return this.saveMaterial(n)
    const saved = await this.call('save', { request: n })
    const old = this.nodes.find(n => n.id === saved.id)
    this.merge(old && !old.kind && old.logged ? { ...old, title: saved.title, mark: saved.mark, revision: saved.revision } : saved)
    this.emit()
    return saved as Turn
  }
  async saveMaterial(n: Material) {
    const saved = await this.call('saveMaterial', { request: n }).catch(error => {
      if (n.kind === 'codemap' && error instanceof Error) {
        let issues
        try { issues = JSON.parse(error.message) } catch { throw error }
        if (Array.isArray(issues) && issues.some(issue =>
          issue?.code === 'invalid_value' && issue.path?.length === 1 && issue.path[0] === 'kind'
          && Array.isArray(issue.values) && issue.values.includes('markdown') && issue.values.includes('code')
          && !issue.values.includes('codemap'))) {
          throw new Error('当前运行的学习树插件后端尚不支持调用图。请在 DSH 插件管理器中应用新版插件后重试。', { cause: error })
        }
      }
      throw error
    })
    this.merge(saved)
    this.emit()
    return saved as Material
  }
  readMaterial(sessionId: string, ref: MaterialRef): Promise<Material> {
    return this.call('readMaterial', { request: { sessionId, ...ref } })
  }
  async readExport(scope: ExportScope, activeId: string, mode: ExportMode): Promise<ExportCard[]> {
    await this.refresh()
    const cards: ExportCard[] = exportNodes(this.nodes, activeId, scope).map(node => {
      if (node.kind) {
        const draft = this.materialDrafts.read(node)
        return { node: draft.kind === 'markdown' && draft.content !== node.content
          ? { ...draft, question: markdownCardTitle(draft.content) } : draft, original: '' }
      }
      // noteFor seeds the editor with the original answer. Only an actual
      // saved note or an unsaved edit belongs in the export as a note.
      const base = this.notes.get(node.id) ?? { id: node.id, sessionId: node.sessionId ?? '', revision: 0, content: '' }
      const note = mode === 'original' ? '' : this.noteDrafts.read(base).content
      return { node, original: '', note: note.trim() ? note : undefined }
    })
    await loadExportAnswers(this.ctx.sessions, cards, mode === 'notes')
    return cards
  }
  async submit(
    source: CanvasNode | null,
    question: string,
    anchor: Anchor | null,
    versionOf?: string,
  ) {
    const original = this.nodes.find(n => n.id === versionOf && !n.kind) as Turn | undefined
    if (!source && versionOf && !original?.logged) throw new Error('旧版学习树仅支持阅读。请新建学习主题继续。')
    const current = this.nodes.find(n => n.id === source?.id) ?? source
    const parent = current && nearestTurn(this.nodes, current)
    if (current && !parent) throw new Error('资料的来源问答不可用')
    if (parent && (parent.endSeq == null || !parent.sessionId))
      throw new Error('请等待来源回答结束')
    if (parent && !parent.logged) throw new Error('旧版学习树仅支持阅读。请新建学习主题继续。')
    const material = current?.kind ? current : undefined
    const reference = material && { id: material.id, revision: original?.material?.revision ?? anchor?.revision ?? material.revision }
    // Rewriting the root starts another independent tree with empty history.
    const sessionId = parent?.sessionId || await this.ctx.sessions.create({ workspaceId: this.workspaceId })
    this.follow(sessionId)
    let submitted: { id: string; requestId: string } | undefined
    await this.ctx.sessions.using(sessionId, { source: 'studyTree' }, async ref => {
      const binding = await ref.ready
      const id = crypto.randomUUID()
      const text = anchor ? quoteText(anchor.text) + '\n\n' + question : question
      const handle = binding.session.beginSubmission({ text, mode: 'queue', attachments: [] })
      const branchKind = (original ? isQuoteBranch(original) : !!anchor) ? 'quote' : 'card'
      const meta = { studyTree: { id, ...(parent && { branchKind }), ...(versionOf && { versionOf }), ...(anchor && { anchor }),
        ...(reference && { material: reference }) } }
      await sendBranchPrompt(this, sessionId, binding.session, handle, {
        parentSeq: parent?.boundarySeq ?? parent?.endSeq ?? null, metadata: meta, material, onRequest: this.onSubmission(id),
      }, [{ type: 'text', text }])
      submitted = { id, requestId: handle.requestId }
    })
    return submitted
  }
  observe(turns: Turn[], path: Turn[]) {
    const wanted = new Set(turns.map((n) => n.id))
    this.historyQueue = []
    for (const id of this.reading) if (!wanted.has(id)) this.watches.get(id)?.()
    const ordered = new Map(
      [...path]
        .reverse()
        .concat(turns)
        .map((n) => [n.id, n]),
    )
    for (const n of ordered.values()) {
      if (!n.sessionId || !n.requestId || this.issues.has(n.id) || this.watches.has(n.id)) continue
      if (n.endSeq === null) this.watch(n)
      else if (!this.answers.has(n.id)) this.historyQueue.push(n)
    }
    this.drain()
  }
  private drain() {
    while (!this.closing && this.reading.size < 3 && this.historyQueue.length) {
      this.watch(this.historyQueue.shift()!)
    }
  }
  watch(n: Turn) {
    if (n.status === 'failed' && n.endSeq === null) {
      return
    }
    if (
      this.closing ||
      !n.sessionId ||
      !n.requestId ||
      this.watches.has(n.id) ||
      (this.answers.has(n.id) && n.endSeq !== null)
    )
      return
    let ref
    try {
      ref = this.ctx.sessions.retain(n.sessionId, { source: 'studyTree' })
    } catch (e) {
      this.issues.set(n.id, '无法打开来源会话：' + e.message)
      this.emit()
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    if (n.endSeq !== null) this.reading.add(n.id)
    let off = () => {},
      stopped = false
    const stop = () => {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      off()
      ref.release()
      this.watches.delete(n.id)
      if (this.reading.delete(n.id)) queueMicrotask(() => this.drain())
    }
    this.watches.set(n.id, stop)
    const fail = (e) => {
      stop()
      this.issues.set(n.id, String(e.message || e))
      this.emit()
    }
    void ref.ready
      .then(async (binding) => {
        if (stopped) return
        const parent = this.nodes.find((row) => row.id === n.parentId)
        await binding.session.loadThrough(parent?.endSeq ?? 0)
        if (stopped) return
        let finishing = false
        const read = () => {
          if (stopped || finishing) return
          const entries = binding.eventSource.getSnapshot().entries
          let turnNumber: number | undefined
          if (!n.logged) for (const { event } of entries) {
            if (event.type === 'turn/start') turnNumber = event.data.turn
            if (event.type === 'user/message' && event.data.source?.rpcId === n.requestId) {
              if (turnNumber !== undefined && this.turnNumbers.get(n.id) !== turnNumber) {
                this.turnNumbers.set(n.id, turnNumber)
                this.emit()
              }
              break
            }
          }
          const current = this.nodes.find(node => node.id === n.id) || n
          const primary = readTurn(entries, n.requestId, n.startSeq)
          let finalAnswer = primary.finalAnswer
          let result = primary
          if (current.continuations?.length) {
            const parts = new Map([[current.turn, primary.answer]])
            for (const part of current.continuations) {
              const tail = readTurn(entries, undefined, part.startSeq)
              parts.set(part.turn, tail.answer)
              if (part.turn === current.activeTurns?.at(-1)) { result = tail; finalAnswer = tail.finalAnswer || finalAnswer }
            }
            this.turnAnswers.set(n.id, parts)
            result = { ...result, answer: this.answerFor(current) || '' }
          }
          if (current.endSeq !== null && result.endSeq === null) {
            fail(new Error('未能读取此节点的完整问答，请刷新后重试'))
            return
          }
          if (this.answers.get(n.id) === result.answer && result.endSeq === null) return
          this.answers.set(n.id, result.answer)
          this.finalAnswers.set(n.id, finalAnswer)
          this.issues.delete(n.id)
          if (result.endSeq !== null) {
            finishing = true
            const status =
              result.reason.kind === 'completed'
                ? 'complete'
                : result.reason.kind === 'aborted'
                  ? 'stopped'
                  : 'failed'
            if (n.logged || n.endSeq === result.endSeq) stop()
            else
              void this.save({
                ...n,
                endSeq: result.endSeq,
                status,
                error:
                  status === 'failed'
                    ? result.reason.error?.message ||
                      result.reason.message ||
                      '本轮生成未完成（' + result.reason.kind + '）'
                    : null,
              }).then(stop, async (e) => {
                stop()
                try {
                  await this.refresh()
                } catch {
                  fail(e)
                }
              })
          }
          this.answerSource(n.id).emit()
        }
        // Coalesce stream tokens before folding history and parsing Markdown.
        off = binding.eventSource.subscribe(() => {
          if (timer !== undefined || stopped || finishing) return
          timer = setTimeout(() => {
            timer = undefined
            read()
          }, 100)
        })
        read()
      })
      .catch(fail)
  }
  dispose() {
    this.closing = true
    this.codemapLifetime.abort()
    this.titleCandidates.clear()
    this.stopFollowing()
    this.composers.dispose()
    this.pendingStop()
    for (const stop of [...this.watches.values()]) stop()
    this.listeners.clear()
  }
}
