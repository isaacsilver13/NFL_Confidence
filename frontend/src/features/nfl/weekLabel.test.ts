import { describe, expect, it } from 'vitest'

import { isPlayoffWeek, weekLabel } from './weekLabel'

describe('weekLabel', () => {
  it('names regular season weeks by number and playoff weeks by round', () => {
    expect(weekLabel(7)).toBe('Week 7')
    expect(weekLabel(18)).toBe('Week 18')
    expect(weekLabel(19)).toBe('Wild Card')
    expect(weekLabel(20)).toBe('Divisional')
    expect(weekLabel(21)).toBe('Conference Championships')
    expect(weekLabel(22)).toBe('Super Bowl')
  })

  it('knows which weeks are playoff rounds', () => {
    expect(isPlayoffWeek(18)).toBe(false)
    expect(isPlayoffWeek(19)).toBe(true)
    expect(isPlayoffWeek(22)).toBe(true)
    expect(isPlayoffWeek(null)).toBe(false)
  })
})
