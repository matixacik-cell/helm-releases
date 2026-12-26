// Offscreen Weather fixture for live/overlay.test.ts. Run through safe-run.
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const assert = require('node:assert/strict')
const output = process.env.HELM_OVERLAY_PROOF
const scene = JSON.parse(readFileSync(0,'utf8'))
app.dock?.hide()
app.setActivationPolicy?.('accessory')
app.setPath('userData',process.env.HELM_USER_DATA)
app.disableHardwareAcceleration()
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms))
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1000, height: 700, show: false, focusable: false, frame: false, transparent: true, skipTaskbar: true,
    webPreferences: { offscreen: { deviceScaleFactor: 1 }, nodeIntegration: false, sandbox: true,
      contextIsolation: true, backgroundThrottling: false }
  })
  win.setIgnoreMouseEvents(true)
  win.webContents.setAudioMuted(true)
  const run = script=>win.webContents.executeJavaScript(script)
  for (const mode of ['light','dark']) {
    const html = `<!DOCTYPE html><meta charset=utf-8><style>
      *{box-sizing:border-box}
      body{margin:0;overflow:hidden;font-family:system-ui;letter-spacing:-.02em;color:var(--ink);background:var(--bg);text-align:center}
      .light{--ink:#131f35;--bg:#edf3fb;--paper:#ffffff;--soft:#51647c;--rule:#dfe7f3}
      .dark{--ink:#f7f9ff;--bg:#111a2a;--paper:#1d2b42;--soft:#adbdd8;--rule:#364662}
      header{height:56px;background:var(--paper);font:580 16px/56px system-ui;display:flex;justify-content:space-between;padding:0 28px}
      header span:last-child{color:var(--soft);font-size:14px}
      h1{font-size:36px;font-weight:540;letter-spacing:-.04em;margin:31px 0 0}
      section{display:flex;position:absolute;top:380px;left:79px;gap:19px}
      article{height:180px;width:268px;border-radius:26px;background:var(--paper);position:relative}
      p{font-size:16px;margin:0;color:var(--soft);font-weight:450}
      strong{font-weight:540;font-size:34px;position:absolute;display:flex;align-items:center;justify-content:center;letter-spacing:-.045em}
      strong:first-of-type{font-size:90px;font-weight:350}
      aside{position:absolute;top:296px;width:100%;font-size:20px;font-weight:480}
      aside p{margin-top:5px}
      article p{margin-top:142px}
      footer{position:absolute;top:585px;left:79px;padding:21px 28px;width:842px;border-radius:24px;background:var(--paper);text-align:left;
             display:flex;align-items:center;justify-content:space-between;font-size:16px}
    </style><body class="${mode}"><header><span>Weather</span><span>Friday, December 18</span></header>
    <h1>New York</h1>
    <aside>Cloudy<p>Tomorrow · 12 PM</p></aside>
    <section><article><p>Daily range</p></article><article><p>Rain after 3 PM</p></article><article><p>From the northwest</p></article></section>
    ${scene.metrics.map(([,x,y,w,h],i)=>`<strong style="left:${x}px;top:${y}px;width:${w}px;height:${h}px">${['42°','44° / 35°','60%','12 mph'][i]}</strong>`).join('')}
    <footer><span>Sunrise &nbsp; 7:14 AM</span><p>9 hours 16 minutes of daylight</p><span>Sunset &nbsp; 4:30 PM</span></footer>
    ${scene.page}</body>`
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html))
    await run(scene.command)
    await wait(480)
    assert.equal(win.isVisible(),false)
    const result = await run(`[...document.querySelectorAll('.helm-stroke > *')].map(e=>{ const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})`)
    assert.equal(result.length,4)
    for (const [i,[,x,y,w,h]] of scene.metrics.entries()) assert(Math.hypot(result[i][0]-x-w/2,result[i][1]-y-h/2)<3)
    const shot = await win.webContents.capturePage()
    writeFileSync(join(output,'weather-'+mode+'.png'),shot.toPNG())
    assert.equal(await run('document.querySelectorAll(".helm-note.label").length'),4)
    await run(scene.pointer)
    await wait(450)
    assert.equal(await run('document.querySelectorAll(".helm-stroke path").length'),1)
    assert.equal(await run('document.querySelector(".helm-note.note").innerText'), 'Bring an umbrella tomorrow.')
    writeFileSync(join(output,'weather-note-'+mode+'.png'),(await win.webContents.capturePage()).toPNG())
    await run('window.helmOverlay([],"#2f6fe4",false,false)')
    await wait(250)
    assert.equal(await run('document.querySelectorAll(".helm-stroke,.helm-note").length'),0)
  }
  win.destroy()
  app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
