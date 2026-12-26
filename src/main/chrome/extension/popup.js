// The toolbar popup: is Helm connected, and the one-click Stop (or Resume).
const status = document.getElementById('status')
const stop = document.getElementById('stop')
const resume = document.getElementById('resume')

async function refresh() {
  const s = await chrome.runtime.sendMessage({ helm: 'status' })
  status.textContent = !s.configured
    ? 'Not set up yet. In Tinihero: Settings > Browser > Control your Chrome.'
    : !s.connected
      ? 'Waiting for Tinihero. Open Tinihero on this computer.'
      : s.stopped ? 'Stopped. Tinihero cannot act in Chrome until you resume.' : 'Connected. Tinihero can use your Chrome; its tabs are in the "Tinihero" group.'
  stop.hidden = !s.connected || s.stopped
  resume.hidden = !s.stopped
}

stop.addEventListener('click', async () => { await chrome.runtime.sendMessage({ helm: 'stop' }); await refresh() })
resume.addEventListener('click', async () => { await chrome.runtime.sendMessage({ helm: 'resume' }); await refresh() })
void refresh()
