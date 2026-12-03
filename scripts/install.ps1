param([switch]$DownloadTools, [switch]$Browser, [ValidateSet('native', 'auto', 'docker')][string]$Runner = 'native')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$projectRoot = Split-Path -Parent $PSScriptRoot
$toolsRoot = Join-Path $projectRoot '.tools'
$downloads = Join-Path $toolsRoot 'downloads'
$nodeRoot = Join-Path $toolsRoot 'node'
$compilerRoot = Join-Path $toolsRoot 'compiler'
New-Item -ItemType Directory -Path $downloads -Force | Out-Null

function Get-VerifiedFile([string]$Url, [string]$Destination, [string]$Sha256) {
    if ($Sha256 -notmatch '^[a-fA-F0-9]{64}$') { throw 'Missing or invalid upstream SHA256 digest.' }
    if (-not (Test-Path -LiteralPath $Destination) -or (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash -ine $Sha256) {
        Write-Host "Downloading $Url"
        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Destination -TimeoutSec 300
    }
    if ((Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash -ine $Sha256) { throw "SHA256 mismatch: $Destination" }
}

try {
    if (-not (Test-Path -LiteralPath (Join-Path $nodeRoot 'node.exe')) -or -not (Test-Path -LiteralPath (Join-Path $nodeRoot 'node_modules/npm/bin/npm-cli.js'))) {
        $candidateRoots = @()
        foreach ($name in @('node.exe', 'npm.cmd')) {
            $command = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue
            if ($command) { $candidateRoots += Split-Path $command.Source }
        }
        if ($env:ProgramFiles) { $candidateRoots += Join-Path $env:ProgramFiles 'nodejs' }
        $sourceNode = $null
        if (-not $DownloadTools) {
            foreach ($candidate in ($candidateRoots | Select-Object -Unique)) {
                $exe = Join-Path $candidate 'node.exe'
                if ((Test-Path -LiteralPath $exe) -and (Test-Path -LiteralPath (Join-Path $candidate 'node_modules/npm/bin/npm-cli.js'))) {
                    $version = & $exe --version
                    if ($LASTEXITCODE -eq 0 -and [version]($version.Trim() -replace '^v', '') -ge [version]'22.18.0') { $sourceNode = $candidate; break }
                }
            }
        }
        if ($sourceNode) {
            Write-Host "Copying portable Node.js from $sourceNode"
            New-Item -ItemType Directory -Path $nodeRoot -Force | Out-Null
            Get-ChildItem -LiteralPath $sourceNode -Force | Copy-Item -Destination $nodeRoot -Recurse -Force
        } else {
            if (-not [Environment]::Is64BitOperatingSystem) { throw 'Portable setup requires 64-bit Windows.' }
            $base = 'https://nodejs.org/dist/latest-v24.x/'
            $sums = (Invoke-WebRequest -UseBasicParsing -Uri ($base + 'SHASUMS256.txt') -TimeoutSec 60).Content
            $entry = [regex]::Match($sums, '(?m)^([a-f0-9]{64})\s+(node-v[\d.]+-win-x64\.zip)\s*$')
            if (-not $entry.Success) { throw 'Cannot locate official Node.js x64 ZIP checksum.' }
            $archive = Join-Path $downloads $entry.Groups[2].Value
            Get-VerifiedFile ($base + $entry.Groups[2].Value) $archive $entry.Groups[1].Value
            Expand-Archive -LiteralPath $archive -DestinationPath $downloads -Force
            $extracted = Join-Path $downloads ([IO.Path]::GetFileNameWithoutExtension($archive))
            New-Item -ItemType Directory -Path $nodeRoot -Force | Out-Null
            Get-ChildItem -LiteralPath $extracted -Force | Copy-Item -Destination $nodeRoot -Recurse -Force
        }
    }
    $agentNode = Join-Path $nodeRoot 'node.exe'
    $env:PATH = "$nodeRoot;$env:PATH"
    & $agentNode --version
    if ($LASTEXITCODE -ne 0) { throw 'Local Node.js failed.' }

    $compiler = Join-Path $compilerRoot 'bin/g++.exe'
    if (-not (Test-Path -LiteralPath $compiler)) {
        $sourceCompiler = $null
        if (-not $DownloadTools) {
            $candidates = @()
            $existing = Get-Command g++.exe -CommandType Application -ErrorAction SilentlyContinue
            if ($existing) { $candidates += $existing.Source }
            if ($env:ProgramFiles) { $candidates += Join-Path $env:ProgramFiles 'mingw64/bin/g++.exe' }
            foreach ($candidate in $candidates) {
                if (-not (Test-Path -LiteralPath $candidate)) { continue }
                $root = Split-Path (Split-Path $candidate)
                if ((Test-Path -LiteralPath (Join-Path $root 'include')) -and (Test-Path -LiteralPath (Join-Path $root 'lib'))) { $sourceCompiler = $root; break }
            }
        }
        if ($sourceCompiler) {
            Write-Host "Copying complete C++ toolchain from $sourceCompiler (may use about 1 GB)."
            New-Item -ItemType Directory -Path $compilerRoot -Force | Out-Null
            Get-ChildItem -LiteralPath $sourceCompiler -Force | Copy-Item -Destination $compilerRoot -Recurse -Force
        } else {
            $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/skeeto/w64devkit/releases/latest' -Headers @{ 'User-Agent' = 'mini-pi-agent-installer' } -TimeoutSec 60
            $asset = $release.assets | Where-Object { $_.name -match '^w64devkit-x64-.*\.exe$' } | Select-Object -First 1
            if (-not $asset -or $asset.digest -notmatch '^sha256:([a-f0-9]{64})$') { throw 'Cannot find w64devkit x64 executable with a published SHA256 digest.' }
            $digest = $Matches[1]
            $archive = Join-Path $downloads $asset.name
            Get-VerifiedFile $asset.browser_download_url $archive $digest
            $extractRoot = Join-Path $downloads ('extract-' + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Path $extractRoot -Force | Out-Null
            $extractor = Start-Process -FilePath $archive -ArgumentList @('-y', ('-o"' + $extractRoot + '"')) -PassThru -WindowStyle Hidden
            if (-not $extractor.WaitForExit(180000)) { $extractor.Kill(); throw 'Compiler extraction timed out.' }
            if ($extractor.ExitCode -ne 0) { throw 'Compiler extraction failed.' }
            $found = Get-ChildItem -LiteralPath $extractRoot -Filter 'g++.exe' -File -Recurse | Select-Object -First 1
            if (-not $found) { throw 'Extracted compiler was not found.' }
            $extractedCompiler = Split-Path (Split-Path $found.FullName)
            New-Item -ItemType Directory -Path $compilerRoot -Force | Out-Null
            Get-ChildItem -LiteralPath $extractedCompiler -Force | Copy-Item -Destination $compilerRoot -Recurse -Force
        }
    }
    $env:PATH = "$(Join-Path $compilerRoot 'bin');$env:PATH"
    & $compiler --version
    if ($LASTEXITCODE -ne 0) { throw 'Local compiler failed.' }

    Push-Location -LiteralPath $projectRoot
    try {
        $npm = Join-Path $nodeRoot 'node_modules/npm/bin/npm-cli.js'
        $managerRoot = Join-Path $toolsRoot 'package-manager'
        $pnpmCli = Join-Path $managerRoot 'node_modules/pnpm/bin/pnpm.cjs'
        if (-not (Test-Path -LiteralPath $pnpmCli)) {
            & $agentNode $npm install --prefix $managerRoot 'pnpm@11.25.0' --ignore-scripts --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw 'Local pnpm setup failed. Check network connectivity and run install.cmd again.' }
        }
        & $agentNode $pnpmCli install --frozen-lockfile --ignore-scripts --store-dir (Join-Path $projectRoot '.pnpm-store')
        if ($LASTEXITCODE -ne 0) { throw 'Project dependency install failed.' }
        if ($Browser) {
            $env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $toolsRoot 'browsers'
            & $agentNode 'node_modules/playwright/cli.js' install chromium
            if ($LASTEXITCODE -ne 0) { throw 'Chromium setup failed. Check the network and rerun install.cmd -Browser.' }
        }
        & $agentNode 'node_modules/typescript/bin/tsc' --noEmit
        if ($LASTEXITCODE -ne 0) { throw 'TypeScript check failed.' }
        $env:AGENT_CPP_COMPILER = $compiler
        & $agentNode 'scripts/check-local-environment.mjs'
        if ($LASTEXITCODE -ne 0) { throw 'C++ compilation/execution check failed.' }
        if (-not (Test-Path -LiteralPath '.env')) { Copy-Item -LiteralPath '.env.example' -Destination '.env' }
        $settings = @{ schemaVersion = 1; node = '.tools/node/node.exe'; compiler = '.tools/compiler/bin/g++.exe'; runner = $Runner; installedAt = [DateTime]::UtcNow.ToString('o') }
        $utf8 = New-Object System.Text.UTF8Encoding($false)
        [IO.File]::WriteAllText((Join-Path $toolsRoot 'environment.json'), ($settings | ConvertTo-Json), $utf8)
        Write-Host "Setup complete in $toolsRoot. Default runner: $Runner. Existing .env was preserved."
        Write-Host 'Native mode runs local programs without a full sandbox. No global PATH or registry changes were made.'
        Write-Host 'Fill DEEPSEEK_API_KEY in .env if needed, then run .\start.cmd.'
    } finally { Pop-Location }
} catch {
    [Console]::Error.WriteLine('Setup failed: ' + $_.Exception.Message)
    exit 1
}
