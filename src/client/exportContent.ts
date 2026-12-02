import { pathTo, readTurn, type CanvasNode, type Turn } from './tree'
import type { ExportScope } from './exportMarkdown'

export interface ExportCard { node: CanvasNode; original: string; note?: string }

export function exportNodes(nodes: CanvasNode[], activeId: string, scope: ExportScope) {
  const active = nodes.find(n => n.id === activeId)
  if (!active) throw new Error('选中的卡片已不可用，请重新选择')
  const tree = nodes.filter(n => n.treeId === active.treeId)
  if (scope === 'path') {
    const path = pathTo(tree, activeId)
    if (path[0]?.id !== active.treeId) throw new Error('无法读取完整的卡片路径')
    return path
  }

  const children = new Map<string | null, CanvasNode[]>()
  for (const n of tree) {
    const siblings = children.get(n.parentId)
    if (siblings) siblings.push(n)
    else children.set(n.parentId, [n])
  }
  const root = tree.find(n => n.id === active.treeId && !n.parentId)
  if (!root) throw new Error('无法读取学习树的根节点')
  const ordered: CanvasNode[] = [], pending = [root]
  while (pending.length) {
    const node = pending.pop()!
    ordered.push(node)
    const descendants = children.get(node.id) ?? []
    for (let i = descendants.length - 1; i >= 0; i--) pending.push(descendants[i])
  }
  if (ordered.length !== tree.length) throw new Error('无法读取学习树的全部分支')
  return ordered
}

function incomplete(node: Turn) {
  const why = node.status === 'sending' || node.status === 'preparing'
    ? '仍在生成，请等回答结束后再导出'
    : '的完整回答无法读取，请刷新后重试'
  return new Error('卡片「' + node.question + '」' + why)
}

function exportAnswer(entries, node: Turn) {
  const starts = new Map<number | undefined, number | undefined>(node.continuations?.map(part => [part.turn, part.startSeq]))
  starts.set(node.turn, node.startSeq)
  const answers: string[] = []
  let reason: ReturnType<typeof readTurn>['reason']
  // A child can have branched from this card before a later continuation.
  for (const turn of node.activeTurns ?? [node.turn]) {
    if (!starts.has(turn)) throw incomplete(node)
    const requestId = turn === node.turn ? node.requestId ?? undefined : undefined
    const result = readTurn(entries, requestId, starts.get(turn))
    if (result.endSeq == null) throw incomplete(node)
    if (result.answer) answers.push(result.answer)
    reason = result.reason
  }
  if (answers.length) return answers.join('\n\n')
  if (reason?.kind === 'completed') return '本轮没有文本回复'
  if (reason?.kind === 'aborted') return '已停止'
  return reason?.error?.message || reason?.message || node.error || '生成失败'
}

// The viewport only observes visible cards. Export has its own short-lived
// references, paging each required session once (including legacy forks).
export async function loadExportAnswers(sessions, cards: ExportCard[], notesOnly: boolean) {
  const groups = new Map<string, { card: ExportCard; node: Turn }[]>()
  for (const card of cards) {
    const { node } = card
    if (node.kind || (notesOnly && card.note)) continue
    // Legacy submissions could fail before any turn was recorded.
    if (node.status === 'failed' && node.endSeq == null) {
      card.original = node.error || '生成失败'
      continue
    }
    if (!node.sessionId || (!node.requestId && node.startSeq == null)) throw incomplete(node)
    const group = groups.get(node.sessionId) ?? []
    group.push({ card, node })
    groups.set(node.sessionId, group)
  }
  for (const [id, group] of groups) {
    await sessions.using(id, { source: 'studyTree.export' }, async ref => {
      const { session, eventSource } = await ref.ready
      const firstSeq = group.reduce((seq, { node }) => Math.min(seq, node.startSeq ?? 0), Infinity)
      await session.loadThrough(firstSeq)
      // If an ordinary history-page request already owns the loader,
      // loadThrough returns immediately. Join that request before retrying.
      let window = eventSource.getSnapshot()
      if (window.hasMore && (window.entries[0]?.event.seq ?? Infinity) > firstSeq) {
        await session.loadOlder()
        await session.loadThrough(firstSeq)
        window = eventSource.getSnapshot()
        if (window.hasMore && (window.entries[0]?.event.seq ?? Infinity) > firstSeq)
          throw new Error('未能载入完整的会话历史，请重试')
      }
      for (const { card, node } of group) card.original = exportAnswer(window.entries, node)
    })
  }
}
