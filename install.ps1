# AppForge installer for Windows 10/11.
#
#   irm https://raw.githubusercontent.com/MateuszM02/AppForge/main/install.ps1 | iex
#
# or, from a downloaded copy (git clone or ZIP):
#
#   powershell -ExecutionPolicy Bypass -File AppForge\install.ps1
#
# What it does (nothing needs administrator rights):
#   1. Gets AppForge: uses the folder this script is in, else clones / downloads it to %LOCALAPPDATA%\AppForge\app (or $env:APPFORGE_HOME\app).
#   2. Puts a private Node.js 24 LTS in %LOCALAPPDATA%\AppForge\node (checked against nodejs.org's SHA-256 list);
#      your own Node, if any, is not touched.
#   3. Installs the dependencies and builds AppForge (only when the version changed).
#   4. Downloads the Camoufox browser (~300 MB) and the repo-search models: asks for a profile, small / balanced /
#      best (about 0.2 / 1.2 / 2.6 GB), showing the estimated search time here; Enter = best.
#   5. Adds the `appforge` command (%USERPROFILE%\.local\bin), installs PowerShell completions, and registers AppForge in VS Code and Claude Code.
#   6. Offers to install the GitHub CLI and log in (needed for repo_search).
# Safe to re-run to update. uninstall.ps1 removes it all again.
#
# Environment variables:
#   APPFORGE_HOME            override the base data/install directory
#   APPFORGE_MINIMAL=1       skip step 4 (downloads happen on first use or with `appforge setup`)
#   APPFORGE_MODELS=<name>   model profile for step 4 without asking: small, balanced or best
#   APPFORGE_AUTO_INSTALL=1  install the GitHub CLI without asking (and skip interactive prompts)
#   APPFORGE_NO_EXTRAS=1     never offer the GitHub CLI
#   APPFORGE_NO_REGISTER=1   do not change VS Code / Claude Code settings
#   APPFORGE_DIR             where to put AppForge when this script is not inside a copy of it
#   APPFORGE_REF             branch or tag to download (default main)

