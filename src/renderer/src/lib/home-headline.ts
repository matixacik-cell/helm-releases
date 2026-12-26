/**
 * The new-chat headline: a greeting that fits the hour or the day. Short, plain, a little funny,
 * never cringe. The only list: change a line here. Hours are local time, [from, to) on a 24-hour clock, and every hour
 * has a line; `days` = getDay() values (0 = Sunday), whose lines join that hour's others.
 */
const GREETINGS: { from: number; to: number; days?: number[]; lines: string[] }[] = [
  { from: 0, to: 5, lines: ['Hello, night owl', "Still up? Let's make it count"] },
  { from: 5, to: 8, lines: ['Early bird, huh?', 'Up early. What are we making?'] },
  { from: 8, to: 12, lines: ['Good morning', "Morning. What's first?"] },
  { from: 12, to: 17, lines: ['Good afternoon', "Afternoon. What's next?"] },
  { from: 17, to: 22, lines: ['Good evening', 'Evening. One more thing?'] },
  { from: 22, to: 24, lines: ['Hello, night owl', 'Late one tonight?'] },
  { from: 17, to: 22, days: [5], lines: ['One more thing before the weekend?'] },
  { from: 9, to: 18, days: [0, 6], lines: ['A little weekend project?'] }
]

export function homeGreetings(now: Date): string[] {
  const hour = now.getHours()
  return GREETINGS.filter((g) => hour >= g.from && hour < g.to && (!g.days || g.days.includes(now.getDay()))).flatMap((g) => g.lines)
}

/** `rand` in [0, 1) picks one of the moment's lines. */
export function homeHeadline(now: Date, rand: number): string {
  const lines = homeGreetings(now)
  return lines[Math.floor(rand * lines.length)]!
}
