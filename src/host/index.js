import { z } from 'zod'
import Schema from '@deepseek-ai/schemastery'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { principalOf, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { TreeLog, VISIBILITY_RECORD, NOTE_RECORD, branchIds } from '../treeLog.js'
import { MATERIAL_RECORD } from '../material.js'
import { nodeMarks } from '../nodeMarks.js'
import { prepareTreePrompt } from './routing.js'
import { generateNodeTitle, legacyTitleSource } from './nodeTitles.js'

// Native continuation outside the canvas has a canonical session/turn key.
const id = z.union([z.string().uuid(), z.string().regex(/^.+\/\d+$/)])
const anchor = z.object({
  text: z.string().min(1),
  start: z.number().int().nonnegative(),
  prefix: z.string(),
  suffix: z.string(),
  revision: z.number().int().positive().optional(),
  noteRevision: z.number().int().positive().optional(),
})
const node = z.object({
  id,
  treeId: id,
  parentId: id.nullable(),
  question: z.string().min(1),
  logged: z.literal(true).optional(),
  title: z.string().trim().min(1).max(120).optional(),
  generatedTitle: z.string().trim().min(1).max(120).optional(),
  mark: z.enum(Object.keys(nodeMarks)).nullable().optional(),
  branchKind: z.enum(['card', 'quote']).optional(),
  versionOf: id.optional(),
  anchor: anchor.nullable(),
  created: z.number(),
  sessionId: z.string().nullable(),
  requestId: z.string().nullable(),
  endSeq: z.number().int().nonnegative().nullable(),
  status: z.enum(['preparing', 'sending', 'complete', 'failed', 'stopped']),
  error: z.string().nullable(),
  revision: z.number().int().nonnegative(),
})
const serviceKey = 'studyTree'
const json = { mode: 'src-json' }
const materialRef = z.object({ id, revision: z.number().int().positive() })
const materialRequest = z.object({
  id: z.string().uuid(),
  sessionId: z.string().min(1),
  parentId: id,
  kind: z.enum(['markdown', 'code', 'codemap']),
  question: z.string().trim().min(1).max(120),
  content: z.string().max(128_000),
  language: z.string().max(32).regex(/^[\w+#.\-]*$/).optional(),
  revision: z.number().int().nonnegative(),
  mark: z.enum(Object.keys(nodeMarks)).nullable().optional(),
  anchor: anchor.nullable(),
})
const prompt = z.object({
  sessionId: z.string().min(1),
  requestId: z.string().min(1),
  parentSeq: z.number().int().nonnegative().nullable(),
  metadata: z.object({ studyTree: z.object({ id, anchor: anchor.nullable().optional(), versionOf: id.optional(),
    material: materialRef.optional(), branchKind: z.enum(['card', 'quote']).optional() }) }),
})
export const Config = Schema.object({
  learningGuidePath: Schema.string().description('学习画布的 Markdown 回复指南（绝对路径），留空关闭。'),
})
export const inject = ['storageDomain', 'typert', 'sessionPersistence', 'sessions', 'sessionController', 'remoteAccess', 'systemPrompt']

const liveLogs = new WeakMap()
function liveLog(session) {
  let log = liveLogs.get(session)
  if (!log) liveLogs.set(session, log = new TreeLog(session.id))
  for (const event of session.snapshotEvents(log.nextSeq)) log.append(event)
  return log
}

class StudyTreeRemote extends TypertRemoteService {
  constructor(ctx, rows) {
    super(ctx, serviceKey)
    this.rows = rows
  }

  // rc.5's sessionController registers a gateway resource reader for every
  // namespace, extracting request.sessionId before resolving any Agent. Also
  // require the caller's native prompt permission before declaring a tree.
  checkPromptAccess(request) {
    const principal = principalOf(this.ctx.invocation)
    if (!principal) return
    const action = 'session/prompt'
    const decision = this.ctx.remoteAccess.decide({
      principal, action, resources: [{ kind: 'session', id: request.sessionId }],
      args: { request: { sessionId: request.sessionId, requestId: request.requestId, mode: 'queue' } },
    })
    if (decision.kind !== 'allow') throw new RemoteError('remote-access/denied', '无权在此会话中提问',
      { action, reason: decision.reason })
  }

  async preparePrompt(input) {
    const request = prompt.parse(input)
    this.checkPromptAccess(request)
    const found = await this.ctx.sessionController.resolveAgent(request.sessionId)
    if ('error' in found) throw found.error
    this.ctx.invocation?.signal?.throwIfAborted()
    this.checkPromptAccess(request)
    const reference = request.metadata.studyTree.material
    const log = liveLog(found.agent.session)
    const hidden = log.hiddenIds()
    if (hidden.has(log.boundaries.get(request.parentSeq)?.id) || hidden.has(reference?.id))
      throw new Error('这个分支已删除，请选择其他卡片')
    if (reference) {
      const material = log.material(reference)
      const boundary = log.boundaries.get(request.parentSeq)
      if (!material || !boundary || log.nearestTurn(material)?.id !== boundary.id)
        throw new Error('资料版本与提问分支不匹配')
    }
    prepareTreePrompt(this.ctx, found.agent, request)
    await this.ctx.sessions.flush(found.agent.session)
    return { prepared: true }
  }

  async startCodemap(input) {
    const request = z.object({ sessionId: z.string().min(1), materialId: id,
      prompt: z.string().trim().min(1).max(256_000) }).parse(input)
    this.checkPromptAccess(request)
    const found = await this.ctx.sessionController.resolveAgent(request.sessionId)
    if ('error' in found) throw found.error
    this.ctx.invocation?.signal?.throwIfAborted()
    this.checkPromptAccess(request)
    const { agent } = found
    const log = liveLog(agent.session)
    const material = log.nodes.get(request.materialId)
    const parent = material && log.nearestTurn(material)
    if (material?.kind !== 'codemap' || log.hiddenIds().has(material.id) || parent?.endSeq == null)
      throw new Error('调用图或其来源问答不可用')
    const requestId = randomUUID()
    const fromSeq = agent.session.seq
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: request.prompt }],
      source: { kind: 'study-tree-codemap', rpcId: requestId },
      turnParent: { parentSeq: parent.boundarySeq ?? parent.endSeq, requestId,
        metadata: { studyTree: { codemapId: material.id } } },
    }))
    return { requestId, fromSeq }
  }

  async retryTurn(input) {
    const request = z.object({ sessionId: z.string().min(1), id,
      endSeq: z.number().int().nonnegative() }).parse(input)
    this.checkPromptAccess(request)
    const found = await this.ctx.sessionController.resolveAgent(request.sessionId)
    if ('error' in found) throw found.error
    const { agent } = found
    const { session } = agent
    this.ctx.invocation?.signal?.throwIfAborted()
    this.checkPromptAccess(request)
    if (agent.status !== 'idle') throw new Error('请等待当前回复结束后再重试')
    return agent.runMaintenance(async () => {
      const log = liveLog(session)
      const node = log.nodes.get(request.id)
      if (!session.isTree || !node?.promptRecorded || node.status !== 'failed' || node.endSeq !== request.endSeq
        || log.hiddenIds().has(request.id)) throw new Error('该回复已更新或不可重试')
      if (agent.inbox.nextTurn.length || agent.inbox.nextStep.some(item => item.source?.kind === 'user'))
        throw new Error('请等待排队的提问处理后再重试')
      // A routed continuation starts at this card's boundary even when a sibling ran last.
      agent.followup(createUserMessage({ content: [], source: { kind: 'retry', rpcId: randomUUID() },
        turnParent: { continuationOf: node.turn } }))
      await this.ctx.sessions.flush(session)
      return { accepted: true }
    })
  }

  async setBranchDeleted(input) {
    const request = z.object({ sessionId: z.string().min(1), id, deleted: z.boolean(),
      count: z.number().int().positive(), expectedSeq: z.number().int().nullable() }).parse(input)
    this.checkPromptAccess(request)
    const found = await this.ctx.sessionController.resolveAgent(request.sessionId)
    if ('error' in found) throw found.error
    this.checkPromptAccess(request)
    const session = found.agent.session
    const log = liveLog(session)
    if (!session.isTree || !log.nodes.has(request.id)) throw new Error('找不到学习树节点')
    const previous = log.visibility.get(request.id)
    if ((previous?.deleted ?? false) === request.deleted && previous) {
      await this.ctx.sessions.flush(session)
      return previous
    }
    if ((previous?.seq ?? null) !== request.expectedSeq) throw new Error('分支已在其他窗口更新')
    if (request.deleted) {
      const hidden = log.hiddenIds()
      const branch = [...branchIds(log.nodes.values(), [request.id])].filter(key => !hidden.has(key))
      if (request.count !== branch.length) throw new Error('分支节点数已变化，请重新确认删除')
      if (branch.some(key => log.nodes.get(key).status === 'sending'))
        throw new Error('请先停止分支内正在生成的回复')
    }
    this.ctx.sessions.recordStudyTree(session, VISIBILITY_RECORD, { id: request.id, deleted: request.deleted })
    const saved = liveLog(session).visibility.get(request.id)
    await this.ctx.sessions.flush(session)
    return saved
  }

  async resolveTreeSession(sessionId) {
    const live = this.ctx.sessions.get(sessionId)
    if (live) return live
    const found = await this.ctx.sessionController.resolveAgent(sessionId)
    if ('error' in found) throw found.error
    return found.agent.session
  }

  async saveNote(input) {
    const next = z.object({ id, sessionId: z.string().min(1), revision: z.number().int().nonnegative(),
      content: z.string() }).parse(input)
    this.checkPromptAccess(next)
    const session = await this.resolveTreeSession(next.sessionId)
    this.checkPromptAccess(next)
    if (!session?.isTree) throw new Error('学习树会话尚未就绪')
    const log = liveLog(session), turn = log.nodes.get(next.id)
    if (!turn || turn.kind || turn.endSeq == null || log.hiddenIds().has(next.id)) throw new Error('这张回答卡片暂时无法编辑笔记')
    if ((log.notes.get(next.id)?.size ?? 0) !== next.revision) throw new Error('笔记已在另一窗口更新，请先复制本地修改再重新打开')
    const saved = { ...next, revision: next.revision + 1 }
    this.ctx.sessions.recordStudyTree(session, NOTE_RECORD, saved)
    await this.ctx.sessions.flush(session)
    return saved
  }

  readNote(input) {
    const request = materialRef.extend({ sessionId: z.string().min(1) }).parse(input)
    if (principalOf(this.ctx.invocation) && !this.ctx.remoteAccess.allows({ kind: 'session', id: request.sessionId }))
      throw new RemoteError('remote-access/denied', '无权读取此笔记')
    const session = this.ctx.sessions.get(request.sessionId)
    const note = session?.isTree && liveLog(session).notes.get(request.id)?.get(request.revision)
    if (!note) throw new Error('找不到引用时的笔记版本')
    return note
  }

  async saveMaterial(input) {
    const next = materialRequest.parse(input)
    this.checkPromptAccess(next)
    const session = await this.resolveTreeSession(next.sessionId)
    this.checkPromptAccess(next)
    if (!session?.isTree) throw new Error('学习树会话尚未就绪')
    const log = liveLog(session)
    const parent = log.nodes.get(next.parentId)
    const previous = log.nodes.get(next.id)
    const hidden = log.hiddenIds()
    if (hidden.has(next.id) || hidden.has(next.parentId)) throw new Error('此资料所属分支已删除')
    if (!parent || !log.nearestTurn(parent)) throw new Error('资料的父节点不可用')
    if ((previous?.revision ?? 0) !== next.revision) throw new Error('资料已在其他窗口更新，请重新打开编辑')
    if (previous && (previous.kind !== next.kind || previous.parentId !== next.parentId))
      throw new Error('资料卡片的类型或来源发生变化')
    const saved = {
      ...next,
      treeId: log.rootId,
      created: previous?.created ?? Date.now(),
      anchor: previous ? previous.anchor : next.anchor,
      branchKind: (previous ? previous.anchor : next.anchor) ? 'quote' : 'card',
      revision: next.revision + 1,
    }
    this.ctx.sessions.recordStudyTree(session, MATERIAL_RECORD, saved)
    await this.ctx.sessions.flush(session)
    return saved
  }

  readMaterial(input) {
    const { sessionId, ...ref } = materialRef.extend({ sessionId: z.string().min(1) }).parse(input)
    if (principalOf(this.ctx.invocation) && !this.ctx.remoteAccess.allows({ kind: 'session', id: sessionId }))
      throw new RemoteError('remote-access/denied', '无权读取此会话')
    const session = this.ctx.sessions.get(sessionId)
    const material = session?.isTree && liveLog(session).material(ref)
    if (!material) throw new Error('提问时的资料版本不可用')
    return material
  }

  async list() {
    const rows = await this.rows.list()
    if (!principalOf(this.ctx.invocation)) return rows
    return rows.filter(row => row.sessionId && this.ctx.remoteAccess.allows({ kind: 'session', id: row.sessionId }))
  }

  async generateTitle(input) {
    const request = z.object({ sessionId: z.string().min(1), id }).parse(input)
    // This auxiliary model request is billable and scoped to a single session.
    const check = () => this.checkPromptAccess({ ...request, requestId: request.id })
    check()
    const generatedTitle = await this.rows.generateTitle(request, check)
    check()
    return { generatedTitle }
  }

  save(input) { return this.rows.save(input) }
}

