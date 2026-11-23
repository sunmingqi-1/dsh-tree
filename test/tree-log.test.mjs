import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TreeLog, branchIds, VISIBILITY_RECORD, NOTE_RECORD } from '../src/treeLog.js'
import { apply } from '../src/host/index.js'
import { MATERIAL_RECORD, materialContext } from '../src/material.js'

const source = id => ({ kind: 'user', rpcId: 'ask-' + id })
const root = crypto.randomUUID(), b = crypto.randomUUID(), c = crypto.randomUUID(), d = crypto.randomUUID()
const anchor = { text: '这一句', start: 8, prefix: '前文', suffix: '后文' }
function scenario() {
  const events = []
  const add = (type, data) => {
    const seq = events.length
    events.push({ type, seq, time: 1000 + seq, data })
    return seq
  }
  add('session/tree', {})
  const turn = (number, id, parentSeq, text, anchor) => {
    const start = { turn: number, parentSeq, requestId: source(id).rpcId,
      metadata: { studyTree: { id, ...(anchor && { anchor }) } } }
    const message = { source: source(id), content: [{ type: 'text', text }] }
    add('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] })
    add('turn/start', start)
    add('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
    add('user/message', message)
    add('user/message', { source: { kind: 'tool', rpcId: 'not-a-card' }, content: [] })
    return add('turn/end', { turn: number, reason: { kind: 'completed' } })
  }
  const endA = turn(1, root, null, 'A')
  const endB = turn(2, b, endA, 'B')
  add('compaction/start', { turn: null, compactionId: 'summary' })
  const compactB = add('compaction/end', { turn: null, compactionId: 'summary' })
  turn(3, c, endA, 'C')
  turn(4, d, compactB, '> 这一句\n\nD', anchor)
  return { events, endB, compactB }
}
test('同一日志 A→B、A→C、B→D 重建父链、压缩边界与精确引用', () => {
  const { events, endB, compactB } = scenario()
  const log = new TreeLog('session')
  for (const event of events) log.append(event)
  assert.deepEqual([...log.nodes.values()].map(n => [n.id, n.parentId, n.question]), [
    [root, null, 'A'], [b, root, 'B'], [c, root, 'C'], [d, b, 'D'],
  ])
  assert.deepEqual(log.nodes.get(d).anchor, anchor)
  assert.equal(log.nodes.get(b).endSeq, endB)
  assert.equal(log.nodes.get(b).boundarySeq, compactB)
})
test('回放分支删除与撤销保留独立子分支的删除状态及压缩边界', () => {
  const { events, compactB } = scenario()
  function record(id, deleted) {
    events.push({ seq: events.length, type: VISIBILITY_RECORD, ignorable: true, data: { id, deleted } })
  }
  function replay() {
    const log = new TreeLog('session')
    for (const event of events) log.append(event)
    assert.equal(log.nodes.get(b).boundarySeq, compactB)
    const hidden = branchIds(log.nodes.values(), [...log.visibility].filter(([, mark]) => mark.deleted).map(([id]) => id))
    return [...log.nodes.keys()].filter(id => !hidden.has(id))
  }
  record(d, true)
  record(b, true)
  assert.deepEqual(replay(), [root, c])
  record(root, true)
  assert.deepEqual(replay(), [])
  record(root, false)
  record(b, false)
  assert.deepEqual(replay(), [root, b, c])
})
test('在 user/message 入盘前中断的已开轮提问，重启后仍对应原卡片', () => {
  const { events } = scenario()
  const log = new TreeLog('session')
  for (const event of events.slice(0, 3)) log.append(event)
  assert.equal(log.nodes.get(root).status, 'sending')
  log.append({ type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'aborted' } } })
  assert.equal(log.nodes.get(root).status, 'stopped')
})
test('清空节点表再启动，list 只依赖宿主日志并增量读取', async () => {
  const { events } = scenario()
  const notes = new Map()
  const offsets = []
  let size = 7, closed = 0, store
  await apply({
    storageDomain: { open: async () => ({ table: () => ({ get: k => notes.get(k), entries: () => notes.entries(), put: async (k, n) => notes.set(k, n) }), close() {} }) },
    sessionPersistence: {
      list: async () => [{ header: { id: 's' }, revision: String(size) }],
      open: async () => ({
        read: async (offset, length) => { offsets.push(offset); return { events: events.slice(0, size).slice(offset, offset + length) } },
        close: async () => { closed++ },
      }),
    },
    effect() {}, reflect: { provide(_, value) { store = value } }, typert: { register() {} },
  })
  assert.equal((await store.list()).length, 1)
  assert.equal((await store.list()).length, 1)
  size = events.length
  const rows = await store.list()
  assert.deepEqual(rows.map(n => n.parentId), [null, root, root, b])
  assert.equal(rows[3].sessionId, 's')
  assert.deepEqual(offsets, [0, 7])
  const named = await store.save({ ...rows[3], title: '复习 D' })
  assert.equal(named.revision, 1)
  assert.equal((await store.list()).find(row => row.id === d).title, '复习 D')
  assert.equal(notes.has(b), false)
  assert.equal(closed, 2)
  const marked = await store.save({ ...named, mark: 'amber' })
  assert.equal((await store.list()).find(row => row.id === d).mark, 'amber')
  await store.save({ ...marked, mark: null })
  assert.equal((await store.list()).find(row => row.id === d).mark, null)
})

