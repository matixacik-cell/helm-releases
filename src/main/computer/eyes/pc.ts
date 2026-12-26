import { spawn as start, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'

/** A seeing model somewhere, while it is there. */
export interface EyesServer {
  readonly up: boolean
  readonly url: string
  readonly key: string
  start(): void
  stop(): void
}

const FOLDER = 'C:/helm-eyes'
const LOCK = 'C:/fern-work/gpu.lock'

// Runs on the PC for as long as this Helm keeps the connection. It listens on
// that machine only (the tunnel carries it here), writes no log, gives the card
// back the moment something else wants it and leaves nothing behind. The key
// comes in on stdin, so it is in no list of running programs. PowerShell gives
// stdin to $input only, so a second thread watches: it also ends everything
// when the line stays open but Helm has gone quiet. The load counts with the
// card's speed: an animated wallpaper is 30 % busy on a card that idles at a fifth.
// A window that opens is a short spike, a game is busy all the time: two calm
// readings in a row within three seconds are enough.
const SCRIPT = `
$ProgressPreference='SilentlyContinue'
$s=[hashtable]::Synchronized(@{beat=Get-Date;end=$false;done=$false})
$watch={ param($s)
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$d='${FOLDER}'; $lock='${LOCK}'; $p=$null; $mine=$false
function Say($t) { [Console]::Out.WriteLine($t); [Console]::Out.Flush() }
function Card { $c=(nvidia-smi --query-gpu=utilization.gpu,memory.used,clocks.gr,clocks.max.gr --format=csv,noheader,nounits).Split(',') | % { [int]$_ }; ,@(($c[0]*$c[2]/$c[3]),$c[1]) }
function Others { [bool](Get-Process blender,javaw,RobloxPlayerBeta -ErrorAction SilentlyContinue) }
try {
  $calm=0
  for($n=0; $n -lt 8 -and $calm -lt 2; $n++){
    if($n){ Start-Sleep -Milliseconds 300 }
    $was=Card
    if($was[1] -gt 3000 -or (Others)){ break }
    if($was[0] -gt 20){ $calm=0 } else { $calm++ }
  }
  if($calm -lt 2){ Say 'BUSY card'; return }
  if((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory -lt 14MB){ Say 'BUSY memory'; return }
  if(!(Test-Path "$d/bin/llama-server.exe")){ Say 'BUSY missing'; return }
  try { New-Item -ItemType Directory $lock | Out-Null; $mine=$true } catch { Say 'BUSY lock'; return }
  Set-Content "$lock/owner.txt" ('helm-eyes {0:HH:mm}' -f (Get-Date)); Set-Content "$lock/outdir.txt" $d
  $env:LLAMA_API_KEY=$s.key
  $a='-m',"$d/owl8.gguf",'--mmproj',"$d/owl8-eye.gguf",'-ngl','99','-c','8192','--parallel','1','--cache-ram','0','--host','127.0.0.1','--port',$s.port,'--no-webui','--no-slots','--log-disable','--image-min-tokens','256','--image-max-tokens','1024','--jinja'
  $p=Start-Process "$d/bin/llama-server.exe" -ArgumentList $a -PassThru -WindowStyle Hidden
  Set-Content "$lock/pid.txt" $p.Id
  $ready=$false; $used=0; $n=0
  while(!$p.HasExited -and !$s.end -and ((Get-Date)-$s.beat).TotalSeconds -lt 15){
    if(!$ready){
      try { if((Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 "http://127.0.0.1:$($s.port)/health").StatusCode -eq 200){ $ready=$true; $used=(Card)[1]; Say 'READY' } } catch {}
    } elseif(++$n % 8 -eq 0){
      Set-Content "$lock/heartbeat.txt" $s.beat
      if((Card)[1]-$used -gt 1500 -or (Others)){ Say 'BUSY taken'; break }
    }
    Start-Sleep -Milliseconds 250
  }
} catch { Say 'BUSY error' } finally {
  if($p -and !$p.HasExited){ Stop-Process -Id $p.Id -Force }
  if($mine){ Remove-Item $lock -Recurse -Force -ErrorAction SilentlyContinue }
  [Environment]::Exit(0)
} }
$input | % {
  if(!$s.key){
    $s.key,$s.port=$_.Split(' ')
    $null=[powershell]::Create().AddScript($watch).AddArgument($s).BeginInvoke()
  } elseif($_ -eq 'stop'){ $s.end=$true } else { $s.beat=Get-Date }
}
$s.end=$true
Start-Sleep 10
`

const GREY = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAUCAAAAADJ+mCTAAABZklEQVR42mNg4BCQUNAwsHDwCIhIyCioaOiYMGPBig07Dpy4cOPBiw8/GFh5RWVVdU1tXX1DY1NzS2tbe6fOXbp2696jZ6/effr2618GLiEpJS0jKyevoKikrKKqpq5Jsxat2rTr0KlLtx69+vSLiYFfXF5d39ze3T88Pj2/vL69f/r85eu37z9+/vr95++//2dnEJFR0TGxcfEJiUnJKalp6ZkyZ8maLXuOnLly58mbL39YeBgkFTUNLR09AyMTMwsrGzsnzly4cuPOgycv3nz48uNPRk5BBjk1PTM7N7+wuLS8srq2vmnzlq3btu/YuWv3nr379o+NT4xBWdvY2tk7ODo5u7i6uXvy7MWrN+8+fPry7cevP/9m5haWZsAXBKAgYsATBOAgYsATBOAgYsATBOAgYsATBOAgYsATBOAgYsATBOAgYsATBOAgYsATBOAgYsATBOAgYsATBOAgYsATBOAgAgAOaz7QcnjenAAAAABJRU5ErkJggg=='

/** A name ssh cannot take for an option. */
export const pcName = (value: string | undefined) => /^[a-z0-9_][\w.-]*(?:@[a-z0-9][\w.-]*)?$/i.test(value?.trim() ?? '') ? value!.trim() : undefined

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number }
    server.close(() => resolve(port))
  })
})

