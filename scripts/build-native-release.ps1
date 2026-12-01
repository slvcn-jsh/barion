#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Assemble and validate the local Android release APK.
.DESCRIPTION
    Runs the existing generated Gradle release task, then delegates artifact
    identity checks to verify-native-release.ps1. It does not prebuild, clean,
    sign, install, launch, or publish anything.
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
    [int]$NativeJobs = 1,

    [Parameter()]
    [switch]$SkipBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

try {
    $repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
    $androidRoot = Join-Path $repoRoot 'android'
    $gradleWrapper = Join-Path $androidRoot 'gradlew.bat'
    $memoryInit = Join-Path $PSScriptRoot 'android-memory.init.gradle'
    $verifier = Join-Path $PSScriptRoot 'verify-native-release.ps1'

    if (-not (Test-Path -LiteralPath $gradleWrapper -PathType Leaf)) {
        throw "Generated Android workspace is unavailable: $gradleWrapper"
    }
    if (-not (Test-Path -LiteralPath $verifier -PathType Leaf)) {
        throw "Release verifier is unavailable: $verifier"
    }

    if (-not $SkipBuild) {
        if (-not (Test-Path -LiteralPath $memoryInit -PathType Leaf)) {
            throw "Native memory configuration is unavailable: $memoryInit"
        }
        if (-not $env:ANDROID_HOME) {
            $localSdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
            if (-not (Test-Path -LiteralPath $localSdk -PathType Container)) {
                throw 'Set ANDROID_HOME to the installed Android SDK.'
            }
            $env:ANDROID_HOME = $localSdk
        }

        Push-Location -LiteralPath $androidRoot
        try {
            $arguments = @(
                ':app:assembleRelease', '--no-daemon', '--no-problems-report', '--build-cache',
                "--max-workers=$Workers", "-PreactNativeArchitectures=$Architecture",
                '--init-script', $memoryInit, "-PbarionNativeJobs=$NativeJobs",
                '-Pkotlin.compiler.execution.strategy=in-process',
                "-Dorg.gradle.jvmargs=-Xmx${HeapMiB}m -XX:MaxMetaspaceSize=512m"
            )
            & $gradleWrapper @arguments
            if ($LASTEXITCODE -ne 0) {
                throw "Gradle release build failed with exit code $LASTEXITCODE"
            }
        }
        finally {
            Pop-Location
        }
    }

    & (Get-Command pwsh -ErrorAction Stop).Source '-NoProfile' '-ExecutionPolicy' 'Bypass' '-File' $verifier
    if ($LASTEXITCODE -ne 0) {
        throw "Release artifact verification failed with exit code $LASTEXITCODE"
    }
}
catch {
    Write-Error $_
    exit 1
}