& {
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # Invoke-WebRequest is many times faster without the progress bar
# Ensure TLS 1.2 on Windows PowerShell 5.1 before any HTTPS request.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$repo = "MateuszM02/AppForge"
$ref = if ($env:APPFORGE_REF) { $env:APPFORGE_REF } else { "main" }
$safeRef = ($ref -replace '[^A-Za-z0-9._-]', '-')
$localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
$base = if ($env:APPFORGE_HOME) { $env:APPFORGE_HOME } else { Join-Path $localAppData "AppForge" }
$nodeDir = Join-Path $base "node"
$toolBin = Join-Path $env:USERPROFILE ".local\bin"

function Test-Command($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

function Read-Utf8Text([string]$path) {
    return [IO.File]::ReadAllText($path, [Text.UTF8Encoding]::new($false))
}

function Write-Utf8NoBom([string]$path, [string]$content) {
    $parent = Split-Path -Parent $path
    if ($parent -and -not (Test-Path $parent)) { New-Item -ItemType Directory -Force $parent | Out-Null }
    $tmp = "$path.tmp-$PID-$([Guid]::NewGuid().ToString('N').Substring(0, 6))"
    try {
        [IO.File]::WriteAllText($tmp, $content, [Text.UTF8Encoding]::new($false))
        if (Test-Path $path) {
            Move-Item -Path $tmp -Destination $path -Force
        } else {
            Move-Item -Path $tmp -Destination $path
        }
    } finally {
        if (Test-Path $tmp) { Remove-Item -Force $tmp -ErrorAction SilentlyContinue }
    }
}

function Swap-Directory([string]$src, [string]$dst) {
    $prev = "$dst.prev-$PID"
    if (Test-Path $prev) { Remove-Item -Recurse -Force $prev -ErrorAction SilentlyContinue }
    if (Test-Path $dst) { Move-Item -Path $dst -Destination $prev }
    try {
        Move-Item -Path $src -Destination $dst
        if (Test-Path $prev) { Remove-Item -Recurse -Force $prev -ErrorAction SilentlyContinue }
    } catch {
        if ((Test-Path $prev) -and -not (Test-Path $dst)) { Move-Item -Path $prev -Destination $dst -ErrorAction SilentlyContinue }
        throw
    }
}

function Get-CmdSafePath([string]$p) {
    if ($p -match '^[\x20-\x7E]+$') { return $p }
    if ($env:LOCALAPPDATA -and $p.StartsWith($env:LOCALAPPDATA, [StringComparison]::OrdinalIgnoreCase)) {
        return "%LOCALAPPDATA%" + $p.Substring($env:LOCALAPPDATA.Length)
    }
    if ($env:USERPROFILE -and $p.StartsWith($env:USERPROFILE, [StringComparison]::OrdinalIgnoreCase)) {
        return "%USERPROFILE%" + $p.Substring($env:USERPROFILE.Length)
    }
    try {
        $fso = New-Object -ComObject Scripting.FileSystemObject
        return $fso.GetFile($p).ShortPath
    } catch {
        return $p
    }
}

function Expand-ZipSafe([string]$zipPath, [string]$destDir) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if (Test-Path $destDir) { Remove-Item -Recurse -Force $destDir }
    New-Item -ItemType Directory -Force $destDir | Out-Null
    $destRoot = [IO.Path]::GetFullPath($destDir)
    if (-not $destRoot.EndsWith([IO.Path]::DirectorySeparatorChar.ToString())) {
        $destRoot += [IO.Path]::DirectorySeparatorChar
    }
    $archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        foreach ($entry in $archive.Entries) {
            if (-not $entry.FullName) { continue }
            $target = [IO.Path]::GetFullPath((Join-Path $destDir $entry.FullName))
            if (-not $target.StartsWith($destRoot, [StringComparison]::OrdinalIgnoreCase)) {
                throw "Refusing to extract unsafe archive entry: $($entry.FullName)"
            }
            if ($entry.FullName.EndsWith("/") -or $entry.FullName.EndsWith("\")) {
                if (-not (Test-Path $target)) { New-Item -ItemType Directory -Force $target | Out-Null }
                continue
            }
            $parent = Split-Path -Parent $target
            if ($parent -and -not (Test-Path $parent)) { New-Item -ItemType Directory -Force $parent | Out-Null }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
        }
    } finally {
        $archive.Dispose()
    }
}

# Runs a native program. Windows PowerShell 5.1 turns anything a program writes to stderr (git progress, npm
# warnings) into an error when output is captured, which "Stop" would make fatal; success is judged by
# $LASTEXITCODE instead. Output goes to the console, never into a function's return value.
function Invoke-Native([scriptblock]$run) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try { & $run 2>&1 | ForEach-Object { if ($_ -is [Management.Automation.ErrorRecord]) { Write-Host $_.Exception.Message } else { Write-Host $_ } } }
    finally { $ErrorActionPreference = $saved }
}

function Stop-PrivateNode {
    $prefix = $nodeDir
    if (-not $prefix.EndsWith("\")) { $prefix += "\" }
    $procs = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })
    foreach ($p in $procs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    }
    foreach ($p in $procs) {
        Wait-Process -Id $p.ProcessId -Timeout 5 -ErrorAction SilentlyContinue
    }
}

# Yes/no question (default yes). Never blocks when nobody can answer.
function Confirm-Step([string]$question) {
    if ($env:APPFORGE_AUTO_INSTALL -eq "1") { return $true }
    if ($env:CI -eq "1" -or $env:CI -eq "true") { return $false }
    if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) { return $false }
    $answer = Read-Host "$question [Y/n]"
    return -not ($answer -match "^\s*n(o)?\s*$")
}

# Make tools installed during this run visible without opening a new terminal.
function Update-SessionPath {
    $sep = [IO.Path]::PathSeparator
    $parts = @($toolBin)
    foreach ($scope in "Machine", "User") {
        $value = [Environment]::GetEnvironmentVariable("Path", $scope)
        if ($value) { $parts += $value -split [regex]::Escape($sep) }
    }
    $parts += $env:PATH -split [regex]::Escape($sep)
    $env:PATH = (($parts | Where-Object { $_ } | Select-Object -Unique) -join $sep)
}

