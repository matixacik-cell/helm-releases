import { expect, it } from 'vitest'
import { mapDrawing } from './drawing'
import { emptyArea, prepareGesture } from './gestures'
import { parseLine } from './live/grammar'
import { parseInput } from './service'

const draw = (strokes: unknown[]) => mapDrawing(strokes, [0,0,1000,1000])
it('centers a square in a wide canvas with an eight percent margin', () => {
  expect(mapDrawing([[[0,0],[1000,1000]]], [10,20,2000,1000])).toEqual([[{x:590,y:100},{x:1430,y:940}]])
})
it('handles relative, repeated, closed and separate paths', () => {
  expect(draw(['m0 0 100 0v100h-100z M300 300L500 500'])).toEqual([
    [{x:80,y:80},{x:164,y:80},{x:164,y:164},{x:80,y:164},{x:80,y:80}],
    [{x:332,y:332},{x:500,y:500}]
  ])
})
it('keeps cubic, quadratic and arc error within four screen pixels even on large displays', () => {
  const paths = mapDrawing(['M0 500c0 -500 1000 -500 1000 0 M0 500Q500 0 1000 500 M0 500a500 500 0 0 1 1000 0'], [0,0,4000,4000])
  for (let i=0; i<=100; i++) {
    const t = i/100
    const samples = [[1000*t*t*(3-2*t),500-1500*t*(1-t)], [1000*t,500-1000*t*(1-t)],
      [500-500*Math.cos(Math.PI*t),500-500*Math.sin(Math.PI*t)]]
    paths.forEach((path,j) => {
      const px = 320+3.36*samples[j]![0]!, py = 320+3.36*samples[j]![1]!
      const error = Math.min(...path.slice(1).map((b,k) => {
        const a = path[k]!, dx = b.x-a.x, dy = b.y-a.y
        const u = Math.min(1,Math.max(0,((px-a.x)*dx+(py-a.y)*dy)/(dx*dx+dy*dy)))
        return Math.hypot(px-a.x-dx*u,py-a.y-dy*u)
      }))
      expect(error).toBeLessThanOrEqual(4)
    })
  }
})
it('supports four outline shapes', () => {
  const result = draw([{ type:'line', from:[0,0], to:[200,200] },{ type:'rect', x:30,y:20,w:70,h:80 },
    { type:'ellipse',cx:500,cy:500,rx:350,ry:200 },{ type:'polygon',points:[[10,10],[20,10],[20,20]] }])
  expect(result[0]).toHaveLength(2)
  for (const shape of result.slice(1)) expect(shape[0]).toEqual(shape.at(-1))
})
it('takes a circle the way SVG writes one: moves with nothing after them are no strokes', () => {
  // DeepSeek, 22.12.2026: refused as "each stroke needs at least two points", 7 s to write the picture again.
  const sun = draw(['M 820 220 m -55 0 a 55 55 0 1 0 110 0 a 55 55 0 1 0 -110 0'])
  expect(sun).toHaveLength(1)
  expect(sun[0]!.length).toBeGreaterThan(8)
  expect(draw(['M10 10L20 20M30 30M40 40L50 50M60 60'])).toHaveLength(2)
  for (const input of ['M10 10M20 20', 'M10 10m5 5']) expect(() => draw([input])).toThrow('at least two points')
})
it('takes a path as an SVG element', () => {
  const same = draw(['M380 560Q500 760 620 560'])
  for (const key of ['d', 'path', 'data']) expect(draw([{ type: 'path', [key]: 'M380 560Q500 760 620 560' }])).toEqual(same)
  expect(draw([{ type: 'path', points: [[10, 10], [20, 30]] }])).toEqual(draw([[[10, 10], [20, 30]]]))
  expect(draw([{ path: 'M380 560Q500 760 620 560' }])).toEqual(same)
  for (const none of [{ type: 'path' }, {}, null]) expect(() => draw([none])).toThrow()
})
it('takes points written as text, as SVG writes them', () => {
  // DeepSeek, 22.12.2026: "280,600 380,710" was refused with "Start each SVG path with M", 3 s to write the picture again.
  const same = draw([[[280, 600], [380, 710], [480, 600]]])
  for (const one of ['280,600 380,710 480,600', ' 280 600, 380 710, 480 600 ', { points: '280,600 380,710 480,600' }, { type: 'polyline', points: '280,600 380,710 480,600' }, ['280,600', '380,710', '480,600']])
    expect(draw([one])).toEqual(same)
  expect(draw([{ type: 'polygon', points: '10,10 20,10 20,20' }])).toEqual(draw([{ type: 'polygon', points: [[10, 10], [20, 10], [20, 20]] }]))
  for (const wrong of ['280,600 380', '280,600', '-', '280,600 1380,710', { type: 'polygon', points: '1,1 2,2' }]) expect(() => draw([wrong])).toThrow()
})
it('goes on from a curve with S and T, as in SVG', () => {
  // DeepSeek drew a hill with T on 23.12.2026: refused, and the whole picture was written again (4 s).
  expect(draw(['M0 500 Q250 300 500 500 T1000 500'])).toEqual(draw(['M0 500 Q250 300 500 500 Q750 700 1000 500']))
  expect(draw(['M0 500 C0 300 200 300 500 500 s300 200 500 0'])).toEqual(draw(['M0 500 C0 300 200 300 500 500 C800 700 800 700 1000 500']))
  // After anything else there is no curve to go on from.
  expect(draw(['M0 500 L500 500 T1000 500'])).toEqual(draw(['M0 500 L500 500 Q500 500 1000 500']))
})
it('takes a circle by its radius and an ellipse by its box or its middle', () => {
  const same = draw([{ type: 'ellipse', cx: 500, cy: 400, rx: 150, ry: 100 }])
  for (const shape of [{ type: 'ellipse', x: 350, y: 300, w: 300, h: 200 }, { type: 'ellipse', x: 350, y: 300, width: 300, height: 200 }, { type: 'ellipse', x: 500, y: 400, rx: 150, ry: 100 }])
    expect(draw([shape])).toEqual(same)
  const round = draw([{ type: 'ellipse', cx: 500, cy: 400, rx: 90, ry: 90 }])
  for (const shape of [{ type: 'circle', cx: 500, cy: 400, r: 90 }, { type: 'circle', x: 500, y: 400, r: 90 }]) expect(draw([shape])).toEqual(round)
  expect(() => draw([{ type: 'ellipse', cx: 500, cy: 400 }])).toThrow('finite')
})
it('rejects invalid drawings before sending any strokes', () => {
  for (const input of [['M0 0'],['M10 10Q50'],['M0 0H1200'],['M0 0X30'],['M1 1L0 0'.repeat(401)],
    [Array(20001).fill([10,10])],[[[0,0],[NaN,1]]]]) expect(() => draw(input)).toThrow()
})
it('reads both compact commands and keeps gesture data through the tool parser', () => {
  expect(parseLine('g e2 123,456 120')).toEqual({action:{do:'drag',from:'e2',to:[123,456],hold_ms:120}})
  expect(parseLine('b a1 M0 0L10 30')).toEqual({action:{do:'draw',area:'a1',strokes:['M0 0L10 30']}})
  expect(parseLine('g e1')).toBeNull()
  expect(parseLine('b a1 [["bad"')).toBeNull()
  const actions = [{do:'drag',from:'e2',via:[[2,3]],to:'e3',hold_ms:120},{do:'draw',area:'a1',strokes:['M0 0L10 30']}]
  expect(parseInput({action:'act',actions})?.actions).toEqual(actions)
})
it('keeps text outside an estimated canvas and rejects foreign IDs', async () => {
  expect(emptyArea(800,600,[{text:'toolbar',x:0,y:0,w:800,h:40}])).toEqual([0,40,800,560])
  await expect(prepareGesture({do:'drag',from:'e1',to:'e2'},{pid:1,name:'Sketchpad',bundleId:'drawing'},
    async () => [{frame:[0,0,10,10],app:{pid:2,name:'Mail',bundleId:'mail'}}],async () => null)).rejects.toThrow(/same app/)
})
