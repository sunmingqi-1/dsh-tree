import { MATERIAL_RECORD, materialContext } from './material.js'

export const NOTE_RECORD = 'plugin:study-tree/note'
export const VISIBILITY_RECORD = 'plugin:study-tree/visibility'

// Walk by parent ID so collapsed branches and material cards count as well.
export function branchIds(rows, roots) {
  const children = new Map()
  for (const row of rows) {
    if (!children.has(row.parentId)) children.set(row.parentId, [])
    children.get(row.parentId).push(row.id)
  }
  const found = new Set(), pending = [...roots]
  while (pending.length) {
    const id = pending.pop()
    if (found.has(id)) continue
    found.add(id)
    for (const child of children.get(id) || []) pending.push(child)
  }
  return found
}

/** Fold the durable tree log once in global sequence order. */
export class TreeLog {
  nodes = new Map()
  visibility = new Map()
  materials = new Map()
  notes = new Map()
  boundaries = new Map()
  nextSeq = 0
  marked = false
  rootId = null
  rootMessageSeq = null
  firstPromptTitle = undefined
  routesByTurn = new Map()
  opening = null
  current = null
  lastClosed = null
  completedCard = null
  idleCompaction = null
  queued = []

  constructor(sessionId) { this.sessionId = sessionId }

  append(event) {
    const { type, seq, data } = event
    this.nextSeq = seq + 1
    if (type === 'session/tree' || (type === 'plugin:study-tree/tree' && event.ignorable === true)) this.marked = true
    if (!this.marked) return
    if (type === 'session/title') {
      // An all-prompts provider can retitle the native session after a branch.
      // Only a title attributed to the first question names the entire tree.
      if (data.source?.kind === 'user' ||
        (data.source?.kind === 'provider' && this.rootMessageSeq !== null &&
          data.messageSeqs?.length === 1 && data.messageSeqs[0] === this.rootMessageSeq)) {
        this.firstPromptTitle = data.title
      }
      return
    } else if (type === 'request/header' && this.opening) {
      const { provider, model } = data.header.config
      this.routesByTurn.set(this.opening.data.turn, { provider, model })
      return
    } else if (type === NOTE_RECORD && event.ignorable === true) {
      const node = this.nodes.get(data.id)
      if (!node || node.kind) return
      let versions = this.notes.get(data.id)
      if (!versions) this.notes.set(data.id, versions = new Map())
      versions.set(data.revision, data)
      return
    }
    if (type === VISIBILITY_RECORD && event.ignorable === true) {
      if (this.nodes.has(data.id) && typeof data.deleted === 'boolean')
        this.visibility.set(data.id, { deleted: data.deleted, seq })
      return
    }
    if (type === MATERIAL_RECORD && event.ignorable === true) {
      let versions = this.materials.get(data.id)
      if (!versions) this.materials.set(data.id, versions = new Map())
      versions.set(data.revision, data)
      // Early material records labeled all edges as card follow-ups, even
      // when the card carried a selection anchor. Keep historical versions intact.
      const material = data.anchor && data.branchKind !== 'quote' ? { ...data, branchKind: 'quote' } : data
      this.nodes.set(data.id, material)
      return material
    } else if (type === 'agent/inbox/spliced' && data.target === 'next-turn') {
      this.queued.splice(data.start, data.removedCount || 0, ...data.inserted)
    } else if (type === 'turn/start') {
      this.idleCompaction = null
      this.opening = event
      this.current = null
      const parent = data.parentSeq === undefined ? this.lastClosed : this.boundaries.get(data.parentSeq)
      const inheritedRoute = this.routesByTurn.get(parent?.activeTurns?.at(-1) ?? parent?.turn)
      if (inheritedRoute) this.routesByTurn.set(data.turn, inheritedRoute)
      const admitted = this.queued.find(item => data.requestId && item.source?.rpcId === data.requestId)
      if (admitted) return this.addQuestion(admitted)
      if (!data.requestId && parent && typeof data.parentSeq === 'number') {
        const latest = this.nodes.get(parent.id)
        const previousTurn = parent.activeTurns?.at(-1) ?? parent.turn
        const retry = this.queued[0]?.source?.kind === 'retry'
        const next = { turn: data.turn, startSeq: seq, ...(retry && { retryOf: previousTurn }) }
        this.current = { ...latest, status: 'sending', error: null, endSeq: null,
          activeTurns: [...(parent.activeTurns || [parent.turn]), next.turn],
          continuations: [...(latest.continuations || []), next] }
        this.nodes.set(parent.id, this.current)
        return this.current
      }
    } else if (type === 'user/message' && this.opening) {
      const added = this.current ? undefined : this.addQuestion(data)
      if (this.current && data.source?.kind === 'user' && data.source.rpcId === this.current.requestId) {
        if (this.rootMessageSeq === null && this.current.id === this.rootId) this.rootMessageSeq = seq
        this.current = { ...this.current, promptRecorded: true }
        this.nodes.set(this.current.id, this.current)
        return added ? this.current : undefined
      }
      return added
    } else if (type === 'compaction/start' && data.turn === null && !this.opening) {
      this.idleCompaction = data.compactionId
    } else if (type === 'session/end-seed') {
      this.idleCompaction = null
    } else if (type === 'compaction/end' && data.turn === null && data.compactionId && data.compactionId === this.idleCompaction) {
      this.idleCompaction = null
      if (typeof data.error !== 'undefined') return
      if (!this.completedCard) {
        this.boundaries.set(seq, this.lastClosed)
        return
      }
      const node = { ...this.completedCard, boundarySeq: seq }
      this.nodes.set(node.id, node)
      this.boundaries.set(seq, node)
      this.lastClosed = this.completedCard = node
      return node
    } else if (type === 'turn/end' && this.opening?.data.turn === data.turn) {
      const parentSeq = this.opening.data.parentSeq
      this.opening = null
      this.completedCard = null
      if (!this.current) {
        if (parentSeq !== undefined) this.lastClosed = this.boundaries.get(parentSeq) ?? null
        this.boundaries.set(seq, this.lastClosed)
        return
      }
      const { kind } = data.reason
      const status = kind === 'completed' ? 'complete' : kind === 'aborted' ? 'stopped' : 'failed'
      const node = { ...this.current, endSeq: seq, boundarySeq: seq, status,
        error: status === 'failed' ? data.reason.error?.message || data.reason.message || '本轮生成未完成' : null }
      this.nodes.set(node.id, node)
      this.boundaries.set(seq, node)
      this.lastClosed = this.completedCard = node
      this.current = null
      return node
    }
  }

