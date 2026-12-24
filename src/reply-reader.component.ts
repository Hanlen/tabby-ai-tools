import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, ViewChild } from '@angular/core'
import { PlatformService } from 'tabby-core'
import { getLanguage, onLanguageChange, textDirection, translate } from './i18n'
import { fitReader, initialReader, ReaderFrame, ReaderSpace, resizeReader, wideReader } from './reply-reader-layout'
import { isolateSidebarKeyboard } from './sidebar-keyboard'

@Component({
  selector: 'tabby-reply-reader',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: require('./reply-reader.component.pug'),
  styles: [require('./reply-reader.component.css')],
})
export class ReplyReaderComponent implements AfterViewInit, OnDestroy {
  // The owning sidebar supplies only a text snapshot and UI actions.
  text = ''
  close!: () => void
  locate!: () => boolean
  readonly t = translate
  readonly language = getLanguage
  readonly direction = textDirection
  readonly sizes = [13, 14, 16]
  size = 1
  wide = false
  collapsed = false
  outline = false
  chapters: string[] = []
  title = ''
  notice = ''
  @ViewChild('frame') private frame!: ElementRef<HTMLElement>
  @ViewChild('body') private body!: ElementRef<HTMLElement>
  @ViewChild('paper') private paper!: ElementRef<HTMLElement>
  @ViewChild('fold') private fold!: ElementRef<HTMLButtonElement>
  private normal?: ReaderFrame
  private displayed!: ReaderFrame
  private savedTop = 0
  private observer?: ResizeObserver
  private stopIsolation?: () => void
  private stopDrag?: () => void
  private timer?: ReturnType<typeof setTimeout>
  private readonly stopLanguage = onLanguageChange(() => this.changes.markForCheck())

  constructor (
    private host: ElementRef<HTMLElement>,
    private changes: ChangeDetectorRef,
    private platform: PlatformService,
    private zone: NgZone,
  ) {}

  ngAfterViewInit (): void {
    this.stopIsolation = isolateSidebarKeyboard(this.host.nativeElement)
    this.layout()
    this.body.nativeElement.focus({ preventScroll: true })
    this.zone.runOutsideAngular(() => {
      // Markdown renders on its next animation frame, after Angular sanitization.
      this.observer = new ResizeObserver(() => {
        if (!this.observer) return
        if (this.collapsed) { this.layout(); return }
        const headings = this.headings()
        const chapters = headings.map(h => h.textContent?.trim() || '')
        if (chapters.length !== this.chapters.length || chapters.some((name, i) => name !== this.chapters[i])) {
          // Create the outline button inside Angular so its clicks also
          // trigger change detection after an out-of-zone resize callback.
          this.zone.run(() => {
            this.chapters = chapters
            this.changes.markForCheck()
          })
        }
        this.layout()
      })
      this.observer.observe(this.host.nativeElement)
      this.observer.observe(this.paper.nativeElement)
    })
  }

  private headings (): HTMLElement[] {
    return Array.from(this.paper.nativeElement.querySelectorAll<HTMLElement>('h1, h2, h3'))
  }

  jump (index: number): void {
    const heading = this.headings()[index]
    if (!heading) return
    const body = this.body.nativeElement
    if (this.displayed.width <= 480) this.outline = false
    body.scrollTop += heading.getBoundingClientRect().top - body.getBoundingClientRect().top - 14
    body.focus({ preventScroll: true })
  }

  private space (): ReaderSpace {
    return { width: this.host.nativeElement.clientWidth, height: this.host.nativeElement.clientHeight }
  }

  private layout (): void {
    const space = this.space()
    if (!space.width || !space.height) return
    let rect = this.normal || initialReader(space, this.paper.nativeElement.offsetHeight + 80, this.text.length < 160)
    if (this.wide) rect = wideReader(space, rect)
    if (this.collapsed) rect = this.displayed
    this.displayed = fitReader(space, rect, this.collapsed)
    const { x, y, width, height } = this.displayed
    Object.assign(this.frame.nativeElement.style, {
      left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px',
    })
  }

