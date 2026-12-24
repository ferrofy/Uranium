$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$sources = @(
    'main.c',
    'json_out.c',
    'json_in.c',
    'timer.c',
    'probe.c',
    'pvt_lock.c',
    'runner.c'
) | ForEach-Object { Join-Path $dir $_ }

$out = Join-Path $dir 'silent_runner.exe'
$staticArgs = @('-O2', '-Wall', '-Wextra', '-mwindows', '-static', '-o', $out) + $sources
$dynArgs = @('-O2', '-Wall', '-Wextra', '-mwindows', '-o', $out) + $sources

& gcc @staticArgs
if ($LASTEXITCODE -ne 0) {
    & gcc @dynArgs
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
}
Write-Output "Built $out"