function Get-AppDir {
    $here = $PSScriptRoot
    if ($here -and (Test-Path (Join-Path $here "package.json")) -and ((Read-Utf8Text (Join-Path $here "package.json")) -match '"name":\s*"appforge"')) {
        Write-Host "Using AppForge in $here"
        return $here
    }
    $dir = if ($env:APPFORGE_DIR) { $env:APPFORGE_DIR } else { Join-Path $base "app" }
    $parent = Split-Path -Parent $dir
    if ($parent -and -not (Test-Path $parent)) { New-Item -ItemType Directory -Force $parent | Out-Null }
    if (Test-Path (Join-Path $dir ".git")) {
        Write-Host "Updating AppForge in $dir (git pull)..."
        Invoke-Native { git -C $dir pull --ff-only }
        if ($LASTEXITCODE -ne 0) {
            # If history was rewritten, move a clean copy to the remote branch; refuse dirty trees.
            $saved = $ErrorActionPreference
            $ErrorActionPreference = "Continue"
            $dirty = (git -C $dir status --porcelain 2>$null)
            $statusCode = $LASTEXITCODE
            $ErrorActionPreference = $saved
            if ($statusCode -ne 0) { throw "git status failed in $dir" }
            if ($dirty) { throw "git pull failed in $dir (it has local changes: commit or remove them)" }
            Invoke-Native { git -C $dir fetch --depth 1 origin $ref }
            if ($LASTEXITCODE -eq 0) { Invoke-Native { git -C $dir checkout -q -B $ref FETCH_HEAD } }
            if ($LASTEXITCODE -ne 0) { throw "git pull failed in $dir" }
        }
    } elseif (Test-Command git) {
        Write-Host "Downloading AppForge to $dir (git clone)..."
        $tmpClone = Join-Path $parent ".appforge-clone-$PID"
        if (Test-Path $tmpClone) { Remove-Item -Recurse -Force $tmpClone }
        Invoke-Native { git clone --depth 1 --branch $ref "https://github.com/$repo.git" $tmpClone }
        if ($LASTEXITCODE -ne 0) { throw "git clone failed" }
        Stop-PrivateNode
        Swap-Directory $tmpClone $dir
    } else {
        Write-Host "Downloading AppForge to $dir..."
        $zip = Join-Path $parent ".appforge-$safeRef-$PID.zip"
        $tmp = Join-Path $parent ".appforge-$safeRef-unzip-$PID"
        try {
            Invoke-WebRequest "https://codeload.github.com/$repo/zip/$ref" -OutFile $zip -UseBasicParsing
            Expand-ZipSafe $zip $tmp
            $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
            if (-not $inner) { throw "Downloaded archive was empty" }
            Stop-PrivateNode
            Swap-Directory $inner.FullName $dir
        } finally {
            Remove-Item -Recurse -Force $tmp, $zip -ErrorAction SilentlyContinue
        }
    }
    return $dir
}

# Private Node.js 24 LTS. Re-used when it is already there and still a 24.x.
function Install-Node {
    $exe = Join-Path $nodeDir "node.exe"
    if (Test-Path $exe) {
        try {
            $v = (& $exe --version) 2>$null
            if ($LASTEXITCODE -eq 0 -and $v -match '^v24\.') { Write-Host "Node.js $v (private copy) is ready."; return $exe }
        } catch {
            # corrupt binary: re-download
        }
    }
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64" -or $env:PROCESSOR_ARCHITEW6432 -eq "ARM64") { "arm64" } else { "x64" }
    Write-Host "Downloading Node.js 24 LTS ($arch)..."
    $sums = (Invoke-WebRequest "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt" -UseBasicParsing).Content
    $matchLine = ($sums -split "\r?\n") | Where-Object { $_ -match "node-v24\.\d+\.\d+-win-$arch\.zip$" } | Select-Object -First 1
    if (-not $matchLine) { throw "Could not find a Node.js 24 LTS release on nodejs.org" }
    $parts = $matchLine.Trim() -split '\s+'
    $expected = $parts[0]
    $filename = $parts[1]
    $name = $filename -replace '\.zip$', ''
    $version = ($name -replace '^node-', '') -replace "-win-$arch$", ''
    if (-not (Test-Path $base)) { New-Item -ItemType Directory -Force $base | Out-Null }
    $zip = Join-Path $base ".node-$name-$PID.zip"
    $tmp = Join-Path $base ".node-new-$PID"
    try {
        Invoke-WebRequest "https://nodejs.org/dist/latest-v24.x/$filename" -OutFile $zip -UseBasicParsing
        $actual = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
        if (-not $expected -or $expected -ne $actual) { throw "Node.js download is corrupt (SHA-256 mismatch)" }
        Expand-ZipSafe $zip $tmp
        Stop-PrivateNode
        Swap-Directory (Join-Path $tmp $name) $nodeDir
    } finally {
        Remove-Item -Recurse -Force $tmp, $zip -ErrorAction SilentlyContinue
    }
    Write-Host "Node.js $version installed in $nodeDir"
    return $exe
}