test('宿主后台轮的独立压缩不能改写可见父卡片的边界', () => {
  const { events } = scenario()
  const log = new TreeLog('session')
  for (const event of events) log.append(event)
  const original = log.nodes.get(d).boundarySeq
  const extra = (type, data) => log.append({ type, data, seq: log.nextSeq })
  extra('turn/start', { turn: 5 })
  extra('turn/end', { turn: 5, reason: { kind: 'completed' } })
  extra('compaction/start', { turn: null, compactionId: 'hidden' })
  extra('compaction/end', { turn: null, compactionId: 'hidden' })
  assert.equal(log.nodes.get(d).boundarySeq, original)
})
import { pathTo, readTurn } from '../src/client/tree.ts'

test('卡内笔记重放保留历史版本，独立于问答节点和压缩边界', () => {
  const { events, compactB } = scenario()
  const log = new TreeLog('session')
  for (const event of events) log.append(event)
  const before = [...log.nodes.values()]
  for (const revision of [1, 2])
    log.append({ type: NOTE_RECORD, ignorable: true, seq: log.nextSeq,
      data: { id: b, sessionId: 'session', revision, content: '笔记 ' + revision } })
  assert.deepEqual([...log.nodes.values()], before)
  assert.equal(log.nodes.get(b).boundarySeq, compactB)
  assert.equal(log.notes.get(b).get(1).content, '笔记 1')
  assert.equal(log.notes.get(b).get(2).content, '笔记 2')
})
test('旧版划词资料从右侧连线，工具栏资料保留下方连线', () => {
  const { events } = scenario()
  const log = new TreeLog('session')
  for (const event of events) log.append(event)
  for (const kind of ['markdown', 'code']) {
    for (const source of [anchor, null]) {
      const material = { kind, anchor: source, id: crypto.randomUUID(), parentId: root, revision: 1, branchKind: 'card' }
      log.append({ type: MATERIAL_RECORD, data: material, seq: log.nextSeq, ignorable: true })
      assert.equal(log.nodes.get(material.id).branchKind, source ? 'quote' : 'card')
      assert.equal(log.material(material).branchKind, 'card')
    }
  }
})
test('资料卡的版本重放独立于回合边界，问答通过资料连线仍继承正确的历史', () => {
  const { events, endB } = scenario()
  const note = crypto.randomUUID(), question = crypto.randomUUID()
  const material = {
    id: note, parentId: b, treeId: root, sessionId: 'session', kind: 'markdown', question: '笔记',
    content: '第一次保存', revision: 1, anchor: null, branchKind: 'card',
  }
  const add = (type, data, ignorable) => events.push({ type, data, seq: events.length, ignorable }) - 1
  add(MATERIAL_RECORD, material, true)
  add(MATERIAL_RECORD, { ...material, content: '更正后的笔记', revision: 2 }, true)
  add('turn/start', { turn: 5, parentSeq: endB, requestId: 'material-question', metadata: {
    studyTree: { id: question, material: { id: note, revision: 1 }, anchor },
  } })
  add('user/message', { source: { kind: 'user', rpcId: 'material-question' }, content: [
    { type: 'text', text: materialContext(material) + '> 这一句\n\n这个推导对吗？' },
  ] })
  add('turn/end', { turn: 5, reason: { kind: 'completed' } })
  add('turn/start', { turn: 6, parentSeq: endB })
  add('turn/end', { turn: 6, reason: { kind: 'completed' } })
  const log = new TreeLog('session')
  for (const event of events) log.append(event)
  assert.equal(log.nodes.get(note).content, '更正后的笔记')
  assert.deepEqual(log.material(log.nodes.get(question).material), material)
  assert.equal(log.nodes.get(question).question, '这个推导对吗？')
  const path = pathTo([...log.nodes.values()], question)
  assert.deepEqual(path.map(node => node.id), [root, b, note, question])
  assert.deepEqual(path[1].activeTurns, [2])
  assert.deepEqual(log.nodes.get(b).activeTurns, [2, 6])
})

test('带明确父边界的宿主续轮归原卡，历史子节点保持当时继承的原生轮次', () => {
  const { events, endB } = scenario()
  const log = new TreeLog('session')
  for (const e of events) log.append(e)
  const add = (type, data) => { const e = { type, data, seq: events.length, time: 1000 }; events.push(e); log.append(e); return e.seq }
  const follow = add('turn/start', { turn: 5, parentSeq: endB })
  add('user/message', { source: { kind: 'user-question-reply', callId: 'question' }, content: [] })
  add('assistant/message', { turn: 5, step: 0, message: { content: [{ type: 'text', text: '继续回答 B' }] } })
  const continuedEnd = add('turn/end', { turn: 5, reason: { kind: 'completed' } })
  assert.equal(log.nodes.size, 4)
  assert.equal(log.nodes.get(b).boundarySeq, continuedEnd)
  assert.deepEqual(log.nodes.get(b).activeTurns, [2, 5])
  assert.deepEqual(pathTo([...log.nodes.values()], d)[1].activeTurns, [2])
  const e = crypto.randomUUID()
  add('turn/start', { turn: 6, parentSeq: continuedEnd, requestId: 'next', metadata: { studyTree: { id: e } } })
  add('user/message', { source: { kind: 'user', rpcId: 'next' }, content: [{ type: 'text', text: 'E' }] })
  assert.deepEqual(pathTo([...log.nodes.values()], e)[1].activeTurns, [2, 5])
  assert.equal(readTurn(events.map(event => ({ event })), undefined, follow).answer, '继续回答 B')
})
