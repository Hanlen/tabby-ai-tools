import { Inject, NgModule, OnDestroy } from '@angular/core'
import { CommonModule, DOCUMENT } from '@angular/common'
import { FormsModule } from '@angular/forms'
import { combineLatest, Subscription } from 'rxjs'
import { pluginAgentsPath, readPluginRules } from './plugin-agents'
import TabbyCoreModule, { ConfigProvider, PlatformService, ToolbarButtonProvider } from 'tabby-core'
import { SettingsTabProvider } from 'tabby-settings'
import { CodexConfigProvider } from './config'
import { CodexService } from './codex.service'
import { CodexRuntimeService } from './codex-runtime.service'
import { CodexPanelComponent } from './codex-panel.component'
import { AgentConversationNavigationComponent } from './agent-conversation-navigation'
import { MarkdownComponent } from './markdown.component'
import { ReplyReaderComponent } from './reply-reader.component'
import { CodexToolbarButtonProvider } from './button'
import { CodexSettingsComponent, CodexSettingsTabProvider } from './settings'
import { CodexTerminalOutputService } from './terminal-output.service'
import { CodexSidebarService } from './sidebar.service'
import { TerminalTaskScreenComponent, TerminalTaskTabComponent } from './terminal-task-tab.component'
import { TabbyTabToolsService } from './tab-tools'
import { AgentBackendFactory } from './agent-backend.service'
import { AgentSecretsService } from './agent-secrets.service'
import { TaskMemoryService } from './task-memory.service'
import { TabbyCapabilitiesService } from './tabby-capabilities.service'
import { ScheduledTasksService } from './scheduled-tasks.service'
import { AgentI18nService } from './i18n.service'
import { AttachmentTransferService } from './attachment-transfer.service'
import { McpService } from './mcp.service'
import { McpSettingsComponent } from './mcp-settings.component'
import { WorkBuddyLoginService } from './workbuddy-login.service'

@NgModule({
  imports: [CommonModule, FormsModule, TabbyCoreModule],
  declarations: [TerminalTaskScreenComponent, TerminalTaskTabComponent, CodexPanelComponent, CodexSettingsComponent, MarkdownComponent, ReplyReaderComponent, AgentConversationNavigationComponent, McpSettingsComponent],
  entryComponents: [TerminalTaskScreenComponent, TerminalTaskTabComponent, CodexPanelComponent, CodexSettingsComponent, ReplyReaderComponent],
  providers: [
    WorkBuddyLoginService,
    McpService,
    AttachmentTransferService,
    AgentI18nService,
    CodexService,
    AgentBackendFactory,
    AgentSecretsService,
    TaskMemoryService,
    ScheduledTasksService,
    CodexRuntimeService,
    CodexTerminalOutputService,
    TabbyTabToolsService,
    TabbyCapabilitiesService,
    CodexSidebarService,
    { provide: ConfigProvider, useClass: CodexConfigProvider, multi: true },
    { provide: ToolbarButtonProvider, useClass: CodexToolbarButtonProvider, multi: true },
    { provide: SettingsTabProvider, useClass: CodexSettingsTabProvider, multi: true },
  ],
})
export default class CodexAgentModule implements OnDestroy {
  private readonly robotStyle: HTMLStyleElement
  private readonly scheduleStatus: Subscription

  constructor (runtime: CodexRuntimeService, schedules: ScheduledTasksService, i18n: AgentI18nService, mcp: McpService, @Inject(DOCUMENT) private document: Document, platform: PlatformService) {
    // Best effort at startup. The editor and task dispatch surface file errors.
    void readPluginRules(pluginAgentsPath(platform.getConfigPath())).catch(() => undefined)
    this.robotStyle = document.createElement('style')
    this.robotStyle.textContent = require('./robot-icon.css')
    document.head.appendChild(this.robotStyle)
    this.scheduleStatus = combineLatest([schedules.running$, schedules.approvals$]).subscribe(([running, approval]) => {
      document.documentElement.classList.toggle('tabby-ai-schedule-running', running && !approval)
    })
    i18n.start()
    runtime.start()
    schedules.start()
    void mcp.start()
  }

  ngOnDestroy (): void {
    this.scheduleStatus.unsubscribe()
    this.document.documentElement.classList.remove('tabby-ai-schedule-running')
    this.robotStyle.remove()
  }
}
