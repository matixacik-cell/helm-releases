/** Types for plan-lib.mjs (plain JS so the tool runs without a build step). */
export interface PlanItem {
  id: string
  text: string
  status: 'pending' | 'in_progress' | 'done'
}
export declare const PLAN_HELP: string
export declare function applyPlanCommand(items: PlanItem[], command: string, args: string[]): PlanItem[]
export declare function formatPlan(items: PlanItem[]): string
