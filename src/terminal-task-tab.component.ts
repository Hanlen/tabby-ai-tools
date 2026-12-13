import { ApplicationRef, ComponentFactoryResolver, ChangeDetectorRef, Component, ElementRef, Injector, Input, NgZone, OnInit, ViewChild } from '@angular/core'
import { AppService, BaseTabComponent } from 'tabby-core'
import { BehaviorSubject, Subscription } from 'rxjs'
import { translate } from './i18n'
import { mountTaskDivider } from './terminal-task-divider'
import type { TaskScreen } from './terminal-task-views'

@Component({
  selector: 'tabby-ai-task-tab',
  template: '<tabby-ai-task-screen [taskScreen]="taskScreen" [dismiss]="dismiss"></tabby-ai-task-screen>',
  styles: [':host { display: flex; height: 100%; width: 100% }'],
})
export class TerminalTaskTabComponent extends BaseTabComponent implements OnInit {
  @Input() taskScreen!: BehaviorSubject<TaskScreen>
  readonly dismiss = () => {
    if (this.appService.tabs.includes(this)) void this.appService.closeTab(this, true)
    else this.destroy()
  }

  constructor (injector: Injector, private appService: AppService) { super(injector) }

  ngOnInit (): void {
    this.setTitle('tmux · ' + this.taskScreen.value.title)
  }
}

@Component({
  selector: 'tabby-ai-task-screen',
  template: require('./terminal-task-tab.component.pug'),
  styles: [require('./terminal-task-tab.component.css')],
})
export class TerminalTaskScreenComponent implements OnInit {
  @Input() taskScreen!: BehaviorSubject<TaskScreen>
  @Input() dismiss!: () => void
  inline = false
  @ViewChild('console') output?: ElementRef<HTMLElement>
  readonly t = translate
  frame!: TaskScreen
  elapsed = ''
  private subscription?: Subscription

  constructor (private detector: ChangeDetectorRef, private zone: NgZone) {}

  ngOnInit (): void {
    this.subscription = this.taskScreen.subscribe(frame => this.zone.run(() => {
      const element = this.output?.nativeElement
      const enterScreen = frame.fullScreen && (!this.frame?.fullScreen || frame.startedAt !== this.frame.startedAt)
      const follow = !element || frame.startedAt !== this.frame?.startedAt ||
        element.scrollHeight - element.scrollTop - element.clientHeight < 32
      this.frame = frame
      const seconds = Math.max(0, Math.floor((Date.now() - frame.startedAt) / 1000))
      this.elapsed = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
      if (element) {
        this.detector.detectChanges()
        if (enterScreen) element.scrollTop = element.querySelector<HTMLElement>('.current')?.offsetTop || 0
        else if (!frame.fullScreen && follow) element.scrollTop = element.scrollHeight
      }
    }))
  }

  ngAfterViewInit (): void {
    const element = this.output?.nativeElement
    if (element && !this.frame.fullScreen) element.scrollTop = element.scrollHeight
  }

  ngOnDestroy (): void {
    this.subscription?.unsubscribe()
  }
}

// A sibling lets xterm resize its viewport and keeps the real shell usable.
// Never write display data or a detach sequence into the user's PTY.
export function mountTaskScreen (injector: Injector, tab: BaseTabComponent, screen: BehaviorSubject<TaskScreen>, dismiss: () => void): () => void {
  const roots: Node[] = (tab.hostView as any)?.rootNodes || []
  const content = roots.map(root => (root as Element).querySelector?.(':scope > .content')).find(node => !!node)
  if (!content) throw new Error('Terminal pane is unavailable')
  const panel = injector.get(ComponentFactoryResolver).resolveComponentFactory(TerminalTaskScreenComponent).create(injector)
  panel.instance.taskScreen = screen
  panel.instance.inline = true
  panel.instance.dismiss = () => {
    dismiss()
    content.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus()
  }
  const host: HTMLElement = panel.location.nativeElement
  host.classList.add('inline')
  injector.get(ApplicationRef).attachView(panel.hostView)
  content.before(host)
  panel.changeDetectorRef.detectChanges()
  const divider = host.querySelector<HTMLElement>('.task-divider')!
  const unmount = injector.get(NgZone).runOutsideAngular(() => mountTaskDivider(host, content, divider))
  return () => { unmount(); panel.destroy(); host.remove() }
}