/** The seeing model on the user's own PC, over the connection the user already has to it. */
export class PcEyes implements EyesServer {
  up = false
  url = ''
  key = ''
  private child?: ChildProcess
  private beat?: NodeJS.Timeout
  private run = 0
  private tried = -Infinity

  constructor(private readonly pc: string, private readonly note: (line: string) => void = () => {},
    private readonly spawn: typeof start = start, private readonly request: typeof fetch = fetch) {}

  // A PC that is off, asleep or busy costs nothing: nobody waits for this.
  start() {
    if (this.child || performance.now() - this.tried < 60_000) return
    this.tried = performance.now()
    const run = ++this.run
    void freePort().then(port => {
      if (run === this.run) this.connect(port, run)
    }, () => undefined)
  }

  private connect(port: number, run: number) {
    this.key = randomBytes(24).toString('hex')
    this.url = 'http://127.0.0.1:' + port
    const child = this.child = this.spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', '-o', 'LogLevel=ERROR',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=2', '-o', 'ServerAliveCountMax=2',
      '-L', `127.0.0.1:${port}:127.0.0.1:${port}`, this.pc,
      'powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
    { stdio: ['pipe', 'pipe', 'ignore'] })
    let late = 0
    let ready = false
    const gone = () => {
      if (this.child !== child) return
      this.child = undefined
      this.up = false
      clearInterval(this.beat)
      this.note('eyes down')
    }
    child.once('error', gone)
    child.once('exit', gone)
    child.stdin!.on('error', () => undefined)
    child.stdin!.write(this.key + ' ' + port + '\n')
    createInterface({ input: child.stdout! }).on('line', line => {
      if (run !== this.run) return
      if (line === 'READY') {
        // The very first picture is slow. Let it be this grey one.
        void this.request(this.url + '/v1/chat/completions', {
          method: 'POST', headers: { authorization: 'Bearer ' + this.key, 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({ max_tokens: 1, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + GREY } }, { type: 'text', text: 'Hi' }] }] })
        }).then(r => r.arrayBuffer()).then(() => {
          if (this.child !== child) return
          this.up = ready = true
          this.note('eyes up')
        }, () => undefined)
      } else if (line.startsWith('BUSY')) {
        this.up = ready = false
        this.note('eyes ' + line.slice(0, 40))
      }
    })
    this.beat = setInterval(() => {
      child.stdin!.write('.\n')
      if (!ready) return
      // A PC that fell asleep is noticed here, not by a question that waits.
      void this.request(this.url + '/health', { signal: AbortSignal.timeout(900) }).then(r => r.ok, () => false).then(ok => {
        if (this.child !== child || !ready) return
        late = ok ? 0 : late + 1
        this.up = late < 2
      })
    }, 1000)
    this.beat.unref?.()
  }

  stop() {
    this.run++
    this.tried = -Infinity
    const child = this.child
    this.child = undefined
    this.up = false
    clearInterval(this.beat)
    if (!child) return
    child.stdin!.end('stop\n')
    setTimeout(() => child.kill(), 5000).unref?.()
  }
}
