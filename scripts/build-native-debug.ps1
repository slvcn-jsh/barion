<#
.SYNOPSIS
    Assemble a local debug APK with bounded host resources.
.DESCRIPTION
    Uses an existing generated Android tree. Does not prebuild, clean,
    install, launch, sign with a production identity, or publish anything.
#>
[CmdletBinding()]
param (
    [Parameter()]
    [ValidateSet('arm64-v8a', 'x86_64')]
    [string]$Architecture = 'arm64-v8a',

    [Parameter()]
    [ValidateRange(1024, 4096)]
    [int]$HeapMiB = 1536,

    [Parameter()]
    [ValidateRange(1, 4)]
    [int]$Workers = 1,

    [Parameter()]
    [ValidateRange(1, 4)]
    [int]$NativeJobs = 1
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

try {
    $repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
    $androidRoot = Join-Path $repoRoot 'android'
    $wrapper = Join-Path $androidRoot 'gradlew.bat'
    $memoryInit = Join-Path $PSScriptRoot 'android-memory.init.gradle'
    if (-not (Test-Path -LiteralPath $wrapper -PathType Leaf)) {
        throw 'Generated Android workspace is missing. Review native edits before running Expo prebuild.'
    }
    if (-not (Test-Path -LiteralPath $memoryInit -PathType Leaf)) { throw 'Native memory configuration is unavailable.' }
    if (-not $env:ANDROID_HOME) {
        $localSdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
        if (-not (Test-Path -LiteralPath $localSdk -PathType Container)) { throw 'Set ANDROID_HOME to the installed Android SDK.' }
        $env:ANDROID_HOME = $localSdk
    }
    Push-Location -LiteralPath $androidRoot
    try {
        $arguments = @(
            ':app:assembleDebug', '--no-daemon', '--no-problems-report', '--build-cache',
            "--max-workers=$Workers", "-PreactNativeArchitectures=$Architecture",
            '--init-script', $memoryInit, "-PbarionNativeJobs=$NativeJobs",
            '-Pkotlin.compiler.execution.strategy=in-process',
            "-Dorg.gradle.jvmargs=-Xmx${HeapMiB}m -XX:MaxMetaspaceSize=512m"
        )
        & $wrapper @arguments
        if ($LASTEXITCODE -ne 0) { throw "Android debug assembly failed with exit code $LASTEXITCODE." }
    }
    finally { Pop-Location }

    $artifact = Join-Path $androidRoot 'app\build\outputs\apk\debug\app-debug.apk'
    if (-not (Test-Path -LiteralPath $artifact -PathType Leaf)) { throw 'Gradle finished without the expected debug APK.' }
    [PSCustomObject]@{
        Status = 'DEBUG_ARTIFACT_PASS'
        Architecture = $Architecture
        NativeCompileJobs = $NativeJobs
        Artifact = $artifact
        Sha256 = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
        Scope = 'Local debug compilation only; device behavior and production signing remain separate.'
    } | ConvertTo-Json -Compress
}
catch {
    Write-Error $_
    exit 1
}
