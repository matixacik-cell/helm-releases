// The Electron half of `npm run e2e:pointer` (Chromium, the same engine as Chrome and Discord): one frameless window
// parked outside every display, never shown on the user's screen and never active. It reports each mouse event on
// stdout.
const { app, BrowserWindow, screen } = require('electron')

const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)
const paint = process.argv.find((a) => a.startsWith('--paint='))?.slice(8)
const [width, height] = paint ? [900, 560] : [400, 200]
app.dock?.hide()
app.setActivationPolicy?.('accessory')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.whenReady().then(async () => {
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)) - 6000
  const win = new BrowserWindow({ x: left, y: 100, width, height, frame: false, show: false, hasShadow: false, acceptFirstMouse: true, enableLargerThanScreen: true, webPreferences: { sandbox: true, backgroundThrottling: false } })
  win.webContents.setAudioMuted(true)
  win.webContents.on('console-message', (e) => {
    const text = e.message ?? ''
    if (text.startsWith('{')) process.stdout.write(`${text}\n`)
  })
  const page = `<body style="margin:0;height:200px;background:#eee"><script>
    const r=(e,x)=>console.log(JSON.stringify({event:e,...x}));
    addEventListener('mousedown',e=>r('electron',{x:e.clientX,y:e.clientY,button:e.button,detail:e.detail}));
    addEventListener('click',e=>r('electron-click',{x:e.clientX,y:e.clientY,detail:e.detail}));
    addEventListener('wheel',e=>r('electron-wheel',{dy:e.deltaY}));
    </script></body>`
  // `--letter`: an editor that gets a picture three seconds later.
  const letter = `<body style="margin:0"><div contenteditable role=textbox aria-multiline=true aria-label="Web editor" style="height:180px">Web words</div><script>
    setTimeout(()=>{const c=document.createElement('canvas');c.width=40;c.height=20;const i=new Image();i.src=c.toDataURL();document.querySelector('div').append(i);console.log('{"event":"letter-picture"}')},3000)
    </script></body>`
  // `--paint=<file>`: the paint website instead, in Chromium.
  await (paint ? win.loadFile(paint) : win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(process.argv.includes('--letter') ? letter : page)}`))
  win.showInactive()
  win.setBounds({ x: left, y: 100, width, height })
  const b = win.getBounds()
  // Let the window server and the compositor know the window before anything is sent to it.
  setTimeout(() => say({ event: 'ready', pid: process.pid, frame: [b.x, b.y, b.width, b.height] }), 700)
})
