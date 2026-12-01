import React, { useId, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Files, SquarePen, X } from 'lucide-react'
import type { ExportMode, ExportScope } from './exportMarkdown'

const options = [
  { mode: 'original', label: '原文', icon: BookOpen },
  { mode: 'notes', label: '我的笔记', icon: SquarePen },
  { mode: 'both', label: '原文和笔记', icon: Files },
] as const

export function ExportDialog({ scope, generate, onClose }: {
  scope: ExportScope
  generate: (mode: ExportMode) => Promise<string>
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  async function download(mode: ExportMode, label: string) {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const markdown = await generate(mode)
      if (!dialog.current?.open) return
      const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = '学习树-' + (scope === 'tree' ? '整树' : '当前路径') + (mode === 'original' ? '' : '-' + label) + '.md'
        link.click()
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      onClose()
    } catch (err) {
      if (!dialog.current?.open) return
      setError(err instanceof Error ? err.message : String(err))
      setPending(false)
    }
  }

  return <dialog ref={dialog} className="st-material-dialog st-export-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="st-material-history">
      <header>
        <h2 id={title}>{scope === 'tree' ? '导出整棵树' : '导出当前路径'}</h2>
        <button type="button" aria-label="关闭导出" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="st-export-options" role="group" aria-label="Markdown 导出内容" aria-busy={pending}>
        {options.map(({ mode, label, icon: Icon }) =>
          <button key={mode} type="button" disabled={pending} onClick={() => void download(mode, label)}>
            <Icon size={16} aria-hidden />{label}
          </button>)}
      </div>
      <p role="status">{pending ? '正在读取卡片内容…' : '没有笔记的卡片将导出原文。'}</p>
      {error && <p role="alert">导出失败。{error}</p>}
    </div>
  </dialog>
}
