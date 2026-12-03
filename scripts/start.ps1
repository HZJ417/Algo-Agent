$ErrorActionPreference = 'Stop'
$agentArguments = @($args)
$projectRoot = Split-Path -Parent $PSScriptRoot
$nodeCandidates = @()
$settingsFile = Join-Path $projectRoot '.tools/environment.json'
if (Test-Path -LiteralPath $settingsFile) {
    $settings = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
    $localNode = [IO.Path]::GetFullPath((Join-Path $projectRoot $settings.node))
    $localCompiler = [IO.Path]::GetFullPath((Join-Path $projectRoot $settings.compiler))
    $nodeCandidates += $localNode
    if (-not $env:AGENT_RUNNER) { $env:AGENT_RUNNER = $settings.runner }
    if (-not $env:AGENT_CPP_COMPILER) { $env:AGENT_CPP_COMPILER = $localCompiler }
    $env:PATH = "$(Split-Path $localNode);$(Split-Path $localCompiler);$env:PATH"
}
$nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
if ($nodeCommand) { $nodeCandidates += $nodeCommand.Source }
if ($env:ProgramFiles) {
    $nodeCandidates += Join-Path $env:ProgramFiles 'nodejs\node.exe'
}
if ($env:USERPROFILE) {
    $nodeCandidates += Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
}

$agentNode = $null
foreach ($candidate in ($nodeCandidates | Select-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
    try {
        $versionText = & $candidate --version
        if ($LASTEXITCODE -ne 0) { continue }
        $version = [version]($versionText.Trim() -replace '^v', '')
        if ($version -ge [version]'22.18.0') {
            $agentNode = $candidate
            break
        }
    } catch { continue }
}

if (-not $agentNode) {
    [Console]::Error.WriteLine('Node.js >= 22.18 was not found. Run install.cmd to configure the local environment.')
    exit 1
}

Push-Location -LiteralPath $projectRoot
try {
    & $agentNode '--env-file-if-exists=.env' 'src/cli.ts' @agentArguments
    $agentExitCode = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $agentExitCode
