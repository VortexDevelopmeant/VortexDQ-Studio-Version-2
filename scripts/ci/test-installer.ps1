# Installs an earlier VortexDQ Studio, installs the new one over it the way an update does, and
# checks that the new one starts and keeps running, and removes the old 1.0 app if that was there.
param(
  [Parameter(Mandatory)] [ValidateSet('1.0.5.6', '1.22.8.0', '1.22.9.0', '1.23.1.0', '1.23.2.0')] [string] $From,
  [Parameter(Mandatory)] [string] $Installer,
  [Parameter(Mandatory)] [string] $OutputDirectory
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null

$site = 'https://vortexdq.com/projects/studio/download'
$oldFile = "VortexDQStudioSetup-$From-x64.exe"
$oldHash = @{
  '1.0.5.6'  = '34735aacccbf7fd8f56931d636ea729a6d57c0d60ceb3a54ac79125ec140d733'
  '1.22.8.0' = '6fb3c8ff15658a0bd4c4c7d00b8a10f14b0999b3001975dc0dd762d939dd7a45'
  '1.22.9.0' = 'c620d4475730e87c20fac90c2d9db1cea4bd5fabfe6f8d1c72d664580d23da40'
  '1.23.1.0' = '7f2e4d00ced033eeb9901bf323e1475f06f146fecc4ac3b84599a6e561ef7fc4'
  '1.23.2.0' = '2677ba4229eb5a5d21febdeeecda88c25765a4a591ab984445faf3f1083efdb8'
}[$From]
$isOldApp = $From -eq '1.0.5.6' # a different program with the same name
$oldApp = "$env:LOCALAPPDATA\Programs\VortexDQ Studio\VortexDQStudio.exe"
$newApp = "$env:ProgramFiles\VortexDQ Studio\VortexDQ Studio.exe"
$data = "$env:APPDATA\vortexdq-studio"

function Install([string] $file, [string[]] $arguments, [int] $minutes) {
  $process = Start-Process -FilePath $file -ArgumentList $arguments -PassThru
  $null = $process.Handle # keeps the exit code available
  if (-not $process.WaitForExit($minutes * 60000)) { throw "$file did not finish in $minutes minutes" }
  if ($process.ExitCode -ne 0) { throw "$file ended with code $($process.ExitCode)" }
}

function Save-Screenshot([string] $name) {
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $bitmap.Save((Join-Path $OutputDirectory "$name.png"))
  } catch {
    Write-Host "No screenshot: $_"
  }
}

function Wait-Log([string] $text, [int] $seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    # The app needs a moment to create its log, and Select-String fails on a missing file.
    if ((Test-Path "$data\app.log") -and
      (Select-String -Path "$data\app.log" -SimpleMatch $text -Quiet)) { return }
    if ($app.HasExited) { throw "The app closed (code $($app.ExitCode)) before logging: $text" }
    Start-Sleep -Seconds 2
  }
  throw "The app did not log this within $seconds seconds: $text"
}

