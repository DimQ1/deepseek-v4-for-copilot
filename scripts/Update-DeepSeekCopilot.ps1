[CmdletBinding(SupportsShouldProcess)]
param(
    [switch]$Insiders
)

$ErrorActionPreference = 'Stop'
$repository = 'DimQ1/deepseek-v4-for-copilot'
$extensionId = 'Vizards.deepseek-v4-for-copilot'
$cliName = if ($Insiders) { 'code-insiders' } else { 'code' }
$cli = Get-Command $cliName -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $cli) {
    throw "VS Code CLI '$cliName' was not found. Add it to PATH and try again."
}

$release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repository/releases/latest" -Headers @{
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
} -TimeoutSec 30
if ($release.tag_name -notmatch '^v(\d+\.\d+\.\d+)$') {
    throw "Unexpected GitHub release tag: '$($release.tag_name)'."
}
$version = [version]$Matches[1]

$installed = & $cli.Source --list-extensions --show-versions
if ($LASTEXITCODE -ne 0) {
    throw "VS Code could not list its installed extensions (exit code $LASTEXITCODE)."
}
foreach ($extension in $installed) {
    if ($extension -match ('^' + [regex]::Escape($extensionId) + '@(.+)$')) {
        if ([version]$Matches[1] -ge $version) {
            Write-Host "$extensionId $($Matches[1]) is up to date (GitHub: $version)."
            return
        }
    }
}

$assetName = "deepseek-v4-for-copilot-$version.vsix"
$assets = @($release.assets | Where-Object { $_.name -ceq $assetName })
if ($assets.Count -ne 1 -or $assets[0].digest -notmatch '^sha256:([a-f0-9]{64})$') {
    throw "GitHub release $($release.tag_name) does not contain a verified $assetName."
}
$expectedHash = $Matches[1]
if (-not $PSCmdlet.ShouldProcess($cliName, "Install $extensionId $version from GitHub Releases")) {
    return
}

$downloadUrl = "https://github.com/$repository/releases/download/$($release.tag_name)/$assetName"
$temporaryVsix = Join-Path ([IO.Path]::GetTempPath()) ("deepseek-" + [guid]::NewGuid().ToString('N') + '.vsix')
try {
    Invoke-WebRequest -Uri $downloadUrl -OutFile $temporaryVsix -UseBasicParsing -TimeoutSec 60
    if ((Get-FileHash -LiteralPath $temporaryVsix -Algorithm SHA256).Hash -ne $expectedHash) {
        throw "The SHA-256 checksum for $assetName does not match the GitHub release. Nothing was installed."
    }

    & $cli.Source --install-extension $temporaryVsix
    if ($LASTEXITCODE -ne 0) {
        throw "VS Code could not install $assetName (exit code $LASTEXITCODE)."
    }
    Write-Host "Installed $extensionId $version. Reload the VS Code window to use it."
} finally {
    if (Test-Path -LiteralPath $temporaryVsix) {
        Remove-Item -LiteralPath $temporaryVsix
    }
}
