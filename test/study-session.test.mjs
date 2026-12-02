import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { rc5Shell } from './rc5-composer.mjs'

const bundle = await build({ entryPoints: [fileURLToPath(new URL('../src/client/study.ts', import.meta.url))],
  platform: 'node', format: 'esm', bundle: true, write: false })
const { Study } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const tick = () => new Promise(resolve => setImmediate(resolve))

test('原生首问、分支提交和后台事件使用同一份日志，浏览其他节点不会抢走选择', async () => {
  const sessionId = 's', entries = [], listeners = new Set(), prompts = []
  const prepared = []
  let refs = 0, revision = 0, change
  const eventSource = { getSnapshot: () => ({ entries, revision, change }), subscribe(f) { listeners.add(f); return () => listeners.delete(f) } }
  const add = (type, data) => {
    const entry = { type: 'event', event: { seq: entries.length, time: Date.now(), type, data } }
    entries.push(entry)
    revision++
    change = { kind: 'append', entries: [entry] }
    for (const f of listeners) f()
    return entry.event.seq
  }
  const state = { phase: 'plain', draft: 'A', attachmentIds: [] }
  const input = { state: { getSnapshot: () => state } }
  const conversation = rc5Shell(input, state)
  const ordinarySubmit = input.submit
  const binding = { ctx: {}, eventSource, session: {
    loadThrough: async () => {},
    beginSubmission() { return { requestId: crypto.randomUUID(), abandon() {} } },
    async prompt(...args) { prompts.push(args); return { ok: true } },
  } }
  const retain = () => { refs++; return { ready: Promise.resolve(binding), release() { refs-- } } }
  const study = new Study({
    conversation,
    connection: { rpc: { async call(channel, method, { args: { request } }) {
      assert.equal(channel, '/api')
      assert.equal(method, 'studyTree/preparePrompt')
      prepared.push(request)
      return { ok: true }
    } } },
    sessions: { retain, async using(_, __, f) { const ref = retain(); try { return await f(ref) } finally { ref.release() } } },
    workspaces: { list: { getSnapshot: () => ({ items: [{ sessionIds: [sessionId], workspaceId: 'ws' }] }) } },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: sessionId }) } } },
  })
  const run = (number, id, requestId, parentSeq, question) => {
    add('turn/start', { turn: number, requestId, parentSeq, metadata: { studyTree: { id } } })
    add('user/message', { source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text: question }] })
    return add('turn/end', { turn: number, reason: { kind: 'completed' } })
  }
  study.armRoot(sessionId)
  await tick()
  assert.equal(study.rootReady, true)
  study.cancelRoot()
  assert.equal(study.creating, false)
  assert.equal(study.pendingSession, null)
  assert.equal(input.submit, ordinarySubmit)
  assert.equal(refs, 0)
  study.armRoot(sessionId)
  await tick()
  await input.submit('queue')
  const [rootRequest] = prepared
  assert.equal(rootRequest.parentSeq, null)
  assert.equal(rootRequest.requestId, prompts[0][3])
  const rootId = rootRequest.metadata.studyTree.id
  add('session/tree', {})
  const rootEnd = run(1, rootId, rootRequest.requestId, null, 'A')
  assert.equal(study.active, rootId)
  assert.equal(input.submit, ordinarySubmit)
  const base = study.nodes[0]
  const firstPrompt = entries.find(({ event }) => event.type === 'user/message').event.seq
  add('session/title', { source: { kind: 'provider' }, messageSeqs: [firstPrompt], title: '首问主题' })
  assert.equal(study.titleFor(base), '首问主题')
  const second = crypto.randomUUID(), c = crypto.randomUUID()
  run(2, second, 'b', rootEnd, 'B')
  const beforeCompact = study.nodes.find(n => n.id === second)
  add('compaction/start', { compactionId: 'k', turn: null })
  const checkpoint = add('compaction/end', { compactionId: 'k', turn: null })
  run(3, c, 'c', rootEnd, 'C')
  assert.equal(study.active, rootId)
  study.open(second)
  await study.submit(beforeCompact, 'D', null)
  const [, mode,, requestId] = prompts[1]
  const { parentSeq, metadata } = prepared[1]
  assert.equal(prepared[1].requestId, requestId)
  assert.equal(prompts[1].length, 4)
  assert.equal(mode, 'queue')
  assert.equal(parentSeq, checkpoint)
  study.open(c)
  run(4, metadata.studyTree.id, requestId, parentSeq, 'D')
  assert.equal(study.active, c)
  assert.equal(study.nodes[3].parentId, second)
  assert.deepEqual([...new Set(study.nodes.map(n => n.sessionId))], [sessionId])
  study.open(base.id)
  study.dispose()
  assert.equal(refs, 0)
})

