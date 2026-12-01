#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Validate a locally assembled Android release APK without a device.
.DESCRIPTION
    Reads APK metadata through the installed Android build-tools aapt2 binary.
    This proves artifact presence and identity only; it does not certify signing,
    installation, launch, rendering, accessibility, or store readiness.
#>
[CmdletBinding()]
param (
    [Parameter()]
    [ValidateNotNullOrEmpty()]
    [string]$ApkPath,

    [Parameter()]
    [ValidateNotNullOrEmpty()]
    [string]$ExpectedPackageName = 'com.barion.medstudy',

    [Parameter()]
    [ValidateNotNullOrEmpty()]
    [string]$ExpectedVersionName = '1.0.0',

    [Parameter()]
    [ValidateRange(1, 99)]
    [int]$ExpectedTargetSdk = 36
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Resolve-Aapt2Path {
    [OutputType([string])]
    param ()

    $sdkRoots = @()
    if ($env:ANDROID_HOME) { $sdkRoots += $env:ANDROID_HOME }
    if ($env:ANDROID_SDK_ROOT) { $sdkRoots += $env:ANDROID_SDK_ROOT }
    if ($env:LOCALAPPDATA) { $sdkRoots += (Join-Path $env:LOCALAPPDATA 'Android\Sdk') }

    foreach ($sdkRoot in ($sdkRoots | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $sdkRoot -PathType Container)) { continue }
        $aapt2 = Get-ChildItem -LiteralPath (Join-Path $sdkRoot 'build-tools') -Directory -ErrorAction SilentlyContinue |
            Sort-Object -Property Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'aapt2.exe' } |
            Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
            Select-Object -First 1
        if ($aapt2) { return [System.IO.Path]::GetFullPath($aapt2) }
    }

    throw 'Android aapt2 executable not found. Install build-tools or set ANDROID_HOME/ANDROID_SDK_ROOT.'
}

function Invoke-Aapt2DumpBadging {
    [OutputType([pscustomobject])]
    param (
        [Parameter(Mandatory = $true)]
        [ValidateNotNullOrEmpty()]
        [string]$Aapt2Path,

        [Parameter(Mandatory = $true)]
        [ValidateNotNullOrEmpty()]
        [string]$ResolvedApkPath
    )

    $output = @(& $Aapt2Path 'dump' 'badging' $ResolvedApkPath 2>&1 | ForEach-Object { $_.ToString() })
    [PSCustomObject]@{
        ExitCode = [int]$LASTEXITCODE
        Output   = $output
    }
}

try {
    if ([string]::IsNullOrWhiteSpace($ApkPath)) {
        $ApkPath = Join-Path -Path $PSScriptRoot -ChildPath '..\android\app\build\outputs\apk\release\app-release.apk'
    }

    $resolvedApk = [System.IO.Path]::GetFullPath($ApkPath)
    if (-not (Test-Path -LiteralPath $resolvedApk -PathType Leaf)) {
        [PSCustomObject]@{
            Status  = 'BLOCKED_ARTIFACT'
            Reason  = 'release APK not found'
            ApkPath = $resolvedApk
        } | ConvertTo-Json -Depth 4 -Compress
        exit 2
    }

    $aapt2Path = Resolve-Aapt2Path
    $dump = Invoke-Aapt2DumpBadging -Aapt2Path $aapt2Path -ResolvedApkPath $resolvedApk
    if ($dump.ExitCode -ne 0) {
        throw "aapt2 badging failed: $($dump.Output -join ' ')"
    }

    $packageLine = $dump.Output | Where-Object { $_ -match "^package:" } | Select-Object -First 1
    $sdkLine = $dump.Output | Where-Object { $_ -match "^sdkVersion:" } | Select-Object -First 1
    $targetLine = $dump.Output | Where-Object { $_ -match "^targetSdkVersion:" } | Select-Object -First 1

    if ($packageLine -notmatch "name='([^']+)'\s+versionCode='([^']+)'\s+versionName='([^']+)'") {
        throw 'aapt2 output did not contain parseable package metadata'
    }
    $actualPackageName = $Matches[1]
    $actualVersionCode = $Matches[2]
    $actualVersionName = $Matches[3]
    if ($targetLine -notmatch "targetSdkVersion:'([^']+)'") {
        throw 'aapt2 output did not contain parseable target SDK metadata'
    }

    $actualTargetSdk = [int]$Matches[1]
    $sha256 = (Get-FileHash -LiteralPath $resolvedApk -Algorithm SHA256).Hash
    $apkInfo = Get-Item -LiteralPath $resolvedApk

    $mismatches = @()
    if ($actualPackageName -ne $ExpectedPackageName) { $mismatches += "package=$actualPackageName (expected $ExpectedPackageName)" }
    if ($actualVersionName -ne $ExpectedVersionName) { $mismatches += "versionName=$actualVersionName (expected $ExpectedVersionName)" }
    if ($actualTargetSdk -ne $ExpectedTargetSdk) { $mismatches += "targetSdk=$actualTargetSdk (expected $ExpectedTargetSdk)" }

    $result = [PSCustomObject]@{
        Status            = if ($mismatches.Count -eq 0) { 'RELEASE_ARTIFACT_PASS' } else { 'RELEASE_ARTIFACT_FAIL' }
        ApkPath           = $resolvedApk
        ApkBytes          = [int64]$apkInfo.Length
        Sha256            = $sha256
        Aapt2Path         = $aapt2Path
        PackageName       = $actualPackageName
        VersionCode       = $actualVersionCode
        VersionName       = $actualVersionName
        MinSdkVersion     = (($dump.Output | Where-Object { $_ -match "^minSdkVersion:" } | Select-Object -First 1) -replace ".*minSdkVersion:'([^']+)'.*", '$1')
        TargetSdkVersion  = $actualTargetSdk
        Mismatches        = @($mismatches)
        Scope             = 'Artifact metadata only; signing, install, launch, rendering, accessibility, and store readiness remain unverified.'
    }
    $result | ConvertTo-Json -Depth 4 -Compress

    if ($result.Status -ne 'RELEASE_ARTIFACT_PASS') { exit 3 }
}
catch {
    Write-Error $_
    exit 1
}