function Get-Json([string]$file) {
    if (Test-Path $file) { return (Read-Utf8Text $file) | ConvertFrom-Json }
    return $null
}

# npm install + build, only when the version/commit/nodeMajor in the folder differs from the last build.
function Build-AppForge([string]$dir, [string]$node) {
    $pkg = Get-Json (Join-Path $dir "package.json")
    $built = Get-Json (Join-Path $dir "dist\build.json")
    $npm = Join-Path $nodeDir "node_modules\npm\bin\npm-cli.js"
    $env:CAMOFOX_SKIP_DOWNLOAD = "1"   # `appforge setup browser` downloads it below, with progress
    $env:PATH = "$nodeDir;$env:PATH"   # npm runs scripts with this node
    $wantNode = [int]((& $node -p "process.versions.node.split('.')[0]") 2>$null)
    $wantCommit = $null
    if ((Test-Command git) -and (Test-Path (Join-Path $dir ".git"))) {
        $wantCommit = ((git -C $dir rev-parse HEAD) 2>$null)
        if ($LASTEXITCODE -ne 0) { $wantCommit = $null }
    }
    $commitOk = (-not $wantCommit) -or (-not $built.gitCommit) -or ($built.gitCommit -eq $wantCommit.Trim())
    $headlessOk = Test-Path (Join-Path $dir "dist\reporadar\headless.mjs")
    if ($built -and $built.version -eq $pkg.version -and $built.nodeMajor -eq $wantNode -and $commitOk -and $headlessOk -and (Test-Path (Join-Path $dir "node_modules"))) {
        Write-Host "AppForge $($pkg.version) is already built."
        return
    }
    $was = if ($built) { $built.version } else { "none" }
    Write-Host "Installing AppForge $($pkg.version) (built before: $was)..."
    Stop-PrivateNode
    Push-Location $dir
    try {
        Invoke-Native { & $node $npm ci --no-audit --no-fund --loglevel=error }
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
        Invoke-Native { & $node $npm run build --silent }
        if ($LASTEXITCODE -ne 0) { throw "build failed" }
    } finally { Pop-Location }
}

function Install-Shim([string]$dir, [string]$node) {
    New-Item -ItemType Directory -Force $toolBin | Out-Null
    $cli = Join-Path $dir "dist\server\src\cli.js"
    $cmdNode = Get-CmdSafePath $node
    $cmdCli = Get-CmdSafePath $cli
    $cmdBody = "@echo off`r`n`"$cmdNode`" `"$cmdCli`" %*`r`n"
    Write-Utf8NoBom (Join-Path $toolBin "appforge.cmd") $cmdBody
    $psNode = $node.Replace("'", "''")
    $psCli = $cli.Replace("'", "''")
    $psBody = "& '$psNode' '$psCli' @args`r`nexit `$LASTEXITCODE`r`n"
    Write-Utf8NoBom (Join-Path $toolBin "appforge.ps1") $psBody

    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = if ($userPath) { $userPath -split ";" | Where-Object { $_ } } else { @() }
    if ($parts -notcontains $toolBin) {
        [Environment]::SetEnvironmentVariable("Path", (($parts + $toolBin) -join ";"), "User")
        Write-Host "Added $toolBin to your PATH (new terminals will find 'appforge')."
    }
    Update-SessionPath

    # Install PowerShell completer when shipped in the repo.
    $srcComp = Join-Path $dir "completions\appforge-completer.ps1"
    if (Test-Path $srcComp) {
        $dstComp = Join-Path $base "completions\appforge-completer.ps1"
        Write-Utf8NoBom $dstComp (Read-Utf8Text $srcComp)
        $markerStart = "# >>> appforge:completion >>>"
        $markerEnd = "# <<< appforge:completion <<<"
        $escapedComp = $dstComp.Replace("'", "''")
        $block = "`r`n$markerStart`r`nif (Test-Path '$escapedComp') { . '$escapedComp' }`r`n$markerEnd`r`n"
        $docsDir = [Environment]::GetFolderPath('MyDocuments')
        if (-not $docsDir) { $docsDir = Join-Path $env:USERPROFILE "Documents" }
        $profileDirs = @((Join-Path $docsDir "WindowsPowerShell\Microsoft.PowerShell_profile.ps1"))
        $pwshProfile = Join-Path $docsDir "PowerShell\Microsoft.PowerShell_profile.ps1"
        if ((Test-Command pwsh) -or (Test-Path (Split-Path -Parent $pwshProfile)) -or (Test-Path $pwshProfile)) {
            $profileDirs += $pwshProfile
        }
        $ep = try { Get-ExecutionPolicy } catch { $null }
        if ($ep -eq "Restricted") {
            Write-Host "Note: PowerShell ExecutionPolicy is Restricted; run 'Set-ExecutionPolicy -Scope CurrentUser RemoteSigned' to enable profile completions."
        }
        foreach ($prof in $profileDirs) {
            $txt = if (Test-Path $prof) { Read-Utf8Text $prof } else { "" }
            if ($null -eq $txt) { $txt = "" }
            if ($txt -notmatch [regex]::Escape($markerStart)) {
                $prefix = if ($txt.TrimEnd()) { $txt.TrimEnd() } else { "" }
                Write-Utf8NoBom $prof ($prefix + $block)
            }
        }
    }
}