function addAnswer(entries, turn, requestId, text, settled = true) {
  const startSeq = entries.length
  const append = (type, data) => entries.push({ event: { type, seq: entries.length, data: { turn, ...data } } })
  append('turn/start', { requestId })
  if (requestId) append('user/message', { source: { rpcId: requestId } })
  append('assistant/message', { message: { content: [{ type: 'text', text }] } })
  if (settled) append('turn/end', { reason: { kind: 'completed' } })
  return { turn, requestId, startSeq, endSeq: settled ? entries.length - 1 : null }
}

function exportStudy(rows, open) {
  const retained = new Set()
  const study = new Study({ sessions: {
    async refresh() {},
    async using(id, _, operation) {
      assert.ok(!retained.has(id))
      retained.add(id)
      try { return await operation({ ready: Promise.resolve(open(id)) }) }
      finally { retained.delete(id) }
    },
  } })
  study.call = async method => {
    assert.equal(method, 'list')
    return rows
  }
  return { study, retained }
}

test('导出等待直接打开学习树后的正文加载，历史路径只包含子节点继承的续轮', async () => {
  const entries = []
  const common = { treeId: 'a', sessionId: 's', revision: 0, logged: true, status: 'complete' }
  const a = { ...common, id: 'a', question: 'A', parentId: null, ...addAnswer(entries, 1, 'reqA', '原文 A') }
  const b = { ...common, id: 'b', question: 'B', parentId: 'a', parentTurns: [1], ...addAnswer(entries, 2, 'reqB', '原文 B') }
  const continuation = addAnswer(entries, 3, undefined, 'A 后来的续轮')
  Object.assign(a, { endSeq: continuation.endSeq, continuations: [continuation], activeTurns: [1, 3] })
  const c = { ...common, id: 'c', question: 'C', parentId: 'a', parentTurns: [1, 3], ...addAnswer(entries, 4, 'reqC', '原文 C') }
  b.note = { id: 'b', sessionId: 's', revision: 1, content: '笔记 B' }
  const gate = Promise.withResolvers(), reads = []
  const { study, retained } = exportStudy([a, b, c], id => ({
    eventSource: { getSnapshot: () => ({ entries }) },
    session: { async loadThrough(seq) { reads.push([id, seq]); await gate.promise } },
  }))
  let resolved = false
  const exporting = study.readExport('path', 'b', 'both').then(cards => { resolved = true; return cards })
  await tick()
  assert.deepEqual(reads, [['s', 0]])
  assert.equal(resolved, false)
  gate.resolve()
  const path = await exporting
  assert.deepEqual(path.map(card => [card.node.id, card.original, card.note]),
    [['a', '原文 A', undefined], ['b', '原文 B', '笔记 B']])
  assert.deepEqual((await study.readExport('tree', 'b', 'original')).map(card => card.original),
    ['原文 A\n\nA 后来的续轮', '原文 B', '原文 C'])
  assert.equal(retained.size, 0)
})

test('旧版 fork 分别读取来源日志，中途失败释放引用，重试会重新读取', async () => {
  const rows = [], logs = {}, reads = []
  for (const [id, parentId] of [['a', null], ['b', 'a']]) {
    const entries = logs[id] = []
    if (parentId) addAnswer(entries, 1, 'reqA', '复制的 A')
    const turn = addAnswer(entries, entries.length + 1, 'req' + id.toUpperCase(), '原文 ' + id)
    rows.push({ id, question: id, treeId: 'a', parentId, sessionId: id, requestId: turn.requestId,
      endSeq: turn.endSeq, status: 'complete', revision: 1 })
  }
  let fail = true
  const { study, retained } = exportStudy(rows, id => ({
    eventSource: { getSnapshot: () => ({ entries: logs[id] }) },
    session: { async loadThrough(seq) {
      reads.push([id, seq])
      if (fail && id === 'b') throw new Error('分页中断')
    } },
  }))
  await assert.rejects(study.readExport('tree', 'a', 'original'), /分页中断/)
  assert.equal(retained.size, 0)
  fail = false
  assert.deepEqual((await study.readExport('tree', 'a', 'original')).map(card => card.original), ['原文 a', '原文 b'])
  assert.deepEqual(reads, [['a', 0], ['b', 0], ['a', 0], ['b', 0]])
})

test('打开卡片的普通分页如果正占用宿主加载器，导出等待该分页后继续加载', async () => {
  const entries = []
  const node = { id: 'a', question: 'A', treeId: 'a', parentId: null, sessionId: 's',
    status: 'complete', revision: 0, ...addAnswer(entries, 1, 'req', '完整的 A') }
  const tail = { entries: entries.slice(-1), hasMore: true }
  let window = tail, pending = true, jumps = 0
  const gate = Promise.withResolvers()
  const { study } = exportStudy([node], () => ({
    eventSource: { getSnapshot: () => window },
    session: {
      async loadThrough() {
        jumps++
        if (!pending) window = { entries, hasMore: false }
      },
      async loadOlder() { await gate.promise; pending = false },
    },
  }))
  const exporting = study.readExport('path', 'a', 'original')
  await tick()
  assert.equal(jumps, 1)
  gate.resolve()
  assert.equal((await exporting)[0].original, '完整的 A')
  assert.equal(jumps, 2)
})

