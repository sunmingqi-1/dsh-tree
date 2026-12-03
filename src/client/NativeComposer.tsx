import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useStudy } from './WorkspaceTree'
import { controlSeat, mirrorNativeControl } from './nativeControls'

const composerBar = 'conversation.composer.bar'
const sharedSeat = (name: string) => 'studyTree.shared.' + name
const sharedId = 'dsh-study-tree.shared-composer'

export function installSharedComposer(ctx, study) {
  return ctx.slots.inject(composerBar, () => {
    function SharedBar({ renderSlot, sessionId, ...props }) {
      useStudy(study)
      const drafts = study.composers
      useSyncExternalStore(drafts.subscribe, drafts.getSnapshot)
      const home = useRef<HTMLDivElement>(null)
      const canvas = study.enabled && sessionId === study.ctx.uiSession.adapter.current.getSnapshot().key
      useLayoutEffect(() => {
        if (!canvas) return
        drafts.home = home.current
        drafts.emit()
        return () => { drafts.home = null; drafts.emit() }
      }, [canvas, drafts])
      if (!canvas) {
        const blocked = study.creating && (props.variant === 'hero' || study.pendingSession === sessionId)
          && (!study.rootReady || study.pendingSession !== sessionId)
        return <>{blocked && study.error && <div role="alert">{study.error}</div>}
          {renderSlot(sharedSeat(composerBar), { ...props, disabled: props.disabled || blocked })}</>
      }
      const card = [...drafts.seats.values()].find(request => request.parent.id === study.active && request.kind === 'card')
      return <><div ref={home} />{card && <button className="st-shared-input-switch" onClick={() => {
        drafts.readerNode = drafts.readerNode === study.active ? null : study.active
        drafts.emit()
      }}>{drafts.readerNode === study.active ? '移回卡片输入' : '在右侧输入'}</button>}</>
    }
    const stop = ctx.slots.register({ name: composerBar, id: sharedId, priority: -100,
      children: { [sharedSeat(composerBar)]: { kind: 'single', scope: 'session-maybe' } },
    }, SharedBar)
    const unmirror = mirrorNativeControl(ctx, composerBar, entry => entry.component === SharedBar, undefined, sharedSeat)
    return () => { unmirror(); stop() }
  })
}

export function NativeComposerSeat({ study, parent, kind = 'card', anchor = null, focus = false }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!ref.current || !parent) return
    const seat = ref.current
    const request = { key: crypto.randomUUID(), parent, kind, anchor, focus }
    study.composers.seats.set(seat, request)
    study.composers.emit()
    return () => { study.composers.seats.delete(seat); study.composers.emit() }
  }, [study, parent?.id, parent?.endSeq, kind, anchor?.start, anchor?.text, anchor?.revision, focus])
  return <div ref={ref} className={'st-native-composer nodrag nopan nowheel ' + (kind === 'quote' ? 'simplified' : '')} data-study-composer={kind} />
}

function NativeComposerPortal({ study, seat, request, SessionProvider, renderSlot }) {
  const [reference, setReference] = useState(null), [error, setError] = useState('')
  const [host] = useState(() => document.createElement('div'))
  useLayoutEffect(() => {
    if (request.kind !== 'card' || !request.parent.kind) return
    const card = seat.closest('.st-card')
    if (!card) return
    // Native InputBar focuses itself when its async Session binding arrives.
    // Keep typing in the source until the user explicitly enters the composer.
    const events = new AbortController()
    const stop = () => events.abort()
    const options = { capture: true, signal: events.signal }
    host.addEventListener('pointerdown', stop, options)
    document.addEventListener('keydown', event => { if (event.key === 'Tab') stop() }, options)
    host.addEventListener('focusin', event => {
      const previous = event.relatedTarget
      if (previous instanceof HTMLElement && card.contains(previous) && previous.matches('.cm-content'))
        queueMicrotask(() => {
          if (previous.isConnected && host.contains(document.activeElement)) previous.focus({ preventScroll: true })
        })
    }, options)
    return stop
  }, [host, seat, request])
  useLayoutEffect(() => {
    seat.appendChild(host)
    // DSH focuses its editor on mount. Only an actual editing gesture should
    // trade reading space for the toolbar; keep that same editor and caret.
    const edit = () => { host.dataset.studyEditing = '' }
    const leave = (event: FocusEvent) => {
      if (!host.contains(event.relatedTarget as Node | null)) delete host.dataset.studyEditing
    }
    host.addEventListener('click', edit)
    host.addEventListener('keydown', edit, true)
    host.addEventListener('compositionstart', edit)
    host.addEventListener('focusout', leave)
    return () => {
      host.removeEventListener('click', edit)
      host.removeEventListener('keydown', edit, true)
      host.removeEventListener('compositionstart', edit)
      host.removeEventListener('focusout', leave)
      delete host.dataset.studyEditing
      host.remove()
    }
  }, [seat, host])
  useLayoutEffect(() => study.composers.mount(request, setReference, setError), [study, request])
  useEffect(() => {
    if (!reference || !request.focus) return
    const timer = requestAnimationFrame(() => host.querySelector<HTMLElement>('[data-composer-input]')?.focus())
    return () => cancelAnimationFrame(timer)
  }, [reference, host, request.focus])
  return createPortal(reference ? <SessionProvider session={reference}>
    {renderSlot(controlSeat(composerBar), { variant: 'composer', occurrence: 'embedded',
      placeholder: request.kind === 'quote' ? '围绕选中文字继续提问…'
        : request.parent.kind === 'code' ? '结合这段代码提问…' : request.parent.kind === 'codemap' ? '结合这张调用图提问…' : request.parent.kind === 'markdown' ? '结合这篇笔记提问…' : '继续提问…',
      studySimplified: request.kind === 'quote', studyAnchor: request.anchor })}
  </SessionProvider> : <div className="st-native-preparing" role={error ? 'alert' : 'status'}>{error || '正在准备输入框…'}</div>, host)
}

export function installBranchComposer(ctx) {
  return mirrorNativeControl(ctx, composerBar, entry => entry.options.priority === -100 && entry.options.id === sharedId)
}

export function NativeComposerBridge({ study, sessionId, SessionProvider, renderSlot }) {
  useStudy(study)
  const drafts = study.composers
  useSyncExternalStore(drafts.subscribe, drafts.getSnapshot)
  if (!study.enabled || study.ctx.uiSession.adapter.current.getSnapshot().key !== sessionId) return null
  const seats = [...drafts.seats]
  const target = seats.find(([, request]) => request.kind === 'quote') ||
    seats.find(([, request]) => request.parent.id === study.active)
  if (!target) return null
  const [card, request] = target
  const seat = request.kind === 'card' && drafts.readerVisible && drafts.readerNode === study.active && drafts.home || card
  return <NativeComposerPortal key={request.key} {...{ study, seat, request, SessionProvider, renderSlot }} />
}