function Invoke-Extras {
    if ($env:APPFORGE_NO_EXTRAS -eq "1") { return }
    if (-not (Test-Command gh)) {
        Write-Host ""
        Write-Host "The GitHub CLI (gh) is not installed. repo_search needs a GitHub login (5,000 requests an hour instead of 60);"
        Write-Host "the rest of AppForge works without it. You can also set a GITHUB_TOKEN environment variable instead."
        if ((Test-Command winget) -and (Confirm-Step "Install the GitHub CLI now?")) {
            Invoke-Native { winget install --id GitHub.cli -e --source winget --silent --accept-package-agreements --accept-source-agreements }
            Update-SessionPath
            $ghDir = Join-Path $env:ProgramFiles "GitHub CLI"
            if (Test-Path $ghDir) { $env:PATH = "$ghDir;$env:PATH" }
        } elseif (-not (Test-Command winget)) {
            Write-Host "Install it from https://cli.github.com, then run: gh auth login"
        }
    }
    if ((Test-Command gh) -and -not $env:GITHUB_TOKEN) {
        Invoke-Native { gh auth status *> $null }
        if ($LASTEXITCODE -ne 0) {
            Write-Host ""
            if ($env:APPFORGE_AUTO_INSTALL -eq "1") {
                Write-Host "Run 'gh auth login' to let repo_search use your GitHub account."
            } elseif (Confirm-Step "Log in to GitHub now? (opens your browser; read-only use)") {
                $saved = $ErrorActionPreference; $ErrorActionPreference = "Continue"   # interactive: keeps the console
                gh auth login --web --git-protocol https
                $ErrorActionPreference = $saved
                if ($LASTEXITCODE -ne 0) { Write-Warning "Login did not finish. Run 'gh auth login' later." }
            } else {
                Write-Host "Skipped. Run 'gh auth login' later to use repo_search."
            }
        }
    }
}

$dir = Get-AppDir
$node = Install-Node
Build-AppForge $dir $node
Install-Shim $dir $node

if ($env:APPFORGE_MINIMAL -ne "1") {
    $cli = Join-Path $dir "dist\server\src\cli.js"
    Invoke-Native { & $node $cli setup browser }
    $failed = $LASTEXITCODE -ne 0
    $saved = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try { & $node $cli setup models } finally { $ErrorActionPreference = $saved }
    if ($failed -or $LASTEXITCODE -ne 0) { Write-Warning "Some downloads failed; retry later with: appforge setup" }
}

Invoke-Extras

if ($env:APPFORGE_NO_REGISTER -ne "1") {
    Write-Host ""
    Invoke-Native { & $node (Join-Path $dir "dist\server\src\cli.js") register all }
}

Write-Host ""
Invoke-Native { & $node (Join-Path $dir "dist\server\src\cli.js") doctor --fix }
Write-Host ""
Write-Host "Done. Open VS Code (or Claude Code), start a chat in agent mode and ask, e.g.:"
Write-Host "  'Use AppForge to find an open-source habit tracker I can extend.'"
Write-Host "In VS Code you may need to confirm the AppForge server once (Extensions view > MCP SERVERS, or the chat tools menu)."
}
