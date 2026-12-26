import { expect, it } from 'vitest'
import { homeGreetings, homeHeadline } from './home-headline'

/** A local time in the week of Sunday 2026-12-06 (0 = Sunday). */
const at = (weekday: number, hour: number, minute = 0, second = 0) => new Date(2026, 11, 6 + weekday, hour, minute, second)
const TUESDAY = 2
const night = ['Hello, night owl', "Still up? Let's make it count"]
const early = ['Early bird, huh?', 'Up early. What are we making?']
const morning = ['Good morning', "Morning. What's first?"]
const afternoon = ['Good afternoon', "Afternoon. What's next?"]
const evening = ['Good evening', 'Evening. One more thing?']
const late = ['Hello, night owl', 'Late one tonight?']
const friday = 'One more thing before the weekend?'
const weekend = 'A little weekend project?'

it.each([
  [0, 5, night],
  [5, 8, early],
  [8, 12, morning],
  [12, 17, afternoon],
  [17, 22, evening],
  [22, 24, late]
])('greets from %i to %i, both edges included', (from, to, lines) => {
  expect(homeGreetings(at(TUESDAY, from))).toEqual(lines)
  expect(homeGreetings(at(TUESDAY, to - 1, 59, 59))).toEqual(lines)
})

it('adds the weekend line to Friday evening only', () => {
  expect(homeGreetings(at(5, 16, 59, 59))).toEqual(afternoon)
  expect(homeGreetings(at(5, 17))).toEqual([...evening, friday])
  expect(homeGreetings(at(5, 21, 59, 59))).toEqual([...evening, friday])
  expect(homeGreetings(at(5, 22))).toEqual(late)
  expect(homeGreetings(at(4, 19))).toEqual(evening)
})

it.each([0, 6])('adds the project line on weekend day %i from 9 to 18', (day) => {
  expect(homeGreetings(at(day, 8, 59, 59))).toEqual(morning)
  expect(homeGreetings(at(day, 9))).toEqual([...morning, weekend])
  expect(homeGreetings(at(day, 14))).toEqual([...afternoon, weekend])
  expect(homeGreetings(at(day, 17, 59, 59))).toEqual([...evening, weekend])
  expect(homeGreetings(at(day, 18))).toEqual(evening)
})

it('can pick every line of the moment, and nothing else', () => {
  expect([0, 0.34, 0.99].map((rand) => homeHeadline(at(5, 19), rand))).toEqual([...evening, friday])
  for (let day = 0; day < 7; day++) for (let hour = 0; hour < 24; hour++) for (const rand of [0, 0.5, 0.9999]) {
    expect(homeGreetings(at(day, hour))).toContain(homeHeadline(at(day, hour), rand))
  }
})