function Invoke-Agent([string] $method, [hashtable] $params, [int] $seconds = 60) {
  $body = @{ jsonrpc = '2.0'; id = 1; method = $method; params = $params } | ConvertTo-Json -Depth 10
  $answer = Invoke-RestMethod 'http://127.0.0.1:17596/mcp' -Method Post -ContentType 'application/json' `
    -Headers @{ Authorization = 'Bearer ci-test' } -Body $body -TimeoutSec $seconds
  if ($answer.error) { throw "Agent: $method failed: $($answer.error.message)" }
  $answer.result
}

function Use-Tool([string] $name, [hashtable] $arguments = @{}, [int] $seconds = 60) {
  $result = Invoke-Agent 'tools/call' @{ name = $name; arguments = $arguments } $seconds
  if ($result.isError) { throw "Agent: $name failed: $($result.content[0].text)" }
  $result.content[0]
}

Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class Screens {
  delegate bool EnumProc(IntPtr window, IntPtr extra);
  struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr extra);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);

  // Every window of a program: visible, affinity (17 is left out of every copy of the screen), class, title
  public static string[] Windows(int program) {
    var found = new List<string>();
    EnumWindows((window, extra) => {
      uint process, affinity;
      GetWindowThreadProcessId(window, out process);
      if (process != program) return true;
      GetWindowDisplayAffinity(window, out affinity);
      var name = new StringBuilder(200);
      var title = new StringBuilder(200);
      GetClassName(window, name, 200);
      GetWindowText(window, title, 200);
      Rect r;
      GetWindowRect(window, out r);
      found.Add((IsWindowVisible(window) ? "visible" : "hidden") + "|" + affinity + "|" + name + "|" + title + "|" + r.Left + "," + r.Top + "," + (r.Right - r.Left) + "x" + (r.Bottom - r.Top));
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }

  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, int data, IntPtr extra);

  public static void PutBehind(IntPtr window, IntPtr other) { SetWindowPos(window, other, 0, 0, 0, 0, 0x13); }

  struct Point { public int X, Y; }
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);

  // In a window, from its top left corner
  public static void ClickIn(IntPtr window, int x, int y) {
    var point = new Point { X = x, Y = y };
    ClientToScreen(window, ref point);
    SetForegroundWindow(window);
    Click(point.X, point.Y);
  }

  public static void MoveTo(int x, int y) { SetCursorPos(x, y); }

  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    mouse_event(2, 0, 0, 0, IntPtr.Zero);
    mouse_event(4, 0, 0, 0, IntPtr.Zero);
  }

  // How much of a picture has a color of only full and empty parts, in percent. Four bytes per pixel.
  public static double Share(byte[] picture, bool red, bool green, bool blue) {
    int found = 0;
    for (int i = 0; i + 3 < picture.Length; i += 4)
      if (Is(picture[i], blue) && Is(picture[i + 1], green) && Is(picture[i + 2], red)) found++;
    return Math.Round(400.0 * found / picture.Length, 1);
  }

  static bool Is(byte part, bool full) { return full ? part > 235 : part < 20; }
}
'@

# Installs with the mouse, the way a person does. The other runs install silently, like updates do.
function Install-ByHand([string] $file) {
  $process = Start-Process -FilePath $file -PassThru
  $null = $process.Handle
  $deadline = (Get-Date).AddMinutes(15)
  do {
    Start-Sleep -Seconds 2
    $process.Refresh()
    if ((Get-Date) -gt $deadline -or $process.HasExited) { throw 'The installer has no window' }
  } until ($process.MainWindowHandle -ne 0)
  Start-Sleep -Seconds 4
  Save-Screenshot 'installer-1-start'
  [Screens]::ClickIn($process.MainWindowHandle, 450, 228)
  Start-Sleep -Seconds 6
  Save-Screenshot 'installer-2-installing'
  while (-not $process.HasExited) {
    if ((Get-Date) -gt $deadline) { throw 'The installer did not finish' }
    # The Close button. There is nothing in this place before the last page.
    Save-Screenshot 'installer-3-done'
    [Screens]::ClickIn($process.MainWindowHandle, 632, 260)
    if ($process.WaitForExit(8000)) { break }
    $process.Refresh()
  }
  if ($process.ExitCode -ne 0) { throw "The installer ended with code $($process.ExitCode)" }
}

# Copies the screen with Stream Proof on and off, with a pink window behind Studio and a cyan picture
# in the preview, which belongs to the video engine and not to Studio itself
function Test-StreamProof {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $behind = New-Object System.Windows.Forms.Form
  $behind.FormBorderStyle = 'None'
  $behind.BackColor = [System.Drawing.Color]::Magenta
  $behind.ShowInTaskbar = $false
  $behind.StartPosition = 'Manual'
  $behind.Bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $behind.Show()
  $app.Refresh()
  $studio = $app.MainWindowHandle

  Use-Tool 'create_scene' @{ name = 'Cyan' } | Out-Null
  Use-Tool 'switch_scene' @{ scene = 'Cyan' } | Out-Null
  Use-Tool 'add_source' @{ type = 'color_source'; name = 'Cyan color'; settings = @{ color = 4294967040; width = 1920; height = 1080 } } | Out-Null

  function Measure-Screen([string] $name) {
    [Screens]::PutBehind($behind.Handle, $studio)
    foreach ($i in 1..20) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 100 }
    Save-Screenshot $name
    $picture = New-Object System.Drawing.Bitmap (Join-Path $OutputDirectory "$name.png")
    $all = New-Object System.Drawing.Rectangle 0, 0, $picture.Width, $picture.Height
    $bits = $picture.LockBits($all, 'ReadOnly', 'Format32bppArgb')
    $bytes = New-Object byte[] ($bits.Stride * $bits.Height)
    [System.Runtime.InteropServices.Marshal]::Copy($bits.Scan0, $bytes, 0, $bytes.Length)
    $picture.UnlockBits($bits)
    $picture.Dispose()
    @{ pink = [Screens]::Share($bytes, $true, $false, $true); preview = [Screens]::Share($bytes, $false, $true, $true) }
  }
  function Get-StudioWindows { [Screens]::Windows($app.Id) | Where-Object { $_ -match '\|Chrome_WidgetWin_1\|' } }

  try {
    # The setting was saved before Studio started, so its windows are hidden from the start
    $atStart = Measure-Screen 'stream-proof-start'
    $hidden = Get-StudioWindows
    Use-Tool 'set_stream_proof' @{ on = $false } | Out-Null
    $off = Measure-Screen 'stream-proof-off'
    $shown = Get-StudioWindows
    Use-Tool 'set_stream_proof' @{ on = $true } | Out-Null
    $on = Measure-Screen 'stream-proof-on'
    $hiddenAgain = Get-StudioWindows
    Use-Tool 'set_stream_proof' @{ on = $false } | Out-Null
    $offAgain = Measure-Screen 'stream-proof-off-again'

    # The way a person does it. First closes the tip that covers the switches at the top.
    $clicked = $null
    $hint = $null
    if ($env:SLD_TESTS_SKIP_ONBOARDING) {
      [Screens]::Click(938, 52)
      $null = Measure-Screen 'stream-proof-switches'
      [Screens]::Click(753, 52)
      $clicked = Measure-Screen 'stream-proof-clicked'
      # The hint of a button is a window of its own, and must not be in the picture either
      [Screens]::MoveTo(947, 52)
      $hint = Measure-Screen 'stream-proof-hint'
      Use-Tool 'set_stream_proof' @{ on = $false } | Out-Null
    }
    Use-Tool 'switch_scene' @{ scene = 'Scene' } | Out-Null
    Use-Tool 'remove_scene' @{ scene = 'Cyan' } | Out-Null
  } finally {
    $behind.Close()
  }
  $report = "Stream Proof, windows at the start:`n$($hidden -join "`n")`nWindows when off:`n$($shown -join "`n")`nWindows when on again:`n$($hiddenAgain -join "`n")"
  $report += "`nStream Proof: at the start, off, on: behind Studio $($atStart.pink)%, $($off.pink)%, $($on.pink)%; preview $($atStart.preview)%, $($off.preview)%, $($on.preview)%"
  $report += "`nOff again: $($offAgain.pink)%, preview $($offAgain.preview)%; clicked on: $($clicked.pink)%, preview $($clicked.preview)%; mouse on a button: $($hint.pink)%"
  Write-Host $report
  $report | Out-File "$OutputDirectory\stream-proof.txt"
  $open = @(@($hidden) + @($hiddenAgain) | Where-Object { $_ -match '^visible\|' -and $_ -notmatch '\|17\|' })
  if ($open) { throw "Stream Proof: this window is not hidden: $($open[0])" }
  if (-not @($hidden | Where-Object { $_ -match '^visible\|17\|' })) { throw 'Stream Proof: Studio has no hidden window' }
  if (@($shown | Where-Object { $_ -match '^visible\|17\|' })) { throw 'Stream Proof: a window is still hidden after turning it off' }
  if ($clicked -and ($clicked.pink -lt 85 -or $clicked.preview -gt 0)) { throw "Stream Proof: clicking the switch did not hide Studio ($($clicked.pink)%, $($clicked.preview)%)" }
  if ($clicked -and ([Math]::Min($clicked.pink, $hint.pink) -lt $on.pink - 0.5)) { throw "Stream Proof: the hint of a button is in the picture ($($clicked.pink)%, $($hint.pink)% instead of $($on.pink)%)" }
  if ($offAgain.pink -gt 40) { throw "Stream Proof: Studio did not come back ($($offAgain.pink)%)" }
  if ($off.pink -gt 40) { throw "Stream Proof: Studio does not cover the screen when off ($($off.pink)%)" }
  if ($atStart.pink -lt 85 -or $on.pink -lt 85) { throw "Stream Proof: Studio is still in the picture ($($atStart.pink)%, $($on.pink)%)" }
  if ($atStart.preview -gt 0 -or $on.preview -gt 0) { throw "Stream Proof: the preview is still in the picture ($($atStart.preview)%, $($on.preview)%)" }
  if ($env:SLD_TESTS_SKIP_ONBOARDING -and $off.preview -lt 2) { throw "Stream Proof: the preview was not there to test ($($off.preview)%)" }
}

