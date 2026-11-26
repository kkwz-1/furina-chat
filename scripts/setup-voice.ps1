[CmdletBinding()]
param(
  [switch]$Repair,
  [switch]$Cpu,
  [switch]$ProbePython,
  [ValidateSet('turbo')]
  [string]$Model = 'turbo'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if (-not $env:LOCALAPPDATA) {
  throw 'LOCALAPPDATA is unavailable; the local voice runtime cannot be created.'
}

$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$requirementsPath = Join-Path $scriptDirectory 'voice_requirements.txt'
$helperPath = Join-Path $scriptDirectory 'voice_setup.py'
$sidecarPath = Join-Path $scriptDirectory 'voice_sidecar.py'
$runtimeRoot = Join-Path $env:LOCALAPPDATA 'ai-companion\voice-runtime'
$allowedRoot = [IO.Path]::GetFullPath(
  (Join-Path $env:LOCALAPPDATA 'ai-companion')
)
$resolvedRuntimeRoot = [IO.Path]::GetFullPath($runtimeRoot)
if (-not $resolvedRuntimeRoot.StartsWith(
  $allowedRoot + [IO.Path]::DirectorySeparatorChar,
  [StringComparison]::OrdinalIgnoreCase
)) {
  throw 'The voice runtime directory is outside the allowed location.'
}

foreach ($requiredFile in @($requirementsPath, $helperPath, $sidecarPath)) {
  if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
    throw "Missing setup resource: $requiredFile"
  }
}

function Test-Python311 {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Executable,
    [string[]]$PrefixArguments = @()
  )

  $previousErrorActionPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'SilentlyContinue'
    & $Executable @PrefixArguments -c `
      'import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 11) else 1)' `
      2>$null
    return ($LASTEXITCODE -eq 0)
  } finally {
    $ErrorActionPreference = $previousErrorActionPreference
  }
}

$bootstrapPython = $null
$bootstrapArguments = @()
$launcher = Get-Command py -CommandType Application -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($launcher -and (
  Test-Python311 -Executable $launcher.Source -PrefixArguments @('-3.11')
)) {
  $bootstrapPython = $launcher.Source
  $bootstrapArguments = @('-3.11')
}

if (-not $bootstrapPython) {
  $pathPython = Get-Command python -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($pathPython -and (Test-Python311 -Executable $pathPython.Source)) {
    $bootstrapPython = $pathPython.Source
  }
}

if (-not $bootstrapPython) {
  throw 'Python 3.11 was not found. Install Python 3.11 x64 first.'
}
if ($ProbePython) {
  Write-Output $bootstrapPython
  return
}

if ($Repair -and (Test-Path -LiteralPath $resolvedRuntimeRoot)) {
  Remove-Item -LiteralPath $resolvedRuntimeRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $resolvedRuntimeRoot -Force | Out-Null

$venvPath = Join-Path $resolvedRuntimeRoot 'venv'
$pythonPath = Join-Path $venvPath 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $pythonPath -PathType Leaf)) {
  & $bootstrapPython @bootstrapArguments -m venv $venvPath
  if ($LASTEXITCODE -ne 0) { throw 'Failed to create the Python virtual environment.' }
}

Write-Host 'Installing local voice dependencies...'
& $pythonPath -m pip install --disable-pip-version-check --upgrade pip
if ($LASTEXITCODE -ne 0) { throw 'Failed to upgrade pip.' }
& $pythonPath -m pip install --disable-pip-version-check -r $requirementsPath
if ($LASTEXITCODE -ne 0) { throw 'Failed to install local voice dependencies.' }

$helperArguments = @(
  $helperPath,
  '--runtime-root', $resolvedRuntimeRoot,
  '--sidecar', $sidecarPath,
  '--model', $Model
)
if ($Cpu) { $helperArguments += '--force-cpu' }
& $pythonPath @helperArguments
if ($LASTEXITCODE -ne 0) { throw 'Failed to download or validate the voice model.' }

$lockPath = Join-Path $resolvedRuntimeRoot 'installed-requirements.txt'
& $pythonPath -m pip freeze --all | Set-Content -LiteralPath $lockPath -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw 'Failed to record installed dependency versions.' }

Write-Host ''
Write-Host 'Furina local voice runtime is ready.' -ForegroundColor Green
Write-Host "Runtime manifest: $(Join-Path $resolvedRuntimeRoot 'runtime.json')"
Write-Host 'Reopen Settings and the app will discover this runtime automatically.'
