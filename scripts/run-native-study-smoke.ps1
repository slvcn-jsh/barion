#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Install and launch Barion debug APK on one attached Android target.
.DESCRIPTION
    Fail-closed native preflight. No attached target is a blocked validation
    result, never a pass. This script does not claim visual, touch, or
    accessibility coverage; it proves only install and launch reachability.
#>
[CmdletBinding()]
param (
    [Parameter()]
    [ValidateNotNullOrEmpty()]
    [string]$ApkPath,

    [Parameter()]
    [ValidateNotNullOrEmpty()]
    [ValidatePattern('^[A-Za-z0-9_\.]+$')]
    [string]$PackageName = 'com.barion.medstudy',

    [Parameter()]
    [ValidateNotNullOrEmpty()]
    [string]$Serial,

    [Parameter()]
    [ValidateRange(0, 300)]
    [int]$WaitSeconds = 2,

    [Parameter()]
    [ValidateRange(5, 300)]
    [int]$StartupTimeoutSeconds = 60,

    [Parameter()]
    [switch]$ListOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Resolve-AdbPath {
    [OutputType([string])]
    param ()

    $command = Get-Command -Name 'adb' -ErrorAction SilentlyContinue
    if ($null -ne $command -and $command.Source) {
        return [System.IO.Path]::GetFullPath($command.Source)
    }

    $candidates = @(
        (Join-Path -Path $env:LOCALAPPDATA -ChildPath 'Android\Sdk\platform-tools\adb.exe')
    )
    if ($env:ANDROID_HOME) {
        $candidates += Join-Path -Path $env:ANDROID_HOME -ChildPath 'platform-tools\adb.exe'
    }
    if ($env:ANDROID_SDK_ROOT) {
        $candidates += Join-Path -Path $env:ANDROID_SDK_ROOT -ChildPath 'platform-tools\adb.exe'
    }

    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return [System.IO.Path]::GetFullPath($candidate)
        }
    }

    throw 'Android adb executable not found. Install platform-tools or set ANDROID_HOME/ANDROID_SDK_ROOT.'
}

function Invoke-Adb {
    [OutputType([pscustomobject])]
    param (
        [Parameter(Mandatory = $true)]
        [ValidateNotNullOrEmpty()]
        [string[]]$Arguments
    )

    $output = @(& $script:AdbPath @Arguments 2>&1 | ForEach-Object { $_.ToString() })
    [PSCustomObject]@{
        ExitCode = [int]$LASTEXITCODE
        Output   = $output
    }
}

function Get-ReadyDevices {
    [OutputType([pscustomobject[]])]
    param ()

    $result = Invoke-Adb -Arguments @('devices')
    # A cold adb invocation can report daemon startup on stderr and briefly
    # return non-zero even though the daemon is starting successfully. Retry
    # only that bounded, local startup condition; real adb failures stay fatal.
    if ($result.ExitCode -ne 0 -and ($result.Output -join ' ') -match '(?i)daemon\s+(not running|started successfully|still starting)') {
        Start-Sleep -Milliseconds 250
        $result = Invoke-Adb -Arguments @('devices')
    }
    if ($result.ExitCode -ne 0) {
        throw "adb devices failed: $($result.Output -join ' ')"
    }

    foreach ($line in $result.Output) {
        if ($line -match '^([^\s]+)\s+device\s*$') {
            [PSCustomObject]@{ Serial = $Matches[1] }
        }
    }
}

function Get-StartupState {
    [OutputType([pscustomobject])]
    param (
        [Parameter(Mandatory = $true)]
        [ValidateNotNullOrEmpty()]
        [string]$DeviceSerial,

        [Parameter(Mandatory = $true)]
        [ValidateNotNullOrEmpty()]
        [string]$TargetPackage
    )

    $process = Invoke-Adb -Arguments @('-s', $DeviceSerial, 'shell', 'pidof', $TargetPackage)
    $activities = Invoke-Adb -Arguments @('-s', $DeviceSerial, 'shell', 'dumpsys', 'activity', 'activities')
    $foreground = [bool]($activities.Output -match "mResumedActivity=.*$TargetPackage")

    [PSCustomObject]@{
        ProcessAlive = ($process.ExitCode -eq 0 -and $process.Output.Count -gt 0)
        Foreground   = $foreground
        Process      = $process.Output -join ' '
    }
}

