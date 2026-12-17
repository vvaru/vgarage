'use client'

import { Chip, Icon } from '@/components/ui/md'
import { POSITION_LABELS, tireName, type RotationOptions, type RotationPattern, type TireLife } from '@/lib/tires'
import type { RotationDraft } from '@/lib/recordDraft'

// A rotation logged as a service: which pattern was used, so each tire's corner
// moves with it. Directional tread decides the pattern when it's known; when it
// isn't, the person picks (never guessed: a wrong guess runs a tread backwards).
export default function TireRotation({ draft, onChange, options, pattern, moves, lives, tracking, productName }: {
  draft: RotationDraft
  onChange: (p: Partial<RotationDraft>) => void
  options: RotationOptions
  pattern: RotationPattern | null
  moves: { tireId: string; from: keyof typeof POSITION_LABELS; to: keyof typeof POSITION_LABELS }[]
  lives: TireLife[]
  tracking: boolean
  productName: (id: string) => string
}) {
  const byId = new Map(lives.map(l => [l.tire.id, l]))

  return (
    <section className="flex flex-col gap-4 rounded-2xl bg-primary-container/40 p-4">
      <h3 className="type-title-sm text-on-surface flex items-center gap-2"><Icon name="rotate_right" size={18} />How the tires moved</h3>

      {!tracking ? (
        <p className="type-body text-on-surface-variant">Corners aren’t tracked for this car, so this just records the rotation. Tire miles keep counting either way.</p>
      ) : (
        <>
          <p className="type-body-sm text-on-surface-variant">
            {options.known === 'directional' && 'Your tires are directional, so they only move front to back on their own side.'}
            {options.known === 'non-directional' && 'Your tires can cross sides. X-pattern suits any drivetrain; change it if the shop used another.'}
            {options.known === 'unknown' && <>It isn’t recorded whether {options.unknownProductIds.length ? options.unknownProductIds.map(productName).join(', ') : 'these tires'} {options.unknownProductIds.length > 1 ? 'are' : 'is'} directional, so pick the pattern that was used. You can set it on the tire model in Stock.</>}
          </p>
          <div className="flex flex-wrap gap-2">
            {options.patterns.map(p => (
              <Chip key={p.key} selected={!draft.untrack && pattern?.key === p.key} onClick={() => onChange({ patternKey: p.key, untrack: false })}>
                {p.label}{options.recommended?.key === p.key ? ' (recommended)' : ''}
              </Chip>
            ))}
            {options.known === 'unknown' && (
              <Chip selected={draft.untrack} onClick={() => onChange({ untrack: true, patternKey: '' })}>Don’t track corners</Chip>
            )}
          </div>
          {pattern && !draft.untrack && <p className="type-body-sm text-on-surface-variant">{pattern.description}</p>}
          {draft.untrack && <p className="type-body-sm text-on-surface-variant">Stops asking which corner each tire is on. Mileage and life keep counting; they never depended on corners.</p>}
          {moves.length > 0 && (
            <div className="flex flex-col gap-1">
              {moves.map(m => {
                const life = byId.get(m.tireId)
                return (
                  <p key={m.tireId} className="type-body-sm text-on-surface-variant flex items-center gap-1.5">
                    <span className="text-on-surface w-24 shrink-0">{POSITION_LABELS[m.from]}</span>
                    <Icon name="arrow_forward" size={14} />
                    <span className="text-on-surface w-24 shrink-0">{POSITION_LABELS[m.to]}</span>
                    {life && <span className="truncate">{tireName(life, productName)} · {life.miles.toLocaleString()} mi</span>}
                  </p>
                )
              })}
            </div>
          )}
        </>
      )}
    </section>
  )
}