  titleRouteFor(node) { return this.routesByTurn.get(node.turn) }

  hiddenIds() {
    const roots = [...this.visibility].filter(([, state]) => state.deleted).map(([id]) => id)
    return roots.length ? branchIds(this.nodes.values(), roots) : new Set()
  }

  material(ref) { return ref && this.materials.get(ref.id)?.get(ref.revision) }

  nearestTurn(node) {
    while (node?.kind) node = this.nodes.get(node.parentId)
    return node
  }

  addQuestion(data) {
    const start = this.opening.data
    if (start.metadata?.studyTree?.codemapId) return
    const source = data.source
    if (!source?.rpcId || source.kind && source.kind !== 'user' || start.requestId && start.requestId !== source.rpcId) return
    const meta = start.metadata?.studyTree || {}
    const parent = start.parentSeq === undefined ? this.lastClosed : this.boundaries.get(start.parentSeq)
    if (!parent && this.rootId !== null) return
    const id = typeof meta.id === 'string' ? meta.id : this.sessionId + '/' + start.turn
    this.rootId ??= id
    const material = this.material(meta.material)
    const sourceCard = material && this.nearestTurn(material)?.id === parent?.id ? material : null
    let text = data.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
    if (sourceCard) {
      const context = materialContext(sourceCard)
      if (text.startsWith(context)) text = text.slice(context.length)
    }
    const { question, anchor } = nativeQuestion(text, meta.anchor)
    this.current = {
      id, treeId: this.rootId, parentId: sourceCard?.id || parent?.id || null, question, anchor,
      ...(sourceCard && { material: meta.material }),
      ...(parent && (meta.branchKind === 'quote' || meta.branchKind === 'card') && { branchKind: meta.branchKind }),
      created: this.opening.time, sessionId: this.sessionId, requestId: source.rpcId,
      endSeq: null, boundarySeq: null, status: 'sending', error: null, revision: 0,
      ...(parent && { parentTurns: parent.activeTurns || [parent.turn] }),
      turn: start.turn, startSeq: this.opening.seq, logged: true,
      ...(typeof meta.versionOf === 'string' && { versionOf: meta.versionOf }),
    }
    this.nodes.set(id, this.current)
    return this.current

  }
}

export const quoteText = text => text.replace(/\r\n?/g, '\n').split('\n').map(line => '> ' + line).join('\n')

export function nativeQuestion(text, anchor) {
  const quote = typeof anchor?.text === 'string' && quoteText(anchor.text)
  const linked = quote && text.includes(quote) ? anchor : null
  const question = (linked ? text.replace(quote, '') : text).trim()
  return { question: question || (linked ? '解释这段内容' : '阅读附件'), anchor: linked }
}
