import { TASK_COMPLEXITIES, TaskComplexity } from './task-routing'

const states = ['pending', 'running', 'waiting', 'done', 'failed'] as const
type State = typeof states[number]
interface Step {
  id: string
  title: string
  check: string
  status: State
  evidence: string
  dependsOn: string[]
}
interface Report {
  revision: number
  complexity: TaskComplexity
  change: string
  steps: Step[]
}

export const TASK_PLAN_TOOL = {
  type: 'function', name: 'task_plan',
  description: 'Update the interactive sidebar plan only. For multi-step work send the full ordered plan before acting, then update after verification. Start revision at 1 for a new goal, increment by 1 per update. Keep IDs stable. The last step covers final delivery. Never include secrets or private reasoning. No execution, approvals or goal changes.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['revision', 'complexity', 'steps'],
    properties: {
      revision: { type: 'integer', minimum: 1 },
      complexity: { type: 'string', enum: [...TASK_COMPLEXITIES] },
      change: { type: 'string', description: 'Reason for removing or redefining steps.' },
      steps: {
        type: 'array', maxItems: 20, items: {
          type: 'object', additionalProperties: false, required: ['id', 'title', 'check', 'status'],
          properties: {
            id: { type: 'string' }, title: { type: 'string' },
            check: { type: 'string', description: 'Observable acceptance condition.' },
            status: { type: 'string', enum: [...states] },
            evidence: { type: 'string', description: 'Required for done (verified result), waiting or failed (reason).' },
            dependsOn: { type: 'array', items: { type: 'string' }, description: 'IDs of earlier prerequisites.' },
          },
        },
      },
    },
  },
}

function text (value: unknown, max: number, optional = false): string {
  if (optional && value === undefined) return ''
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim()) ||
    /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)) throw new Error('Use short, single-line task plan fields.')
  return value.trim()
}

function parseReport (args: any): Report {
  if (!Number.isSafeInteger(args?.revision) || args.revision < 1 || !TASK_COMPLEXITIES.includes(args.complexity) ||
      !Array.isArray(args.steps) || args.steps.length > 20 || (!args.steps.length && args.complexity !== 'simple')) {
    throw new Error('Expected revision, complexity and 1–20 steps (simple tasks may omit steps with []).')
  }
  const seen = new Map<string, Step>()
  for (const input of args.steps) {
    const id = text(input?.id, 48)
    if (seen.has(id) || !states.includes(input.status)) throw new Error('Use unique step IDs and valid statuses.')
    const dependsOn = input.dependsOn === undefined ? [] : input.dependsOn
    if (!Array.isArray(dependsOn) || dependsOn.length > seen.size || new Set(dependsOn).size !== dependsOn.length ||
        dependsOn.some(key => !seen.has(key) || (input.status === 'done' && seen.get(key)?.status !== 'done'))) {
      throw new Error('List prerequisites first and verify them before accepting dependent work.')
    }
    const evidence = text(input.evidence, 400, true)
    if (!evidence && ['done', 'waiting', 'failed'].includes(input.status)) throw new Error('Supply a verified result or blocking reason.')
    seen.set(id, { id, title: text(input.title, 120), check: text(input.check, 240), status: input.status, evidence, dependsOn: [...dependsOn] })
  }
  return { revision: args.revision, complexity: args.complexity, change: text(args.change, 240, true), steps: [...seen.values()] }
}

const labels = { pending: '待开始', running: '进行中', waiting: '等待中', done: '已完成', failed: '失败', verifying: '待核实' }
const icons = { pending: '○', running: '▶', waiting: '◷', done: '✓', failed: '×', verifying: '◌' }

/** Save the report intact. A model's final check is provisional until the host observes goal success. */
export function planProgress (taskId: string, report: Report, confirmed = false) {
  const complete = confirmed && report.steps.every(step => step.status === 'done')
  const steps = report.steps.map((step, index) => {
    const status = !complete && index === report.steps.length - 1 && step.status === 'done' ? 'verifying' : step.status
    return { ...step, status, label: labels[status], icon: icons[status], accepted: status === 'done' }
  })
  const done = steps.filter(step => step.accepted).length
  const current = steps.find(step => step.status === 'failed' || step.status === 'waiting') ||
    steps.find(step => step.status === 'running') || steps.find(step => !step.accepted)
  return { taskId, report, steps, current, done, percent: steps.length ? Math.floor(100 * done / steps.length) : undefined }
}
export type TaskPlan = ReturnType<typeof planProgress>

export function updatePlan (taskId: string, args: unknown, prior?: TaskPlan, routed?: TaskComplexity): TaskPlan {
  const report = parseReport(args)
  const previous = prior?.report
  if (prior && prior.taskId !== taskId) throw new Error('Task plan belongs to another goal.')
  const floor = routed || previous?.complexity
  if (floor && TASK_COMPLEXITIES.indexOf(floor) > TASK_COMPLEXITIES.indexOf(report.complexity)) report.complexity = floor
  if (prior && report.revision === prior.report.revision && JSON.stringify(report) === JSON.stringify(prior.report)) return prior
  const next = (previous?.revision || 0) + 1
  if (report.revision !== next) throw new Error(`Stale or missing plan update. Expected revision ${next}.`)
  if (previous?.steps.some(old => {
    const step = report.steps.find(item => item.id === old.id)
    return !step || step.title !== old.title || step.check !== old.check || JSON.stringify(step.dependsOn) !== JSON.stringify(old.dependsOn)
  }) && !report.change) throw new Error('Explain the scope change before removing or redefining a milestone.')
  if (!report.steps.length && (report.complexity !== 'simple' || previous?.steps.length)) throw new Error('Keep the numbered plan for multi-step work.')
  return planProgress(taskId, report)
}

export function isPlanItem (item: any): boolean {
  return item?.type === 'dynamicToolCall' && item.namespace === 'tabby_tabs' && item.tool === TASK_PLAN_TOOL.name
}

/** Only a successful structured tool receipt may restore progress. Never parse ordinary messages or commands. */
export function historyPlan (item: any): TaskPlan | undefined {
  if (!isPlanItem(item) || item.success !== true || item.status !== 'completed') return
  try {
    const receipt = JSON.parse(item.contentItems[0].text)
    const report = parseReport(item.arguments)
    if (receipt.revision !== report.revision || !TASK_COMPLEXITIES.includes(receipt.complexity)) return
    report.complexity = receipt.complexity
    if (report.complexity !== 'simple' && !report.steps.length) return
    return planProgress(text(receipt.taskId, 256), report)
  } catch { return }
}
