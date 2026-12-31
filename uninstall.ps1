# AppForge uninstaller for Windows: reverses install.ps1.
#
#   powershell -ExecutionPolicy Bypass -File AppForge\uninstall.ps1 [-Yes] [-KeepData] [-PurgeData] [-KeepBrowser] [-HomeDir DIR]
#   (or: irm https://raw.githubusercontent.com/MateuszM02/AppForge/main/uninstall.ps1 | iex)
#
# Always removes: the VS Code / Claude Code registrations, the `appforge` command, PowerShell completions, the private
# Node.js, the downloaded copy of AppForge, caches, models, browser profiles, and install-manifest.json.
# Keeps your memory and settings by default (asks [y/N], or pass -PurgeData). A folder you cloned yourself is left alone.

[CmdletBinding(PositionalBinding=$false)]
param(
    [Alias("y")]
    [switch]$Yes,
    [switch]$KeepData,
    [switch]$PurgeData,
    [switch]$KeepBrowser,
    [string]$HomeDir = "",
    [int]$SkipPid = 0
)

& {
$ErrorActionPreference = "Continue"
$autoYes = $Yes -or ($env:APPFORGE_AUTO_UNINSTALL -eq "1")
$localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
$base = if ($HomeDir) { $HomeDir } elseif ($env:APPFORGE_HOME) { $env:APPFORGE_HOME } else { Join-Path $localAppData "AppForge" }
$nodeDir = Join-Path $base "node"
$toolBin = Join-Path $env:USERPROFILE ".local\bin"

function Confirm-DefaultNo([string]$question) {
    if ($autoYes) { return $true }
    if ($env:CI -eq "1" -or $env:CI -eq "true") { return $false }
    if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) { return $false }
    $answer = Read-Host "$question [y/N]"
    return ($answer -match "^\s*y(es)?\s*$")
}

function Remove-IfThere([string]$path) {
    if (Test-Path $path) {
        Remove-Item -Recurse -Force $path -ErrorAction SilentlyContinue
        if (-not (Test-Path $path)) { Write-Host "Removed $path" }
        else { Write-Host "Deferred removal of locked path: $path" }
    }
}

function Read-Utf8Text([string]$path) {
    return [IO.File]::ReadAllText($path, [Text.UTF8Encoding]::new($false))
}

function Write-Utf8NoBom([string]$path, [string]$content) {
    $tmp = "$path.tmp-$PID-$([Guid]::NewGuid().ToString('N').Substring(0, 6))"
    try {
        [IO.File]::WriteAllText($tmp, $content, [Text.UTF8Encoding]::new($false))
        Move-Item -Path $tmp -Destination $path -Force
    } finally {
        if (Test-Path $tmp) { Remove-Item -Force $tmp -ErrorAction SilentlyContinue }
    }
}

# Where is the built CLI? The folder this script is in, else the downloaded copy.
$cli = $null
foreach ($d in @($PSScriptRoot, (Join-Path $base "app"))) {
    if ($d -and (Test-Path (Join-Path $d "dist\server\src\cli.js"))) { $cli = Join-Path $d "dist\server\src\cli.js"; break }
}
$node = Join-Path $nodeDir "node.exe"
if ($HomeDir) {
    Write-Host "Skipped client unregister, shim, and profile cleanup because -HomeDir was specified."
} elseif ($cli -and (Test-Path $node)) {
    & $node $cli unregister all
} else {
    Write-Host "AppForge's CLI is not there; remove 'appforge' from VS Code's mcp.json and 'claude mcp remove appforge' by hand if needed."
}

# Stop a running AppForge (its browser server too) so its files can be deleted.
$nodePrefix = $nodeDir
if (-not $nodePrefix.EndsWith("\")) { $nodePrefix += "\" }
$running = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($nodePrefix, [StringComparison]::OrdinalIgnoreCase) -and $_.ProcessId -ne $SkipPid })
foreach ($p in $running) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
foreach ($p in $running) { Wait-Process -Id $p.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }

