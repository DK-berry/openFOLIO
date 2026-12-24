$ErrorActionPreference = 'Stop'
$installer = Get-ChildItem src-tauri/target/release/bundle/nsis/*.exe | Select-Object -First 1
$dir = Join-Path $env:RUNNER_TEMP 'of-test'
$proc = Start-Process -FilePath $installer.FullName -ArgumentList "/S /D=$dir" -Wait -PassThru
if ($proc.ExitCode -ne 0) { throw 'Install failed' }
$exe = (Get-ChildItem $dir -Filter "openfolio.exe" -Recurse | Select-Object -First 1).FullName
$notices = Get-ChildItem $dir -Recurse -Filter NOTICES.txt | Select-Object -First 1
if ((Get-Content $notices.FullName -First 1) -ne "Build $env:OPENFOLIO_BUILD") { throw 'Resource mismatch' }
node test/check-installed.mjs (Join-Path $notices.DirectoryName 'engine')
if ($LASTEXITCODE -ne 0) { throw 'Unexpected installed engine contents' }
node test/inspect.mjs "$exe" | Tee-Object -FilePath inspection.txt
if ($LASTEXITCODE -ne 0) { throw 'Unexpected binary' }
"setupBytes=$($installer.Length) installedBytes=$((Get-ChildItem $dir -Recurse -Force -File | Measure-Object Length -Sum).Sum)" | Tee-Object -Append -FilePath inspection.txt
node test/smoke.mjs "$exe" | Tee-Object -FilePath smoke.txt
if ($LASTEXITCODE -ne 0) { throw 'WebView smoke failed' }
Get-FileHash $installer.FullName -Algorithm SHA256 | ForEach-Object { $_.Hash + "  " + $installer.Name } | Tee-Object -FilePath SHA256SUMS.txt
