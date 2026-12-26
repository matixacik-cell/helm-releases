// The web-built half of scripts/e2e-find.mjs: a Chromium page in a window parked outside every display, never shown,
// never active. argv: how many paragraphs. Says when its page was held up, and when a switch was pressed.
const { app, BrowserWindow, screen } = require('electron')
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`)
const count = Number(process.argv.find((a) => a.startsWith('--rows='))?.slice(7) || 600)
app.dock?.hide()
app.setActivationPolicy?.('accessory')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.whenReady().then(async () => {
  const x = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)) - 6000
  const win = new BrowserWindow({ x, y: 100, width: 800, height: 500, frame: false, show: false, hasShadow: false, enableLargerThanScreen: true, webPreferences: { backgroundThrottling: false } })
  win.webContents.setAudioMuted(true)
  win.webContents.on('console-message', (e) => { if (e.message?.startsWith('{')) process.stdout.write(`${e.message}\n`) })
  const page = `<title>Find page</title><body style="margin:0"><div id=d style="height:500px;overflow:auto"></div><script>
    const n=${count}; d.innerHTML=Array.from({length:n},(_,i)=>i===Math.floor(n*.8)?'<h2>Hands-free</h2><label><input type=checkbox role=switch onchange="console.log(JSON.stringify({event:\\'pressed\\',what:\\'switch\\'}))">Dictate anywhere</label>':'<p>Part '+i+' of the page</p>').join('');
    let last=performance.now(),worst=0; setInterval(()=>{const t=performance.now();worst=Math.max(worst,t-last);last=t},4);
    window.stall=()=>{const w=worst;worst=0;return w}</script>`
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`)
  win.showInactive()
  win.setBounds({ x, y: 100, width: 800, height: 500 })
  setTimeout(() => say({ event: 'ready', pid: process.pid }), 900)
  process.stdin.on('data', async () => say({ event: 'stall', ms: await win.webContents.executeJavaScript('stall()') }))
})