# Works in the app the way an AI agent does, and puts our filters on a painting.
function Test-Agent {
  $server = Invoke-Agent 'initialize' @{ protocolVersion = '2025-06-18' }
  Write-Host "Agent connected to $($server.serverInfo.name) $($server.serverInfo.version)"
  Write-Host (Use-Tool 'get_status').text
  Use-Tool 'create_scene' @{ name = 'Agent test' } | Out-Null
  Use-Tool 'switch_scene' @{ scene = 'Agent test' } | Out-Null

  $picture = (Resolve-Path 'native/camera-filters/test/painting.jpg').Path
  $names = @{}
  foreach ($filter in 'vortexdq_face_filter', 'vortexdq_background_removal', 'vortexdq_camera_effects') {
    Use-Tool 'add_source' @{ type = 'image_source'; name = $filter; settings = @{ file = $picture } } | Out-Null
    $added = Use-Tool 'add_filter' @{ source = $filter; type = $filter }
    Write-Host "$filter added: $($added.text)"
    $names[$filter] = ($added.text | ConvertFrom-Json).name
    $x = @{ vortexdq_face_filter = 50; vortexdq_background_removal = 700; vortexdq_camera_effects = 1300 }[$filter]
    $placed = Use-Tool 'arrange_source' @{ source = $filter; x = $x; y = 50; height = 600 }
    Write-Host $placed.text
    Start-Sleep -Seconds 8
  }
  # One of each set of drawings, because each set is compiled by itself
  foreach ($effect in 27, 33, 46, 53) {
    Use-Tool 'update_filter' @{ source = 'vortexdq_face_filter'; filter = $names['vortexdq_face_filter']; settings = @{ effect = $effect } } | Out-Null
    Start-Sleep -Seconds 2
    $screenshot = Use-Tool 'take_screenshot'
    [IO.File]::WriteAllBytes("$OutputDirectory\face-$effect.jpg", [Convert]::FromBase64String($screenshot.data))
  }
  $screenshot = Use-Tool 'take_screenshot'
  [IO.File]::WriteAllBytes("$OutputDirectory\filters.jpg", [Convert]::FromBase64String($screenshot.data))

  $log = Get-ChildItem "$data\node-obs\logs\*.txt" | Sort-Object LastWriteTime | Select-Object -Last 1
  if (-not (Select-String -Path $log.FullName -SimpleMatch -Pattern '[vortexdq-camera-filters] loaded' -Quiet)) { throw 'The camera filters were not loaded' }
  $bad = @(Select-String -Path $log.FullName -Pattern 'camera-filters\].*(effects?:|steady mask:|Oops|crash|failed)')
  if ($bad) { throw "Camera filters: $($bad[0].Line)" }

  Use-Tool 'set_auto_director' @{ game = 'Agent test'; on = $true } | Out-Null
  Use-Tool 'set_auto_director' @{ on = $false } | Out-Null
  foreach ($filter in 'vortexdq_face_filter', 'vortexdq_background_removal', 'vortexdq_camera_effects') { Use-Tool 'remove_source' @{ source = $filter } | Out-Null }
  Use-Tool 'remove_scene' @{ scene = 'Agent test' } | Out-Null
  Write-Host 'Agent test passed'
}

