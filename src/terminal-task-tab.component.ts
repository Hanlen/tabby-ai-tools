import { ChangeDetectorRef, Component, ElementRef, Injector, Input, NgZone, OnInit, ViewChild } from '@angular/core'
import { BaseTabComponent } from 'tabby-core'
import { BehaviorSubject, Subscription } from 'rxjs'
import { translate } from './i18n'
import type { TaskScreen } from './terminal-task-views'

@Component({
  selector: 'tabby-ai-task-tab',
  template: require('./terminal-task-tab.component.pug'),
  styles: [require('./terminal-task-tab.component.css')],
})
export class TerminalTaskTabComponent extends BaseTabComponent implements OnInit {
  @Input() taskScreen!: BehaviorSubject<TaskScreen>
  @ViewChild('console') output?: ElementRef<HTMLElement>
  readonly t = translate
  frame!: TaskScreen
  elapsed = ''
  private subscription?: Subscription

  constructor (injector: Injector, private detector: ChangeDetectorRef, private zone: NgZone) {
    super(injector)
  }

  ngOnInit (): void {
    this.subscription = this.taskScreen.subscribe(frame => this.zone.run(() => {
      const element = this.output?.nativeElement
      const follow = !element || frame.startedAt !== this.frame?.startedAt ||
        element.scrollHeight - element.scrollTop - element.clientHeight < 32
      if (this.frame?.title !== frame.title) this.setTitle('tmux · ' + frame.title)
      this.frame = frame
      const seconds = Math.max(0, Math.floor((Date.now() - frame.startedAt) / 1000))
      this.elapsed = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
      if (element) {
        this.detector.detectChanges()
        if (follow) element.scrollTop = element.scrollHeight
      }
    }))
  }

  ngAfterViewInit (): void {
    const element = this.output?.nativeElement
    if (element) element.scrollTop = element.scrollHeight
  }

  ngOnDestroy (): void {
    this.subscription?.unsubscribe()
    super.ngOnDestroy()
  }
}
