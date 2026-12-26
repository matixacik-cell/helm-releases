// Runs only in the click-through window. Strings are text nodes. The only image
// source is the data URI made from validated raster bytes by the main process.
function installOverlay(layout) {
  const live = new Map()
  const ns = 'http://www.w3.org/2000/svg'
  const node = (root, tag, text) => {
    const n = document.createElement(tag)
    if (text !== undefined) n.textContent = text
    root.append(n)
    return n
  }
  const svg = (root, name, attrs = {}) => {
    const n = document.createElementNS(ns, name)
    for (const [k,v] of Object.entries(attrs)) n.setAttribute(k, v)
    root.append(n)
    return n
  }
  const px = v => v + 'px'
  const clamp = (v, min, max) => Math.max(min, Math.min(v, max))
  const center = r => [r.x + r.w/2, r.y + r.h/2]

  function chart(root, body, blue) {
    const palette = [blue, '#192338', '#c95c21', '#865bb8']
    const { ticks, lines, slot, zero } = layout(body)
    const s = svg(root, 'svg', { viewBox:'0 0 448 184' })
    const label = (x,y,text,attrs) => {
      svg(s,'text',{x,y,fill:'#686e7a','font-size':14,'text-anchor':'middle',...attrs}).textContent = text
    }
    const legend = node(root,'div')
    legend.className = 'legend'
    const extremes = body.series.flatMap(s => s.values)
    if (body.style !== 'bar' && Math.max(...extremes) > Math.min(...extremes)) {
      for (const [y,value] of [[37,Math.max(...extremes)],[149,Math.min(...extremes)]]) {
        const text = Number(value.toPrecision(3)).toString()
        if (text.length <= 4) label(20,y,text,{'text-anchor':'end','font-size':13})
      }
    }
    lines.forEach((points, i) => {
      const color = palette[i]
      const last = points.at(-1)
      if (body.style === 'bar') {
        const w = Math.min(32, .7 * slot / lines.length)
        for (const p of points) svg(s,'rect',{x:p.x + w*(i-lines.length/2),y:Math.min(p.y,zero),
          width:w*.88,height:Math.max(.5,Math.abs(zero-p.y)),rx:Math.min(4,w/3),fill:color})
      } else {
        const d = 'M' + points.map(p => p.x+','+p.y).join(' L')
        if (body.style === 'area') svg(s,'path',{d:d+' V150 H'+points[0].x+' Z',fill:color,opacity:.09})
        svg(s,'path',{d,fill:'none',stroke:color,'stroke-width':3.5,'stroke-linecap':'round','stroke-linejoin':'round'})
        svg(s,'circle',{cx:last.x,cy:last.y,r:6,fill:color,stroke:'#fff','stroke-width':2})
      }
      const value = last.v.toLocaleString(undefined,{maximumFractionDigits:4}) + (body.unit || '')
      if (lines.length > 1) node(legend,'span',body.series[i].name + '  ' + value).style.color = color
      else {
        legend.remove()
        label(last.x + 14,last.y - 14,value,{fill:color,'text-anchor':last.x < 260 ? 'middle' : 'end','font-size':19,'font-weight':640})
      }
    })
    for (const t of ticks) label(t.x,177,t.label, t.label.length > 8 ? {textLength:69,lengthAdjust:'spacingAndGlyphs'} : {})
  }

  function card(n, item, blue) {
    node(n,'h2',item.title)
    if (item.text) node(n,'p',item.text)
    const b = item.body
    if (b.kind === 'chart') chart(n,b,blue)
    else if (b.kind === 'image') {
      if (/^data:image\/(jpeg|png);base64,/.test(b.file)) node(n,'img').src = b.file
    } else if (b.kind === 'table') {
      const table = node(n,'table')
      for (const [i,row] of [b.columns,...b.rows].entries()) {
        const tr = node(table,'tr')
        for (const cell of row) node(tr, i ? 'td' : 'th',cell)
      }
    } else b.lines.forEach((line,i) => {
      const row = node(n,'div')
      row.className = 'line'
      node(row,'b', b.kind === 'steps' ? i+1 : '•').style.background = blue
      node(row,'span',line)
    })
  }

  function type(n, text, blue, reduce) {
    const words = node(n,'span')
    const dot = node(n,'i')
    dot.className = 'caret'
    const chars = Array.from(text)
    const started = performance.now()
    const frame = now => {
      if (!dot.isConnected) return
      const count = reduce ? chars.length : Math.max(1,Math.floor((now-started)*.065))
      words.textContent = chars.slice(0,count).join('')
      const end = words.getClientRects().item(words.getClientRects().length-1)
      if (!end) return
      const box = n.getBoundingClientRect()
      const done = count >= chars.length
      dot.style.left = px((done ? box.width : end.right-box.left)+7)
      dot.style.top = px(end.top-box.top+end.height/2)
      dot.style.background = done ? blue : '#090909'
      if (!done) requestAnimationFrame(frame)
    }
    frame(started)
  }

  function position(n, r, windowRect, item) {
    const [x,y] = center(r)
    const left = Math.max(10, windowRect.x+18)
    const right = Math.min(innerWidth-40, windowRect.x+windowRect.w-36)
    const top = Math.max(8, windowRect.y+14)
    const bottom = Math.min(innerHeight-10, windowRect.y+windowRect.h-14)
    const note = item.type === 'caption'
    const k = sized(n,item)
    n.style.maxWidth = px(Math.min(note ? 680 : 620,Math.max(100,(right-left)/k)))
    if (note && !n.style.width) {
      // Measure the whole line before the caret starts. Fractional glyph widths
      // can otherwise push the last word onto another line during typing.
      n.style.fontSize = ''
      for (let size = 28; size >= 15 && n.offsetHeight > 29 + parseFloat(getComputedStyle(n).lineHeight)*2; size--)
        n.style.fontSize = px(size)
      n.style.width = px(Math.ceil(n.getBoundingClientRect().width) + 1)
      n.style.minHeight = px(n.offsetHeight)
    }
    const w = n.offsetWidth*k, h = n.offsetHeight*k
    const next = note || 'id' in item.target || 'text' in item.target
    const gap = note ? 100 : 26
    let a = x-w/2, b = y-h/2
    if (item.key === '$reading' && 'region' in item.target) {
      b = top + 8
    } else if (next) {
      if (right-r.x-r.w >= w+gap) { a = r.x+r.w+gap; b -= 26 }
      else if (r.x-left >= w+gap) { a = r.x-w-gap; b += 55 }
      else b = r.y-top >= h+gap ? r.y-h-gap : r.y+r.h+gap
    }
    const box = {x:Math.round(clamp(a,left,right-w)),y:Math.round(clamp(b,top,bottom-h)),w,h}
    n.style.left = px(box.x)
    n.style.top = px(box.y)
    return box
  }

  // A resized card keeps its layout. Only what is drawn grows.
  function sized(n, item) {
    const k = item.scale || 1
    n.style.transformOrigin = '0 0'
    n.style.scale = k === 1 ? '' : String(k)
    return k
  }

  // Choose the closest clear spot, reserving room for other labels and
  // marked values. Measure with the real font, including multiline text.
  function callout(n, r, frame, item, occupied) {
    const note = 'region' in item.target
    const banner = item.style === 'banner'
    const left = Math.max(12, frame.x+12), top = Math.max(12, frame.y+12)
    const right = Math.min(innerWidth,frame.x+frame.w)-12
    const bottom = Math.min(innerHeight,frame.y+frame.h)-12
    const k = sized(n,item)
    n.style.maxWidth = px(Math.min(banner ? 960 : item.type === 'card' ? 506 : note ? 440 : 208, Math.max(100,(right-left)/k)))
    const w = n.offsetWidth*k, h = n.offsetHeight*k
    const [x,y] = center(r)
    const candidates = []
    if (note) {
      // The user asked for this spot. Anything else up makes room, not this one.
      const spot = item.target.region
      if (spot !== 'top-right') candidates.push([spot.endsWith('left') ? left : spot.endsWith('right') ? right-w : (left+right-w)/2,
        spot.startsWith('top') ? top+40 : spot.startsWith('bottom') ? bottom-h : (top+bottom-h)/2])
      // Stack callouts down the edge, then try the opposite side.
      for (const a of banner ? [(left+right-w)/2] : [right-w,left,(left+right-w)/2]) {
        candidates.push([a,top+40])
        for (const b of occupied) candidates.push([a,b.y+b.h+14])
        candidates.push([a,bottom-h])
      }
    } else {
      if (item.style === 'badge') candidates.push([r.x-w-12,y-h/2], [r.x+r.w+12,y-h/2])
      candidates.push([x-w/2,r.y-h-16],[x-w/2,r.y+r.h+16],[r.x+r.w+16,y-h/2],[r.x-w-16,y-h/2])
    }
    let best, least = Infinity
    for (const [a,b] of candidates) {
      const box = {x:Math.round(clamp(a,left,right-w)),y:Math.round(clamp(b,top,bottom-h)),w,h}
      const overlap = occupied.reduce((total,t) => total +
        Math.max(0, Math.min(box.x+w,t.x+t.w+12)-Math.max(box.x,t.x-12)) *
        Math.max(0, Math.min(box.y+h,t.y+t.h+12)-Math.max(box.y,t.y-12)), 0)
      if (overlap < least) { best = box; least = overlap }
      if (!overlap) break
    }
    occupied.push(best)
    n.style.left = px(best.x)
    n.style.top = px(best.y)
    return best
  }

  function stroke(n, item, r, source, blue, animate) {
    const [x,y] = center(r)
    const rx = r.w/2+7, ry = r.h/2+7
    let d
    if (item.type === 'arrow') {
      if (!source) return
      const sx = source.anchor ? center(source)[0] : clamp(x,source.x,source.x+source.w)
      const sy = !source.anchor && sx === x ? clamp(y,source.y,source.y+source.h) : source.y+source.h/2
      const length = Math.hypot(sx-x, sy-y)
      if (length < 2) return
      const u = (sx-x)/length, v = (sy-y)/length
      const edge = Math.min(r.w/2/Math.abs(u || .00001), r.h/2/Math.abs(v || .00001))
      if (length-edge < 2) return
      const tx = x+u*edge, ty = y+v*edge
      const tip = Math.min(17,(length-edge)*.26)
      const wing = (side) => (tx+tip*(u+side*.8*v))+' '+(ty+tip*(v-side*.8*u))
      const inset = source.anchor ? Math.min(length-edge-tip,source.w/2/Math.abs(u || .00001),
        source.h/2/Math.abs(v || .00001)) : 13
      d = 'M'+(sx-u*inset)+' '+(sy-v*inset)+' Q'+((sx+tx)/2-4*v)+' '+((sy+ty)/2+4*u)+' '+tx+' '+ty+
        ' M'+wing(1)+' L'+tx+' '+ty+' '+wing(-1)
    } else if (item.shape === 'circle') {
      d = 'M'+(x+rx)+' '+y+' a'+rx+' '+ry+' -2 1 1 0 -1'
    } else if (item.shape === 'underline') {
      d = 'M'+(x-rx)+' '+(y+ry)+' q'+rx+' -4 '+(2*rx)+' -1'
    } else {
      const attrs = {x:x-rx,y:y-ry,width:2*rx,height:2*ry,rx:Math.min(13,ry)}
      if (item.shape === 'highlight') {
        const mark = svg(n,'rect',{...attrs,fill:blue,'fill-opacity':.14,stroke:blue,'stroke-width':3,pathLength:1})
        if (animate) mark.animate([{strokeDasharray:'1',strokeDashoffset:1,fillOpacity:0},
          {strokeDasharray:'1',strokeDashoffset:0,fillOpacity:.14}],{duration:280,easing:'ease-out'})
        return
      }
      svg(n,'rect',{...attrs,stroke:blue,'stroke-width':4,fill:'none'})
      return
    }
    const p = svg(n,'path',{d,stroke:blue,'stroke-width':4.5,'stroke-linecap':'round','stroke-linejoin':'round',fill:'none',pathLength:1})
    if (animate) p.animate([{strokeDasharray:'1',strokeDashoffset:1},{strokeDasharray:'1',strokeDashoffset:0}],{duration:250,easing:'ease-out'})
  }

  let clock
  function tick() {
    clearTimeout(clock)
    let delay = Infinity
    for (const n of document.querySelectorAll('[data-until]')) {
      const ms = Math.max(0,Number(n.dataset.until)-Date.now())
      const seconds = Math.ceil(ms/1000)
      const pad = x => String(x).padStart(2,'0')
      n.textContent = pad(Math.floor(seconds/60))+':'+pad(seconds%60)
      if (ms) delay = Math.min(delay,ms%1000 || 1000)
    }
    if (delay < Infinity) clock = setTimeout(tick,delay)
  }

  // One mask keeps overlapping spotlights clear and never dims another mark.
  let shade
  function spotlight(targets, reduce) {
    if (!targets.length) { shade?.remove(); shade = undefined; return }
    if (!shade) {
      shade = svg(document.body,'svg',{class:'helm-shade'})
      const mask = svg(svg(shade,'defs'),'mask',{id:'helm-light'})
      svg(mask,'rect',{width:'100%',height:'100%',fill:'white'})
      svg(mask,'g')
      svg(shade,'rect',{width:'100%',height:'100%',fill:'#0f172a',opacity:.48,mask:'url(#helm-light)'})
      if (!reduce) shade.animate([{opacity:0},{opacity:1}],{duration:180,easing:'ease-out'})
    }
    const holes = shade.querySelector('g')
    holes.replaceChildren()
    for (const {bounds:r} of targets)
      svg(holes,'rect',{x:r.x-7,y:r.y-7,width:r.w+14,height:r.h+14,rx:13,fill:'black'})
  }

  window.helmOverlay = (scene,blue,quiet,immediate) => {
    const reduce = quiet || matchMedia('(prefers-reduced-motion: reduce)').matches
    spotlight(scene.filter(p => p.item.shape === 'spotlight'),reduce)
    const seen = new Set()
    const occupied = scene.filter(p => p.item.type === 'mark' || p.item.style === 'label' || p.item.style === 'badge').map(p => p.bounds)
    const anchors = new Map(scene.filter(p => p.item.type === 'anchor').map(p => [p.group+'/'+p.item.key,{...p.bounds,anchor:true}]))
    const placed = p => p.screen && p.item.target.region !== 'top-right' ? 0 : p.item.type === 'arrow' ? 2 : 1
    const ordered = [...scene].sort((a,b) => placed(a) - placed(b))
    for (const {group,item,bounds,frame,screen} of ordered) {
      if (item.type === 'anchor') continue
      const key = group + '/' + item.key
      const old = live.get(key)
      const signature = JSON.stringify(item)
      const fresh = old?.signature !== signature
      if (fresh && old) old.n.remove()
      const note = item.type === 'caption'
      const pinned = item.type === 'picture'
      const panel = item.type === 'card' || note
      const n = !fresh ? old.n : pinned ? node(document.body,'img') : panel ? node(document.body,'div') : svg(document.body,'svg',{class:'helm-stroke'})
      let box
      if (pinned) {
        if (fresh) {
          n.className = 'helm-pin'
          if (/^data:image\/png;base64,/.test(item.src)) n.src = item.src
          if (old) n.getAnimations().forEach(a => a.cancel())
          else if (!reduce) n.animate([{opacity:0},{opacity:item.opacity}],{duration:150,easing:'ease-out'})
        }
        Object.assign(n.style,{position:'fixed',pointerEvents:'none',borderRadius:'8px',opacity:String(item.opacity),
          left:px(bounds.x),top:px(bounds.y),width:px(bounds.w),height:px(bounds.h)})
        box = bounds
      } else if (panel) {
        if (fresh) {
          n.className = 'helm-note ' + (item.style || item.type)
          n.style.setProperty('--blue',blue)
          if (note) n.textContent = item.text
          else card(n,item,blue)
        }
        if (note && !fresh && old.frameWidth !== frame.w) {
          n.style.width = ''
          n.style.minHeight = ''
          n.replaceChildren()
          n.textContent = item.text
        }
        if (item.style === 'timer') {
          n.dataset.until = String(item.until)
          tick()
        }
        box = screen || item.style ? callout(n,bounds,frame,item,occupied) : position(n,bounds,frame,item)
        if (note && !item.style) {
          if (fresh || old.frameWidth !== frame.w) { n.replaceChildren(); type(n,item.text,blue,reduce || !fresh) }
        } else if (fresh && !reduce) n.animate([{opacity:0,transform:'translateY(9px)'},{opacity:1,transform:'none'}],{duration:180,easing:'ease-out'})
      } else {
        const from = group + '/' + item.from
        const source = anchors.get(from) || seen.has(from) && live.get(from)?.box
        const path = JSON.stringify([bounds,source])
        if (n.dataset.path !== path) {
          n.replaceChildren()
          stroke(n,item,bounds,source,blue,fresh && !reduce)
          n.dataset.path = path
        }
      }
      seen.add(key)
      live.set(key,{n,signature,box,frameWidth:frame.w})
    }
    for (const [key,{n}] of live) if (!seen.has(key)) {
      live.delete(key)
      delete n.dataset.until
      if (reduce || immediate) n.remove()
      else n.animate([{opacity:1},{opacity:0}],{duration:150}).finished.then(() => n.remove())
    }
    tick()
  }
}
