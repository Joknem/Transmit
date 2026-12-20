param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][ValidateSet('portable', 'unpacked')][string]$Mode,
    [switch]$Preview
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath (Join-Path $project 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Unsupported version: $version" }
$current = [version]$version
$root = Join-Path $project 'out'
$output = (Resolve-Path -LiteralPath $OutputDirectory).Path
if ($output -notin @($root, (Join-Path $root $version))) { throw "Unexpected output: $output" }

function Assert-BuildPath([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.FullName -ne $root -and
        !$item.FullName.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Outside build output: $Path"
    }
    while ($item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked build path: $Path" }
        if ($item.FullName -eq $root) { return }
        if ($item -is [IO.DirectoryInfo]) { $item = $item.Parent } else { $item = $item.Directory }
    }
    throw "Invalid build path: $Path"
}

function Get-TransmitVersion([string]$Path) {
    Assert-BuildPath $Path
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($Path)
    if ($info.ProductName -ne 'Transmit' -or $info.ProductVersion -notmatch '^(\d+\.\d+\.\d+)(?:\.0)?$') {
        throw "Not a Transmit executable: $Path"
    }
    return [version]$Matches[1]
}

$unpacked = Join-Path $output 'win-unpacked'
$target = if ($Mode -eq 'portable') {
    Join-Path $output "Transmit $version.exe"
} else {
    Join-Path $unpacked 'Transmit.exe'
}
if ((Get-TransmitVersion $target) -ne $current) { throw "Wrong build version: $target" }
if ($Mode -eq 'portable') {
    $installer = Join-Path $output "Transmit Setup $version.exe"
    if ((Get-TransmitVersion $installer) -ne $current) { throw "Wrong installer version" }
}

# Both the original flat output and the newer version directories may be present.
$directories = @($root) + @(Get-ChildItem -LiteralPath $root -Directory | Where-Object {
    $_.Name -match '^\d+\.\d+\.\d+$' -and !($_.Attributes -band [IO.FileAttributes]::ReparsePoint)
} | Select-Object -ExpandProperty FullName)
$obsolete = @()
$oldBundles = @()
foreach ($directory in $directories) {
    foreach ($file in Get-ChildItem -LiteralPath $directory -File -Filter 'Transmit*.exe') {
        if ($file.Name -notmatch '^Transmit (?:Setup )?(\d+\.\d+\.\d+)\.exe$') { continue }
        $namedVersion = [version]$Matches[1]
        if ($directory -ne $root -and (Split-Path -Leaf $directory) -ne $namedVersion.ToString()) { continue }
        if ((Get-TransmitVersion $file.FullName) -ne $namedVersion) { continue }
        if ($namedVersion -gt $current) { throw "Newer build exists: $($file.FullName)" }
        if ($namedVersion -lt $current) { $obsolete += $file.FullName }
    }
    $bundle = Join-Path $directory 'win-unpacked'
    $executable = Join-Path $bundle 'Transmit.exe'
    if (!(Test-Path -LiteralPath $executable -PathType Leaf)) { continue }
    $found = Get-TransmitVersion $executable
    if ($found -gt $current) { throw "Newer build exists: $executable" }
    if ($found -eq $current) { continue }
    if ($directory -ne $root -and (Split-Path -Leaf $directory) -ne $found.ToString()) { continue }
    # Do not recursively remove a bundle containing links or extra user files.
    Assert-BuildPath $bundle
    $clean = Test-Path -LiteralPath (Join-Path $bundle 'resources\app.asar') -PathType Leaf
    foreach ($child in Get-ChildItem -LiteralPath $bundle -Recurse -Force) {
        $relative = $child.FullName.Substring($bundle.Length + 1)
        if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            !(Test-Path -LiteralPath (Join-Path $unpacked $relative))) {
            $clean = $false
            break
        }
    }
    if ($clean) { $oldBundles += $bundle } else { $obsolete += $executable }
}

$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$shell = New-Object -ComObject WScript.Shell
$linkPath = Join-Path $desktop "Transmit $version.lnk"
$oldTargets = $obsolete + @($oldBundles | ForEach-Object { Join-Path $_ 'Transmit.exe' })
$oldLinks = @()
foreach ($file in Get-ChildItem -LiteralPath $desktop -Filter 'Transmit*.lnk' -File) {
    $link = $shell.CreateShortcut($file.FullName)
    if ($file.FullName -eq $linkPath) {
        if ($link.TargetPath -notin @((Join-Path $output "Transmit $version.exe"), (Join-Path $unpacked 'Transmit.exe')) -and
            $link.TargetPath -notin $oldTargets) { throw "Shortcut already in use: $linkPath" }
    } elseif ($link.TargetPath -in $oldTargets) {
        $oldLinks += $file.FullName
    }
}

Write-Output "Shortcut: $linkPath -> $target"
if ($Preview) {
    $oldLinks + $obsolete + $oldBundles | ForEach-Object { Write-Output "Would remove: $_" }
    return
}

$shortcut = $shell.CreateShortcut($linkPath)
$shortcut.TargetPath = $target
$shortcut.WorkingDirectory = Split-Path -Parent $target
$shortcut.IconLocation = "$target,0"
$shortcut.Description = "Transmit $version"
$shortcut.Save()
if (!(Test-Path -LiteralPath $linkPath -PathType Leaf) -or
    $shell.CreateShortcut($linkPath).TargetPath -ne $target) { throw 'Shortcut verification failed' }

foreach ($file in $oldLinks) { Remove-Item -LiteralPath $file }
foreach ($file in $obsolete) {
    Assert-BuildPath $file
    Remove-Item -LiteralPath $file
    Write-Output "Removed: $file"
}
foreach ($bundle in $oldBundles) {
    Assert-BuildPath $bundle
    Remove-Item -LiteralPath $bundle -Recurse -Force
    Write-Output "Removed: $bundle"
}
