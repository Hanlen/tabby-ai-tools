import { Injectable } from '@angular/core'
import { AppService, BaseTabComponent, ProfilesService } from 'tabby-core'
import * as os from 'os'
import * as path from 'path'
import { translate } from './i18n'
import { resolveWorkBuddyExecutable } from './workbuddy-client'
import { workBuddyLoginTerminal } from './workbuddy-profile'

export function workBuddyLoginLaunch (executable: string, platform = process.platform, env = process.env): { command: string; args: string[] } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(executable)) return { command: executable, args: [] }
  // ConPTY needs a real executable for npm's batch shim. Pass only a literal path.
  const script = `& '${executable.replace(/'/g, "''")}'`
  return {
    command: path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  }
}

@Injectable()
export class WorkBuddyLoginService {
  private readonly tabs = new Map<string, BaseTabComponent>()

  constructor (private app: AppService, private profiles: ProfilesService) {}

  async open (configured = '', cwd = os.homedir(), current = () => true): Promise<void> {
    const executable = resolveWorkBuddyExecutable(configured, { cwd })
    const name = translate('WorkBuddy 登录终端')
    const params = this.tabs.has(executable) ? undefined : await this.profiles.newTabParametersForProfile({
      name,
      type: 'local',
      disableDynamicTitle: true,
      behaviorOnSessionEnd: 'close',
      options: { ...workBuddyLoginLaunch(executable), cwd, runAsAdministrator: false, pauseAfterExit: false, restoreFromPTYID: null, shellType: null, fsBase: null, homeDirArgs: [] },
    })
    if (!current()) return
    const existing = this.tabs.get(executable)
    if (existing) {
      this.app.selectTab(existing)
      return
    }
    if (!params) throw new Error('无法打开 WorkBuddy 登录终端')
    const tab = this.app.openNewTabRaw({
      ...params,
      inputs: { ...params.inputs, [workBuddyLoginTerminal]: true, getRecoveryToken: async () => null },
    })
    this.tabs.set(executable, tab)
    tab.destroyed$.subscribe(() => this.tabs.delete(executable))
  }
}