test('仅导出笔记可以读取未保存编辑，缺少笔记时禁止导出未完成的回复', async () => {
  const entries = []
  const node = { id: 'a', question: 'A', treeId: 'a', parentId: null, sessionId: 's', status: 'sending',
    revision: 0, ...addAnswer(entries, 1, 'req', '部分原文', false) }
  const { study, retained } = exportStudy([node], () => ({
    eventSource: { getSnapshot: () => ({ entries }) },
    session: { async loadThrough() {} },
  }))
  await assert.rejects(study.readExport('path', 'a', 'notes'), /仍在生成/)
  assert.equal(retained.size, 0)
  const note = study.noteFor(node)
  study.noteDrafts.edit(note, { content: '最新笔记' })
  assert.equal((await study.readExport('path', 'a', 'notes'))[0].note, '最新笔记')
  study.call = async (method, { request }) => {
    assert.equal(method, 'saveNote')
    return { ...request, revision: 1 }
  }
  await study.noteDrafts.flush(note)
})

test('命名串行跟随当前树的可见分支，折叠或离开后放弃排队的节点', async () => {
  const study = new Study({})
  const turn = id => ({ id, question: '问题 ' + id, sessionId: 's', status: 'complete' })
  const [root, a, b, other] = ['root', 'a', 'b', 'other'].map(turn)
  const calls = [], replies = []
  study.call = (_, { request }) => {
    calls.push(request.id)
    const reply = Promise.withResolvers()
    replies.push(reply)
    return reply.promise
  }
  study.scheduleTitles([root, a, b])
  study.scheduleTitles([root, b])
  assert.deepEqual(calls, ['root'])
  replies[0].resolve({ generatedTitle: '根主题' })
  await tick()
  assert.deepEqual(calls, ['root', 'b'])
  study.scheduleTitles([b, a])
  study.stopTitles()
  study.scheduleTitles([other])
  replies[1].resolve({ generatedTitle: 'B 的主题' })
  await tick()
  assert.deepEqual(calls, ['root', 'b', 'other'])
  replies[2].resolve({ generatedTitle: '另一棵树' })
  await tick()
  assert.equal(study.titleFor(root), '根主题')
  assert.equal(study.titleFor(a), a.question)
  assert.equal(study.titleFor(b), 'B 的主题')
  assert.equal(study.titleFor(other), '另一棵树')
})

test('手动标题优先于持久化和稍后返回的自动标题，命名失败保留原问待重开重试', async () => {
  const node = { id: 'a', sessionId: 's', question: '完整的问题', status: 'complete' }
  const saved = { ...node, id: 'b', title: '手动标题', generatedTitle: '旧的自动标题' }
  const { study } = exportStudy([saved], () => {})
  await study.refresh()
  let requests = 0
  study.call = async () => {
    requests++
    if (requests === 1) throw new Error('暂时无法命名')
    return { generatedTitle: '简短标题' }
  }
  study.scheduleTitles([saved, { ...node, id: 'doc', kind: 'markdown' }, { ...node, id: 'new', status: 'sending' }, node])
  await tick()
  study.scheduleTitles([node])
  await tick()
  assert.equal(requests, 1)
  assert.equal(study.titleFor(node), node.question)
  assert.equal(study.titleFor(saved), '手动标题')
  study.stopTitles()
  study.scheduleTitles([node])
  const renamed = { ...node, title: '我的标题' }
  await tick()
  assert.equal(requests, 2)
  assert.equal(study.titleFor(node), '简短标题')
  assert.equal(study.titleFor(renamed), '我的标题')
})

test('侧栏展开另一棵树共享命名队列，离屏行和已离开的画布各自取消排队', async () => {
  const study = new Study({})
  const turn = id => ({ id, question: id, sessionId: 's', status: 'complete' })
  const [root, previous, hidden, visible] = ['当前树', '原先选中的分支', '已滚出屏幕', '侧栏中另一棵树的子节点'].map(turn)
  const hiddenRow = {}, visibleRow = {}, mirrorRow = {}
  const calls = [], gate = Promise.withResolvers()
  study.call = async (_, { request: { id } }) => {
    calls.push(id)
    if (id === root.id) await gate.promise
    return { generatedTitle: '短标题 ' + id }
  }
  study.scheduleTitles([root, previous])
  study.scheduleTitles([hidden], hiddenRow)
  study.scheduleTitles([visible], visibleRow)
  study.scheduleTitles([visible], mirrorRow)
  study.stopTitles(hiddenRow)
  study.stopTitles()
  assert.deepEqual(calls, [root.id])
  gate.resolve()
  await tick()
  assert.deepEqual(calls, [root.id, visible.id])
  assert.equal(study.titleFor(visible), '短标题 ' + visible.id)
})
