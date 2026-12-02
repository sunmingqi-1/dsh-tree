import assert from 'node:assert/strict'
import { test } from 'node:test'
import { legacyTitleSource } from '../src/host/nodeTitles.js'

test('旧 fork 从自己的回合取模型和分叉前的父问题，不把祖先或后续问题的标题当作自己的', async () => {
  const events = []
  const append = (type, data) => events.push({ type, data, seq: events.length }) - 1
  const prompt = (rpcId, text, model) => {
    append('turn/start', { requestId: rpcId })
    const seq = append('user/message', { source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] })
    append('request/header', { header: { config: { provider: 'local', model } } })
    append('turn/end', {})
    return seq
  }
  const first = prompt('a', '什么是 Cordis 的 fiber？', 'ancestor-model')
  append('session/title', { source: { kind: 'provider' }, title: 'Fiber 概念', messageSeqs: [first] })
  const second = prompt('b', '还是不明白', 'child-model')
  const third = prompt('c', '另外一个问题', 'other-model')
  append('session/title', { source: { kind: 'provider' }, title: '另一个主题', messageSeqs: [third] })
  let closed = 0
  const persistence = { async open(id, mode) {
    assert.deepEqual([id, mode], ['fork', 'read'])
    return { read: (start, size) => ({ events: events.slice(start, start + size) }), close: () => { closed++ } }
  } }
  const fork = { sessionId: 'fork', requestId: 'b', parentId: 'a' }
  assert.deepEqual(await legacyTitleSource(persistence, fork), { route: { provider: 'local', model: 'child-model' },
    parent: { question: '什么是 Cordis 的 fiber？' }, nativeTitle: undefined })
  append('session/title', { source: { kind: 'provider' }, title: '本人首问标题', messageSeqs: [second] })
  assert.equal((await legacyTitleSource(persistence, { ...fork, parentId: null })).nativeTitle, '本人首问标题')
  assert.equal(closed, 2)
})

test('旧会话读取失败也释放历史句柄', async () => {
  let closed = 0
  const persistence = { open: async () => ({
    read() { throw new Error('读取失败') },
    close() { closed++ },
  }) }
  await assert.rejects(legacyTitleSource(persistence, { sessionId: 'old' }), /读取失败/)
  assert.equal(closed, 1)
})
