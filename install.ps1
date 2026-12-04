# AwayRecap installer: sets up Vencord from source with AwayRecap and installs it into Discord.
# Run it again any time to update.
#   irm https://raw.githubusercontent.com/Sirrvin/AwayRecap/main/install.ps1 | iex

$ErrorActionPreference = "Stop"
$PluginRepo = "https://github.com/Sirrvin/AwayRecap"
$VencordDir = if ($env:AWAYRECAP_VENCORD_DIR) { $env:AWAYRECAP_VENCORD_DIR } else { Join-Path $env:USERPROFILE "Vencord" }

function Write-Step($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
function Test-Command($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }
function Update-SessionPath {
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}
function Invoke-Native {
    & $args[0] $args[1..($args.Length - 1)]
    if ($LASTEXITCODE -ne 0) { throw "'$($args -join ' ')' failed (exit code $LASTEXITCODE)" }
}
function Install-Tool($command, $wingetId, $label, [switch]$Optional) {
    if (Test-Command $command) { return }
    if (-not (Test-Command "winget")) {
        if ($Optional) { Write-Warning "$label is missing. Install it yourself to enable that feature."; return }
        throw "$label is missing and winget isn't available to install it. Install $label, then run this again."
    }
    Write-Step "Installing $label"
    winget install --id $wingetId -e --silent --accept-source-agreements --accept-package-agreements
    Update-SessionPath
    if (-not (Test-Command $command)) {
        if ($Optional) { Write-Warning "$label was installed but needs a new window. Audio recording will work after you restart Discord from a new session."; return }
        throw "$label was installed, but this window can't see it yet. Close PowerShell, open a new one and run the installer again."
    }
}

Write-Host "AwayRecap installer" -ForegroundColor Green

Install-Tool git "Git.Git" "Git"
Install-Tool node "OpenJS.NodeJS.LTS" "Node.js"
if (-not (Test-Command pnpm)) {
    Write-Step "Installing pnpm"
    Invoke-Native npm.cmd install -g pnpm
    Update-SessionPath
}
Install-Tool ffmpeg "Gyan.FFmpeg" "ffmpeg (used to save call audio)" -Optional

if (Test-Path (Join-Path $VencordDir "package.json")) {
    Write-Step "Using your existing Vencord source in $VencordDir"
} else {
    Write-Step "Downloading Vencord into $VencordDir"
    Invoke-Native git clone --depth 1 https://github.com/Vendicated/Vencord $VencordDir
}

$PluginDir = Join-Path $VencordDir "src\userplugins\awayRecap.discordDesktop"
if (Test-Path (Join-Path $PluginDir ".git")) {
    Write-Step "Updating AwayRecap"
    Invoke-Native git -C $PluginDir pull --ff-only
} else {
    if (Test-Path $PluginDir) { Remove-Item $PluginDir -Recurse -Force }
    Write-Step "Downloading AwayRecap"
    Invoke-Native git clone --depth 1 $PluginRepo $PluginDir
}

Push-Location $VencordDir
try {
    Write-Step "Installing Vencord's dependencies (this takes a minute)"
    Invoke-Native pnpm.cmd install --frozen-lockfile
    Write-Step "Building Vencord with AwayRecap"
    Invoke-Native pnpm.cmd build
    if (-not $env:AWAYRECAP_NO_INJECT) {
        Write-Step "Installing into Discord (pick your Discord in the window that opens)"
        Invoke-Native pnpm.cmd inject
    }
} finally {
    Pop-Location
}

Write-Host "`nDone! Fully quit Discord from the system tray and open it again." -ForegroundColor Green
Write-Host "AwayRecap is on by default. Look for the clock button in Discord's title bar." -ForegroundColor Green
