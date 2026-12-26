/**
 * The workspace rail's usage pop-up: per plan what is LEFT, one thin line per limit
 * with its reset beside it. The limit that stops a plan first leads; only what is nearly out gets a colour. Keys, which have no
 * limit to show, share the foot with the way to the details. The idea follows T3 Code's limits (github.com/pingdotgg/t3code,
 * MIT), none of its code.
 */
import type { CSSProperties, RefObject } from 'react'
import { RiRefreshLine } from '@remixicon/react'
import { useController } from '../../state/controller'
import { spokenReset, useSubscriptionAccounts } from '../../features/subscriptions/accounts'
import { BrandIcon } from '../ui/BrandIcon'
import { Menu } from '../ui/Menu'
import { keysOf, plansOf, type KeyItem, type Limit, type Plan } from './usage-limits'

export function WorkspaceUsagePanel({ open, onClose, anchor }: { open: boolean; onClose: () => void; anchor: RefObject<HTMLElement | null> }) {
  const { host, dispatch, brains } = useController()
  const { view, refresh, refreshing, error } = useSubscriptionAccounts(open)
  const plans = plansOf(view?.accounts ?? [])
  const keys = keysOf(brains)
  const waiting = !view && !!host.subscriptionAccounts
  // One count over every line, so they fill one after another from the top.
  const lines = plans.map((_, i) => plans.slice(0, i).reduce((n, p) => n + p.limits.length, 0))
  return (
    <Menu open={open} onClose={onClose} anchor={anchor} side="right" align="center" gap={8} width={344} exact label="Usage" interactive className="ws-usage">
      <div data-subscription-usage>
        <div className="ws-usage-head">
          <h2>Usage</h2>
          <button type="button" aria-label="Refresh usage" onClick={() => void refresh()} disabled={refreshing}><RiRefreshLine size={14} /></button>
        </div>
        <div className="ws-usage-body">
          {error && <p role="alert" className="ws-usage-error">{error}{plans.length > 0 && ' These are the last numbers.'}</p>}
          {plans.map((plan, i) => <PlanLimits key={plan.id} plan={plan} first={lines[i]!} />)}
          {!plans.length && (waiting ? !error : !keys.length) && (
            <div className="ws-usage-empty">
              <p>{waiting ? 'Checking your plans…' : 'Nothing connected yet'}</p>
              {!waiting && <span>Connect a plan to see what you have left.</span>}
            </div>
          )}
        </div>
        <div className="ws-usage-foot">
          {keys.length > 0 && <Keys keys={keys} />}
          <button type="button" className="ws-usage-details" onClick={() => { onClose(); dispatch({ type: 'settings/open', page: 'subscriptions' }) }}>
            {plans.length || waiting ? 'Details' : 'Connect a plan'}
          </button>
        </div>
      </div>
    </Menu>
  )
}

function PlanLimits({ plan, first }: { plan: Plan; first: number }) {
  return (
    <section className="ws-usage-plan" data-usage-provider={plan.provider} style={{ '--i': first } as CSSProperties}>
      <BrandIcon mark={plan.mark} size={16} />
      <h3>
        {plan.name}
        {plan.who && <span title={plan.who}>{plan.who}</span>}
        {plan.checking && <span className="shrink-0">checking…</span>}
      </h3>
      {plan.limits.map((l, i) => <LimitLine key={l.label} plan={plan} limit={l} lead={i === 0} i={first + i} />)}
      {!plan.limits.length && <p>{plan.note}</p>}
    </section>
  )
}

function LimitLine({ plan, limit: l, lead, i }: { plan: Plan; limit: Limit; lead: boolean; i: number }) {
  return (
    <div className="ws-usage-limit" data-level={l.level} data-lead={lead || undefined} style={{ '--i': i, '--left': l.left } as CSSProperties}
      role="meter" aria-label={[plan.name, plan.who, l.spoken].filter(Boolean).join(', ')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(l.left)}
      aria-valuetext={`${l.shown.replace('<', 'less than ')} percent left${l.resetsAt ? `, resets in ${spokenReset(l.resetsAt)}` : ''}`}>
      <span>{l.label}</span>
      <span className="ws-usage-reset">{l.reset && `resets in ${l.reset}`}</span>
      <b>{l.shown}% left</b>
      <span className="ws-usage-line" />
    </div>
  )
}

/** One small line for all of them; which is which on hover. */
function Keys({ keys }: { keys: KeyItem[] }) {
  const kinds = new Set(keys.map((k) => k.kind))
  const words = keys.length === 1 ? `${keys[0]!.name} ${keys[0]!.kind === 'API key' ? 'API key' : keys[0]!.kind.toLowerCase()}`
    : `${keys.length} ${kinds.size > 1 ? 'more' : kinds.has('API key') ? 'API keys' : 'subscriptions'}`
  return (
    <p className="ws-usage-keys" data-usage-keys title={keys.map((k) => `${k.name}: ${k.kind}, no limit known`).join('\n')}>
      {keys.slice(0, 4).map((k) => <BrandIcon key={k.id} mark={k.mark} size={13} />)}
      <span>{words}, no limit known</span>
    </p>
  )
}