# Lets Windows say something, and Studio write it down, translate it and make videos of it.
function Test-Videos {
  $work = Join-Path $env:RUNNER_TEMP 'videos'
  New-Item -ItemType Directory -Force -Path $work | Out-Null
  $tools = "$env:ProgramFiles\VortexDQ Studio\resources\app.asar.unpacked\node_modules\obs-studio-node"
  Add-Type -AssemblyName System.Speech
  $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $voice.SetOutputToWaveFile("$work\speech.wav")
  $voice.Speak('Hello everyone, and welcome to my stream. Today we are going to build a big house.')
  $voice.Dispose()
  & "$tools\ffmpeg.exe" -v error -y -loop 1 -framerate 60 -i native/camera-filters/test/painting.jpg -i "$work\speech.wav" `
    -vf 'scale=1280:720,format=yuv420p' -c:v libx264 -preset ultrafast -c:a aac -shortest "$work\recording.mp4"
  if ($LASTEXITCODE) { throw 'The test recording could not be made' }

  $clips = @(@{ file = "$work\recording.mp4"; end = 3 }, @{ file = "$work\recording.mp4"; start = 3; transition = 'fade'; look = 'warm' })
  $answer = Use-Tool 'edit_video' @{ clips = $clips; output = "$work\spoken.mp4"; captions = 'spoken'; title = 'Studio test' } 420
  Write-Host "Spoken captions: $($answer.text)"
  if ($answer.text -notmatch 'house') { throw "Speech was not understood: $($answer.text)" }
  $answer = Use-Tool 'edit_video' @{ clips = @(@{ file = "$work\recording.mp4" }); output = "$work\norwegian.mp4"; captions = 'nb'; quality = 720; fps = 30 } 420
  Write-Host "Norwegian captions: $($answer.text)"
  if ($answer.text -notmatch 'hus') { throw "Speech was not translated: $($answer.text)" }
  # Drawn by the graphics card, or by the processor on this computer without one
  $clips = @(
    @{ file = "$work\recording.mp4"; end = 2; effectNames = @('film', 'vignette', 'grain'); stabilize = $true; cleanSound = $true },
    @{ file = "$work\recording.mp4"; start = 2; end = 4; effectNames = @('oldfilm'); transition = 'clock' },
    @{ file = "$work\recording.mp4"; start = 4; end = 5; effectNames = @('glitch'); sound = 'tiny'; transition = 'whip-left' })
  $answer = Use-Tool 'edit_video' @{ clips = $clips; output = "$work\effects.mp4"; quality = 720; fps = 30; removeSilence = $true; credits = "# Thanks for watching`nEditor: Studio test" } 420
  Write-Host "Effects: $($answer.text)"
  $answer = Use-Tool 'make_vertical_clips' @{ file = "$work\recording.mp4"; count = 1; seconds = 5; captions = $true } 420
  Write-Host "Vertical clip: $($answer.text)"

  # Two people in the corners of something that moves
  & "$tools\ffmpeg.exe" -v error -y -loop 1 -framerate 30 -i native/camera-filters/test/painting.jpg `
    -filter_complex 'testsrc2=s=1280x720:r=30[game];[0:v]crop=iw*0.9:iw*0.9,split[a][b];[a]scale=240:240[a];[b]scale=200:200[b];[game][a]overlay=0:0[c];[c][b]overlay=W-w:H-h,format=yuv420p' `
    -t 6 -c:v libx264 -preset ultrafast "$work\game.mp4"
  if ($LASTEXITCODE) { throw 'The test game could not be made' }
  $answer = Use-Tool 'edit_video' @{ clips = @(@{ file = "$work\game.mp4"; fit = 'camera' }); output = "$work\cameras.mp4"; shape = '9:16'; quality = 720; fps = 30 } 420
  Write-Host "Cameras: $($answer.text)"
  if (($answer.text -replace '\s') -notmatch '"cameras":\[2\]') { throw "Not both cameras were found: $($answer.text)" }

  $vertical = (Get-ChildItem "$work\Vertical clips\*.mp4").FullName
  $wanted = @{ "$work\spoken.mp4" = '1920,1080,60/1'; "$work\norwegian.mp4" = '1280,720,30/1'; $vertical = '1080,1920,60/1'; "$work\effects.mp4" = '1280,720,30/1'; "$work\cameras.mp4" = '720,1280,30/1' }
  foreach ($file in $wanted.Keys) {
    $found = & "$tools\ffprobe.exe" -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate -of csv=p=0 $file
    if ("$found".Trim() -ne $wanted[$file]) { throw "$file is $found instead of $($wanted[$file])" }
    $name = [IO.Path]::GetFileNameWithoutExtension($file)
    & "$tools\ffmpeg.exe" -v error -y -ss 1 -i $file -frames:v 1 "$OutputDirectory\video-$name.jpg"
  }

  Use-Tool 'add_source' @{ type = 'ffmpeg_source'; name = 'Voice'; settings = @{ local_file = "$work\speech.wav"; looping = $true } } | Out-Null
  $voiceFilter = ((Use-Tool 'add_filter' @{ source = 'Voice'; type = 'vortexdq_voice' }).text | ConvertFrom-Json).name
  foreach ($kind in 0..21) {
    Use-Tool 'update_filter' @{ source = 'Voice'; filter = $voiceFilter; settings = @{ effect = $kind } } | Out-Null
    Start-Sleep -Milliseconds 300
  }
  Use-Tool 'remove_source' @{ source = 'Voice' } | Out-Null

  # There is no microphone here, so this ends with a clear problem instead of subtitles
  Write-Host "Subtitles: $((Use-Tool 'set_subtitles' @{ on = $true; shown = 'nb' } 120).text)"
  Use-Tool 'set_subtitles' @{ on = $false } | Out-Null
  # Windows needs a moment to close a program that has a lot of memory
  Get-Process -Name 'whisper-server' -ErrorAction Ignore | Wait-Process -Timeout 15 -ErrorAction Ignore
  if (Get-Process -Name 'whisper-server' -ErrorAction Ignore) { throw 'Speech recognition is still running' }

  # Turned off again while it is still starting, it must not stay behind either
  Invoke-Agent 'tools/call' @{ name = 'set_subtitles'; arguments = @{ on = $true; shown = 'nb'; wait = $false } } | Out-Null
  Use-Tool 'set_subtitles' @{ on = $false } | Out-Null
  Start-Sleep -Seconds 5
  if (Get-Process -Name 'whisper-server' -ErrorAction Ignore) { throw 'Speech recognition started after it was turned off' }
  Write-Host 'Video test passed'
}