try {
    if ([string]::IsNullOrWhiteSpace($ApkPath)) {
        $ApkPath = Join-Path -Path $PSScriptRoot -ChildPath '..\android\app\build\outputs\apk\debug\app-debug.apk'
    }
    $script:AdbPath = Resolve-AdbPath
    $resolvedApk = [System.IO.Path]::GetFullPath($ApkPath)

    $devices = @(Get-ReadyDevices)
    if ($ListOnly) {
        $listResult = [PSCustomObject]@{
            Status = if ($devices.Count -gt 0) { 'READY' } else { 'BLOCKED_NO_DEVICE' }
            AdbPath = $script:AdbPath
            Devices = @($devices | ForEach-Object { $_.Serial })
        }
        Write-Output ($listResult | ConvertTo-Json -Depth 4 -Compress)
        if ($devices.Count -eq 0) { exit 2 }
        exit 0
    }

    if (-not (Test-Path -LiteralPath $resolvedApk -PathType Leaf)) {
        throw "APK not found: $resolvedApk"
    }

    if ($devices.Count -eq 0) {
        $blockedResult = [PSCustomObject]@{
            Status = 'BLOCKED_NO_DEVICE'
            Reason = 'adb reported no device in ready state'
            AdbPath = $script:AdbPath
            ApkPath = $resolvedApk
        }
        Write-Output ($blockedResult | ConvertTo-Json -Depth 4 -Compress)
        exit 2
    }

    if ($Serial) {
        $target = @($devices | Where-Object { $_.Serial -eq $Serial })
        if ($target.Count -ne 1) {
            $readySerials = @($devices | ForEach-Object { $_.Serial })
            throw "Requested serial '$Serial' is not in ready state. Ready devices: $($readySerials -join ', ')"
        }
        $selectedSerial = $Serial
    }
    elseif ($devices.Count -ne 1) {
        $readySerials = @($devices | ForEach-Object { $_.Serial })
        throw "Multiple ready devices detected. Re-run with -Serial. Devices: $($readySerials -join ', ')"
    }
    else {
        $selectedSerial = $devices[0].Serial
    }

    $install = Invoke-Adb -Arguments @('-s', $selectedSerial, 'install', '-r', $resolvedApk)
    if ($install.ExitCode -ne 0) {
        throw "APK install failed on '$selectedSerial': $($install.Output -join ' ')"
    }

    $launch = Invoke-Adb -Arguments @('-s', $selectedSerial, 'shell', 'am', 'start', '-n', "$PackageName/.MainActivity")
    if ($launch.ExitCode -ne 0) {
        throw "APK launch failed on '$selectedSerial': $($launch.Output -join ' ')"
    }

    if ($WaitSeconds -gt 0) {
        Start-Sleep -Seconds $WaitSeconds
    }

    $startupWatch = [System.Diagnostics.Stopwatch]::StartNew()
    $startupState = Get-StartupState -DeviceSerial $selectedSerial -TargetPackage $PackageName
    $processWasObserved = [bool]$startupState.ProcessAlive
    while (-not ($startupState.ProcessAlive -and $startupState.Foreground) -and $startupWatch.Elapsed.TotalSeconds -lt $StartupTimeoutSeconds) {
        Start-Sleep -Seconds 1
        $startupState = Get-StartupState -DeviceSerial $selectedSerial -TargetPackage $PackageName
        $processWasObserved = $processWasObserved -or [bool]$startupState.ProcessAlive
    }
    $startupWatch.Stop()

    $status = if ($startupState.ProcessAlive -and $startupState.Foreground) {
        'INSTALL_LAUNCH_PASS'
    }
    elseif ($processWasObserved -and -not $startupState.ProcessAlive) {
        'PROCESS_EXITED_DURING_STARTUP'
    }
    else {
        'STARTUP_TIMEOUT'
    }

    $launchResult = [PSCustomObject]@{
        Status                = $status
        Serial                = $selectedSerial
        PackageName           = $PackageName
        ApkPath               = $resolvedApk
        ProcessAlive          = [bool]$startupState.ProcessAlive
        ProcessOutput         = $startupState.Process
        Foreground             = [bool]$startupState.Foreground
        StartupElapsedSeconds = [math]::Round($startupWatch.Elapsed.TotalSeconds + $WaitSeconds, 1)
        StartupTimeoutSeconds = $StartupTimeoutSeconds
        Scope                 = 'Install and launch reachability only; visual, touch, safe-area, and accessibility coverage remain unverified.'
    }
    Write-Output ($launchResult | ConvertTo-Json -Depth 4 -Compress)

    if ($launchResult.Status -ne 'INSTALL_LAUNCH_PASS') { exit 3 }
}
catch {
    Write-Error $_
    exit 1
}
