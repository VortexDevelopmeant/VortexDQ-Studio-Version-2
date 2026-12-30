# Downloads the programs that recognise and translate speech into shared-resources/speech, from
# where they are packaged with Studio. Both are fixed versions, checked with their hash:
#   whisper.cpp 1.9.6 (MIT), and the translator of Firefox, @browsermt/bergamot-translator 0.4.9 (MPL-2.0)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$target = 'shared-resources/speech'
$work = Join-Path ([IO.Path]::GetTempPath()) "speech-$PID"
New-Item -ItemType Directory -Force -Path $work | Out-Null

function Get-Checked([string] $url, [string] $name, [string] $hash) {
  $file = Join-Path $work $name
  curl.exe --fail --silent --show-error --location --retry 8 --retry-all-errors --retry-delay 3 -o $file $url
  if ($LASTEXITCODE) { throw "$name could not be downloaded" }
  if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $hash) { throw "$name is not the expected file" }
  $file
}

$whisper = Get-Checked 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip' `
  'whisper.zip' 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b'
Expand-Archive $whisper "$work/whisper"
foreach ($name in 'whisper-server.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu-*.dll') {
  Copy-Item "$work/whisper/Release/$name" $target
}

$bergamot = Get-Checked 'https://registry.npmjs.org/@browsermt/bergamot-translator/-/bergamot-translator-0.4.9.tgz' `
  'bergamot.tgz' '9011be93222d839d7448ffdf00549d53ce8f541fd782ffc79779d1756397c41f'
tar -xzf $bergamot -C $work
if ($LASTEXITCODE) { throw 'The translator could not be unpacked' }
Copy-Item "$work/package/worker/bergamot-translator-worker.js" "$target/bergamot.js"
Copy-Item "$work/package/worker/bergamot-translator-worker.wasm" "$target/bergamot.wasm"

# The runtime of Visual C++ that whisper.cpp needs is installed by our installer, see installer.nsh
Remove-Item $work -Recurse -Force
Get-ChildItem $target | Format-Table Name, Length
& "$target/whisper-server.exe" --help *> $null
if ($LASTEXITCODE) { throw "Speech recognition does not start (code $LASTEXITCODE)" }