$old = Join-Path $env:RUNNER_TEMP $oldFile
# A download that breaks off half way continues where it was
curl.exe --fail --silent --show-error --location --retry 8 --retry-all-errors --retry-delay 3 -C - -o $old "$site/$oldFile"
if ($LASTEXITCODE) { throw "$oldFile could not be downloaded" }
if ((Get-FileHash $old -Algorithm SHA256).Hash -ne $oldHash) { throw 'Unexpected old installer' }
if ($isOldApp) {
  Install $old @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') 10
  if (-not (Test-Path $oldApp)) { throw 'The old app was not installed' }
} else {
  Install $old @('/S') 15
  if (-not (Test-Path $newApp)) { throw "$From was not installed" }
}
Write-Host "$From installed"

if ($From -eq '1.23.2.0') { Install-ByHand $Installer } else { Install $Installer @('/S') 15 }
if (-not (Test-Path $newApp)) { throw 'The new app was not installed' }
$wanted = (Get-Content package.json -Raw | ConvertFrom-Json).version
$installed = (Get-Item $newApp).VersionInfo.FileVersion
if ($installed -notlike "$wanted*") { throw "Version $installed is installed instead of $wanted" }
Write-Host "New app installed: $installed"

try {
  # --skip-update: the live feed may already offer a newer version than the one being tested.
  $started = Get-Date
  $env:ELECTRON_ENABLE_LOGGING = '1'
  if ($From -ne '1.22.8.0') { $env:SLD_TESTS_SKIP_ONBOARDING = '1' } # one run keeps the welcome screen
  $env:VORTEXDQ_STUDIO_AGENT_KEY = 'ci-test' # lets this script work in the app like an AI agent
  New-Item -ItemType Directory -Force -Path $data | Out-Null
  [IO.File]::WriteAllText("$data\stream-proof.json", '{"on":true}')
  $app = Start-Process -FilePath $newApp -ArgumentList '--skip-update' -PassThru `
    -RedirectStandardOutput "$OutputDirectory\stdout.txt" -RedirectStandardError "$OutputDirectory\stderr.txt"
  $null = $app.Handle
  Wait-Log 'App init finished' 180
  Write-Host 'New app started'
  if ($isOldApp) {
    Wait-Log 'Removed the old VortexDQ Studio' 120
    if (Test-Path $oldApp) { throw 'The old app is still there' }
    Write-Host 'Old app removed'
  }

  Start-Sleep -Seconds 30
  $app.Refresh()
  if ($app.HasExited) { throw "The app closed by itself (code $($app.ExitCode))" }
  if (-not (Get-Process -Name obs64 -ErrorAction Ignore)) { throw 'The video engine is not running' }
  if (-not (Test-Path $newApp)) { throw 'Removing the old app also removed the new one' }

  if (-not (Test-Path "$env:ProgramFiles\VortexDQ Studio\shared-resources\game_capture_list.json")) {
    throw 'The game capture list is missing'
  }
  Test-StreamProof
  Test-Agent
  Test-Videos

  $problems = @(Select-String -Path "$data\app.log" -SimpleMatch '[error]')
  if ($problems) { throw "The app logged an error: $($problems[0].Line)" }

  $shortcut = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\VortexDQ Studio.lnk"
  if (-not (Test-Path $shortcut)) { throw 'The Start menu shortcut is missing' }

  # Not MainWindowTitle: that can be the hint of a button under the mouse
  $main = @([Screens]::Windows($app.Id) | Where-Object { $_ -match '^visible\|\d+\|Chrome_WidgetWin_1\|VortexDQ Studio' })
  Write-Host "Main window: $main"
  if (-not $main) { throw 'The main window is not visible' }
  if (Get-Process -Name 'crash-handler-process' -ErrorAction Ignore) { throw 'The Streamlabs crash program is running' }
  Save-Screenshot 'screen'

  # Last, because the app closes after it: a crash has to end at our own question
  Stop-Process -Name obs64 -Force
  Wait-Log 'Crash: The' 60
  Start-Sleep -Seconds 3
  Save-Screenshot 'crash'
  Write-Host 'PASSED'
} catch {
  # Shown on the run's page, where it can be read without signing in.
  Write-Host "::error::$($_.Exception.Message)"
  throw
} finally {
  Save-Screenshot 'end'
  Copy-Item "$data\app.log" $OutputDirectory -ErrorAction Ignore
  Copy-Item "$data\node-obs\logs" $OutputDirectory -Recurse -ErrorAction Ignore
  Copy-Item "$data\crash-handler.log" $OutputDirectory -ErrorAction Ignore
  Get-WinEvent -FilterHashtable @{ LogName = 'Application', 'System'; StartTime = $started } -ErrorAction Ignore |
    Where-Object { $_.LevelDisplayName -in 'Error', 'Warning' -or $_.ProviderName -match 'Error|SideBySide' } |
    Format-List TimeCreated, ProviderName, Message | Out-File "$OutputDirectory\windows-events.txt"
  Get-ChildItem $data -Recurse -File -ErrorAction Ignore |
    Select-Object -ExpandProperty FullName | Out-File "$OutputDirectory\data-files.txt"
  Get-Process | Sort-Object Name | Format-Table Id, Name, MainWindowTitle | Out-File "$OutputDirectory\processes.txt"
  if ($app -and -not $app.HasExited) { taskkill /PID $app.Id /T /F | Out-Null }
}