  toggleWide (): void {
    if (!this.wide) this.normal = this.displayed
    this.wide = !this.wide
    this.layout()
  }

  collapse (focus = true): void {
    this.title = this.chapters[0] || this.text.trim().split('\n', 1)[0].slice(0, 80)
    this.savedTop = this.body.nativeElement.scrollTop
    this.collapsed = true
    this.layout()
    if (focus) this.fold.nativeElement.focus({ preventScroll: true })
  }

  reveal (): void {
    if (this.collapsed) {
      this.collapsed = false
      this.changes.detectChanges()
      this.layout()
      this.body.nativeElement.scrollTop = this.savedTop
    }
    this.body.nativeElement.focus({ preventScroll: true })
  }

  escape (event: KeyboardEvent): void {
    if (event.isComposing || this.collapsed) return
    event.preventDefault()
    if (this.outline && this.displayed.width <= 480) {
      this.outline = false
      this.body.nativeElement.focus({ preventScroll: true })
    } else this.collapse()
  }

  private adjust (start: ReaderFrame, resize: boolean, dx: number, dy: number): void {
    const space = this.space()
    this.normal = resize ? resizeReader(space, start, dx, dy) :
      fitReader(space, { ...start, x: start.x + dx, y: start.y + dy })
    this.layout()
  }

  startDrag (event: PointerEvent, resize = false): void {
    if (this.wide || this.collapsed || this.stopDrag || event.button !== 0) return
    const handle = event.currentTarget as HTMLElement
    const start = this.displayed
    handle.setPointerCapture(event.pointerId)
    handle.focus({ preventScroll: true })
    event.preventDefault()
    this.zone.runOutsideAngular(() => {
      const move = (e: PointerEvent): void => {
        if (e.pointerId === event.pointerId) this.adjust(start, resize, e.clientX - event.clientX, e.clientY - event.clientY)
      }
      const stop = (e?: PointerEvent): void => {
        if (e && e.pointerId !== event.pointerId) return
        handle.removeEventListener('pointermove', move)
        handle.removeEventListener('pointerup', stop)
        handle.removeEventListener('pointercancel', stop)
        handle.removeEventListener('lostpointercapture', stop)
        if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId)
        this.stopDrag = undefined
      }
      this.stopDrag = stop
      handle.addEventListener('pointermove', move)
      handle.addEventListener('pointerup', stop)
      handle.addEventListener('pointercancel', stop)
      handle.addEventListener('lostpointercapture', stop)
    })
  }

  adjustKey (event: KeyboardEvent, resize = false): void {
    if (this.wide || this.collapsed) return
    const dx = event.key === 'ArrowLeft' ? -10 : event.key === 'ArrowRight' ? 10 : 0
    const dy = event.key === 'ArrowUp' ? -10 : event.key === 'ArrowDown' ? 10 : 0
    if (!dx && !dy) return
    event.preventDefault()
    this.adjust(this.displayed, resize, dx, dy)
  }

  showSource (): void {
    if (!this.locate()) {
      this.flash('当前会话中找不到原回复')
      return
    }
    // Leave the original message visible even if the reader was over the panel.
    this.collapse(false)
  }

  copy (): void {
    try {
      this.platform.setClipboard({ text: this.text })
      this.flash('已复制')
    } catch { this.flash('复制失败') }
  }

  private flash (message: string): void {
    if (this.timer) clearTimeout(this.timer)
    this.notice = message
    this.timer = setTimeout(() => {
      this.notice = ''
      this.changes.markForCheck()
    }, 2000)
  }

  ngOnDestroy (): void {
    this.stopDrag?.()
    this.stopIsolation?.()
    this.stopLanguage()
    this.observer?.disconnect()
    this.observer = undefined
    if (this.timer) clearTimeout(this.timer)
  }
}