export async function apply(ctx, { learningGuidePath } = {}) {
  if (learningGuidePath) {
    if (!isAbsolute(learningGuidePath)) throw new Error('学习指南需要使用绝对路径')
    ctx.systemPrompt.section({
      name: 'study-tree:learning-guide',
      order: 10100,
      interpolate: false,
      text: ({ agent }) => {
        if (!agent?.session.isTree) return ''
        try {
          return readFileSync(learningGuidePath, 'utf8').trim()
        } catch (cause) {
          throw new Error('无法读取学习指南：' + learningGuidePath, { cause })
        }
      },
    })
  }
  ctx.inject?.(['sessionLogDeepSeek'], scoped => {
    scoped.sessionLogDeepSeek.registerExclusion(({ sessionId }) => ctx.sessions.get(sessionId)?.isTree === true)
  })
  const domain = await ctx.storageDomain.open({
    name: 'study_tree',
    version: 1,
    tables: { nodes: { valueSchema: node } },
  })
  const lifetime = new AbortController()
  ctx.effect(() => () => {
    lifetime.abort()
    return domain.close()
  })
  const table = domain.table('nodes')
  let tail = Promise.resolve()
  function write(operation) {
    const work = tail.then(operation)
    tail = work.catch(() => {})
    return work
  }
  const logs = new Map()
  async function updateLogs() {
    const sessions = await ctx.sessionPersistence.list()
    const visible = new Set()
    for (const { header, revision, formatStatus } of sessions) {
      const id = header.id
      if (header.isSeeded || formatStatus === 'migration-required') continue
      visible.add(id)
      const cached = logs.get(id) || { log: new TreeLog(id) }
      if (cached.ordinary || cached.revision === revision) continue
      const handle = await ctx.sessionPersistence.open(id, 'read')
      try {
        for (;;) {
          const { events } = await handle.read(cached.log.nextSeq, 256)
          for (const event of events) {
            cached.log.append(event)
            if (!cached.log.marked && event.type === 'turn/start') {
              cached.ordinary = true
              break
            }
          }
          if (cached.ordinary || events.length < 256) break
        }
        cached.revision = revision
        logs.set(id, cached)
      } finally { await handle.close() }
    }
    for (const id of logs.keys()) if (!visible.has(id)) logs.delete(id)
  }
  let updating
  const titleRequests = new Map()
  const failedRoutes = new Map()
  let titleQueue = Promise.resolve()
  async function nameNode({ id, sessionId }, check) {
    lifetime.signal.throwIfAborted()
    check()
    const session = ctx.sessions?.get(sessionId)
    const log = session?.isTree ? liveLog(session) : logs.get(sessionId)?.log
    const stored = table.get(id)
    const turn = log?.nodes.get(id) ?? stored
    if (!turn || turn.kind || turn.sessionId !== sessionId || log?.hiddenIds().has(id)) return null
    if (stored?.title) return null
    if (!turn.parentId && log?.firstPromptTitle) return log.firstPromptTitle
    if (stored?.generatedTitle) return stored.generatedTitle
    const source = turn.logged ? { route: log?.titleRouteFor(turn) } : await legacyTitleSource(ctx.sessionPersistence, turn)
    const llm = ctx.get ? ctx.get('llm') : ctx.llm
    if (!source.nativeTitle && (!source.route || !llm)) return null
    // Legacy parents live in other sessions. Do not take text from them
    // under the child's permission; its fork already carries the parent prompt.
    const parent = log?.nodes.get(turn.parentId)
    const parentRow = parent && table.get(parent.id)
    const context = parent ? { question: parent.question, title: parentRow?.title,
      generatedTitle: (!parent.parentId && log.firstPromptTitle) || parentRow?.generatedTitle } : source.parent
    let title = source.nativeTitle
    if (!title) {
      const routeKey = JSON.stringify([source.route.provider, source.route.model])
      if (Date.now() < (failedRoutes.get(routeKey) ?? 0)) return null
      try {
        title = await generateNodeTitle(llm, source.route, turn, context,
          AbortSignal.any([lifetime.signal, AbortSignal.timeout(60_000)]))
      } catch (error) {
        // An unavailable provider should not be called once per visible row.
        failedRoutes.set(routeKey, Date.now() + 30_000)
        throw error
      }
      if (!title) return null
      failedRoutes.delete(routeKey)
    }
    return write(async () => {
      lifetime.signal.throwIfAborted()
      check()
      const latest = table.get(id)
      if (latest?.title) return null
      const nativeTitle = !turn.parentId && session?.isTree && liveLog(session).firstPromptTitle
      if (nativeTitle) return nativeTitle
      if (latest?.generatedTitle) return latest.generatedTitle
      // Generated labels do not advance the revision used for manual edits.
      await table.put(id, node.parse({ ...(latest ?? turn), generatedTitle: title }))
      return title
    })
  }
  const service = {
    async list() {
      updating ??= updateLogs().finally(() => { updating = undefined })
      await updating
      const result = new Map([...table.entries()].filter(([, row]) => !row.logged))
      for (const { log } of logs.values()) {
        for (const row of log.nodes.values()) {
          const local = table.get(row.id)
          const saved = row.kind ? row : { ...row, revision: local?.revision ?? 0, title: local?.title,
            generatedTitle: (!row.parentId && log.firstPromptTitle) || local?.generatedTitle, mark: local?.mark }
          const visibility = log.visibility.get(row.id)
          const notes = log.notes.get(row.id)
          result.set(row.id, { ...saved, ...(visibility && { visibility }), ...(notes && { note: notes.get(notes.size) }) })
        }
      }
      return [...result.values()]
    },
    generateTitle(request, check) {
      const key = JSON.stringify([request.sessionId, request.id])
      if (!titleRequests.has(key)) {
        const work = titleQueue.then(() => nameNode(request, check)).finally(() => titleRequests.delete(key))
        titleQueue = work.catch(() => {})
        titleRequests.set(key, work)
      }
      return titleRequests.get(key)
    },
    save(request) {
      return write(async () => {
        const next = node.parse({ ...request, generatedTitle: undefined })
        const old = table.get(next.id)
        next.generatedTitle = old?.generatedTitle
        if (next.logged) {
          const rows = await service.list()
          const durable = rows.find(item => item.logged && item.id === next.id && item.sessionId === next.sessionId)
          if (!durable) throw new Error('未能读取节点的会话日志，请刷新后重试')
          if (durable.revision !== next.revision) throw new Error('节点已更新，请刷新学习树')
          const saved = { ...durable, title: next.title, generatedTitle: old?.generatedTitle,
            mark: next.mark === undefined ? durable.mark : next.mark, revision: next.revision + 1 }
          await table.put(saved.id, node.parse(saved))
          return saved
        }
        if (old) {
          if (old.revision !== next.revision) throw new Error('节点已更新，请刷新学习树')
          for (const key of ['treeId', 'parentId', 'question', 'created']) {
            if (next[key] !== old[key]) throw new Error('节点来源发生变化')
          }
          if (JSON.stringify(next.anchor) !== JSON.stringify(old.anchor))
            throw new Error('引用来源发生变化')
          if (old.sessionId && old.sessionId !== next.sessionId) throw new Error('会话已绑定')
        } else {
          if (next.revision !== 0) throw new Error('节点版本无效')
          if (next.parentId) {
            if (table.get(next.parentId)?.treeId !== next.treeId) throw new Error('来源节点不可用')
          } else if (next.id !== next.treeId) throw new Error('根节点无效')
        }
        const saved = { ...next, revision: next.revision + 1 }
        await table.put(saved.id, saved)
        return saved
      })
    },
  }
  new StudyTreeRemote(ctx, service)
  ctx.typert.register({
    package: 'dsh-study-tree',
    face: 'host',
    schemas: [],
    model: { services: [], events: [], objects: [] },
    invocations: ['list', 'save', 'generateTitle', 'preparePrompt', 'startCodemap', 'retryTurn', 'saveMaterial', 'readMaterial', 'setBranchDeleted', 'saveNote', 'readNote'].map((method) => ({
      id: 'dsh-study-tree#studyTree/' + method,
      service: serviceKey,
      namespace: serviceKey,
      method,
      invocation: { kind: 'direct' },
      result: json,
      parameters:
        method === 'list'
          ? []
          : [{ name: 'request', wire: 'request', source: 'json', codec: json }],
    })),
  })
}
