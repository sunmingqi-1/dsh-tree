import assert from 'node:assert/strict'
import test from 'node:test'
import { exportMarkdown } from '../src/client/exportMarkdown.ts'

const cards = [
  { node: { id: 'a', question: '根问题' }, original: '第一份原文', note: '我的批注' },
  { node: { id: 'b', parentId: 'a', question: '追问', anchor: { text: '第一行\r\n第二行' } }, original: '第二份原文' },
  { node: { id: 'c', parentId: 'a', question: '空笔记' }, original: '第三份原文', note: '  \n' },
]

test('导出原文、笔记和两者时逐卡选择内容，缺失和空白笔记都回退到原文', async () => {
  const study = { readExport: () => cards }
  const original = await exportMarkdown(study, 'b', 'tree', 'original')
  assert.match(original, /第一份原文/)
  assert.doesNotMatch(original, /我的批注/)
  const notes = await exportMarkdown(study, 'b', 'tree', 'notes')
  assert.match(notes, /我的批注/)
  assert.doesNotMatch(notes, /第一份原文/)
  const both = await exportMarkdown(study, 'b', 'tree', 'both')
  assert.match(both, /### 原文\n\n第一份原文\n\n### 我的笔记\n\n我的批注/)
  for (const md of [original, notes, both]) {
    assert.equal(md.match(/第二份原文/g)?.length, 1)
    assert.equal(md.match(/第三份原文/g)?.length, 1)
    assert.match(md, /路径：根问题 → 追问\n\n> 第一行\n> 第二行/)
  }
})

test('路径导出保留 Markdown 与含反引号的代码卡片，每种模式只输出一份', async () => {
  const study = { readExport: () => [
    { node: { id: 'a', question: '资料', kind: 'markdown', content: '- 学习要点' } },
    { node: { id: 'b', parentId: 'a', question: '示例', kind: 'code', language: 'js', content: 'const fence = "```"' } },
  ] }
  for (const mode of ['original', 'notes', 'both']) {
    assert.equal(await exportMarkdown(study, 'b', 'path', mode),
      '## 资料\n\n- 学习要点\n\n---\n\n## 示例\n\n````js\nconst fence = "```"\n````')
  }
})

test('历史未就绪时等待所选范围，读取失败时拒绝生成文件内容', async () => {
  let resolveHistory
  const history = new Promise(resolve => { resolveHistory = resolve })
  const study = { readExport(scope, id, mode) {
    assert.deepEqual([scope, id, mode], ['path', 'a', 'notes'])
    return history
  } }
  const output = exportMarkdown(study, 'a', 'path', 'notes')
  let finished = false
  output.then(() => { finished = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(finished, false)
  resolveHistory([cards[0]])
  assert.equal(await output, '## 根问题\n\n我的批注')
  await assert.rejects(exportMarkdown({ readExport: async () => { throw new Error('历史读取失败') } }, 'a', 'tree', 'both'), /历史读取失败/)
})