if (-not $HomeDir) {
    Remove-IfThere (Join-Path $toolBin "appforge.cmd")
    Remove-IfThere (Join-Path $toolBin "appforge.ps1")
    if ((Test-Path $toolBin) -and -not (Get-ChildItem $toolBin -Force)) {
        Remove-Item $toolBin
        $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
        if ($userPath) {
            $remaining = @($userPath -split ";" | Where-Object { $_ -and $_ -ne $toolBin })
            $nextPath = if ($remaining.Count -gt 0) { $remaining -join ";" } else { $null }
            [Environment]::SetEnvironmentVariable("Path", $nextPath, "User")
        }
        Write-Host "Removed $toolBin from your PATH (it was empty)."
    }

    # Remove managed PowerShell completion blocks.
    $docsDirs = @([Environment]::GetFolderPath('MyDocuments'), (Join-Path $env:USERPROFILE "Documents")) | Where-Object { $_ } | Select-Object -Unique
    $profileDirs = @()
    foreach ($d in $docsDirs) {
        $profileDirs += (Join-Path $d "PowerShell\Microsoft.PowerShell_profile.ps1")
        $profileDirs += (Join-Path $d "WindowsPowerShell\Microsoft.PowerShell_profile.ps1")
    }
    foreach ($prof in $profileDirs) {
        if (Test-Path $prof) {
            $txt = Read-Utf8Text $prof
            if ($txt -match "(?s)# >>> appforge:completion >>>.*?# <<< appforge:completion <<<") {
                $cleaned = ($txt -replace "(?s)\r?\n?# >>> appforge:completion >>>.*?# <<< appforge:completion <<<\r?\n?", "`r`n").Trim()
                Write-Utf8NoBom $prof ($cleaned + $(if ($cleaned) { "`r`n" } else { "" }))
                Write-Host "Removed AppForge completion block from $prof"
            }
        }
    }
}

foreach ($sub in "app", "node", "cache", "models", "browser", "logs", "node-new", "completions", "install-manifest.json") {
    Remove-IfThere (Join-Path $base $sub)
}

$deletingData = $false
if ((Test-Path (Join-Path $base "memory")) -or (Test-Path (Join-Path $base "config.json"))) {
    if ($KeepData) {
        Write-Host "Kept $base\memory and config.json."
    } elseif ($PurgeData -or (-not $autoYes -and (Confirm-DefaultNo "Delete your AppForge memory and settings in $base?"))) {
        Remove-IfThere (Join-Path $base "memory")
        Remove-IfThere (Join-Path $base "config.json")
        $deletingData = $true
    } else {
        Write-Host "Kept $base\memory and config.json; pass -PurgeData to delete them."
    }
}

if (-not $HomeDir) {
    foreach ($name in [Environment]::GetEnvironmentVariables("User").Keys) {
        if ($name -like "APPFORGE_*") {
            if ($name -eq "APPFORGE_MEMORY_DIR") { continue }
            if (-not $deletingData -and $name -eq "APPFORGE_HOME") { continue }
            [Environment]::SetEnvironmentVariable($name, $null, "User")
            Write-Host "Removed environment variable $name"
        }
    }
}

$camoufox = Join-Path $localAppData "camoufox"
if (-not $KeepBrowser -and (Test-Path $camoufox) -and (Confirm-DefaultNo "Delete the Camoufox browser download ($camoufox, ~300 MB; other camofox tools use it too)?")) {
    Remove-IfThere $camoufox
}

if ((Test-Path $base) -and -not (Get-ChildItem $base -Force)) { Remove-Item $base }
if ($SkipPid -gt 0 -and (Test-Path $nodeDir)) {
    $escNode = $nodeDir.Replace("'", "''")
    $escBase = $base.Replace("'", "''")
    $psCleanup = "Start-Sleep -Seconds 2; Remove-Item -LiteralPath '$escNode' -Recurse -Force -ErrorAction SilentlyContinue; if ((Test-Path -LiteralPath '$escBase') -and -not (Get-ChildItem -LiteralPath '$escBase' -Force -ErrorAction SilentlyContinue)) { Remove-Item -LiteralPath '$escBase' -ErrorAction SilentlyContinue }"
    Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -ArgumentList "-NoProfile -Command `"$psCleanup`"" | Out-Null
}

Write-Host ""
if ($PSScriptRoot -and $PSScriptRoot -ne (Join-Path $base "app")) {
    Write-Host "AppForge is uninstalled. You can now delete the folder $PSScriptRoot."
} else {
    Write-Host "AppForge is uninstalled."
}
}
