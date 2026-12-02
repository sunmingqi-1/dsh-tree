import { materialMarkdown } from '../material.js'
import type { Study } from './study'

export type ExportScope = 'path' | 'tree'
export type ExportMode = 'original' | 'notes' | 'both'

export async function exportMarkdown(study: Pick<Study, 'readExport'>, activeId: string, scope: ExportScope, mode: ExportMode) {
  const cards = await study.readExport(scope, activeId, mode)
  const paths = new Map<string, string>()
  return cards.map(({ node, original, note }) => {
    const heading = node.question.replace(/[\r\n]+/g, ' ')
    const parts = ['## ' + heading]
    if (scope === 'tree') {
      const parentPath = node.parentId && paths.get(node.parentId)
      const path = parentPath ? parentPath + ' → ' + heading : heading
      paths.set(node.id, path)
      parts.push('路径：' + path)
    }
    if (node.anchor) parts.push('> ' + node.anchor.text.replace(/\r?\n/g, '\n> '))

    if (node.kind) parts.push(materialMarkdown(node))
    else if (mode === 'original' || !note?.trim()) parts.push(original)
    else if (mode === 'notes') parts.push(note)
    else parts.push('### 原文', original, '### 我的笔记', note)

    return parts.join('\n\n')
  }).join('\n\n---\n\n')
}
