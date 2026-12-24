$ErrorActionPreference = 'Stop'
# Keep compiler diagnostics and panic locations independent of the build host.
$workspace = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
$registry = Join-Path $cargoHome 'registry'
$flags = @(
    "--remap-path-prefix=$workspace=/workspace"
    "--remap-path-prefix=$cargoHome=/cargo"
    "--remap-path-prefix=$registry=/cargo/registry"
)
if ($env:CARGO_ENCODED_RUSTFLAGS -or ($flags -match '\s')) {
    # Cargo splits RUSTFLAGS on spaces. Preserve paths containing spaces.
    $existing = if ($env:CARGO_ENCODED_RUSTFLAGS) {
        $env:CARGO_ENCODED_RUSTFLAGS -split [char]31
    } else {
        $env:RUSTFLAGS -split ' '
    }
    $env:CARGO_ENCODED_RUSTFLAGS = (@($existing) + $flags | Where-Object { $_ } | Select-Object -Unique) -join [char]31
} else {
    $env:RUSTFLAGS = (@($env:RUSTFLAGS -split ' ') + $flags | Where-Object { $_ } | Select-Object -Unique) -join ' '
}
if ($env:GITHUB_ENV) {
    "RUSTFLAGS=$env:RUSTFLAGS" >> $env:GITHUB_ENV
    if ($env:CARGO_ENCODED_RUSTFLAGS) { "CARGO_ENCODED_RUSTFLAGS=$env:CARGO_ENCODED_RUSTFLAGS" >> $env:GITHUB_ENV }
}
$certFile = Join-Path $env:RUNNER_TEMP 'preview-signing.pfx'
$config = Join-Path $env:RUNNER_TEMP 'signing.json'
$cert = $null
try {
    $buildArgs = @('tauri','build','--bundles','nsis','--ci')
    if ($env:WINDOWS_PFX_BASE64 -or $env:WINDOWS_PFX_PASSWORD) {
        if (!$env:WINDOWS_PFX_BASE64 -or !$env:WINDOWS_PFX_PASSWORD) { throw 'Incomplete Windows signing configuration' }
        [IO.File]::WriteAllBytes($certFile, [Convert]::FromBase64String($env:WINDOWS_PFX_BASE64))
        $password = ConvertTo-SecureString $env:WINDOWS_PFX_PASSWORD -AsPlainText -Force
        $cert = Import-PfxCertificate -FilePath $certFile -CertStoreLocation Cert:\CurrentUser\My -Password $password |
            Where-Object HasPrivateKey | Select-Object -First 1
        if (!$cert) { throw 'No signing identity' }
        Remove-Item $certFile
        Remove-Item Env:WINDOWS_PFX_BASE64,Env:WINDOWS_PFX_PASSWORD
        $settings = @{bundle=@{windows=@{
            certificateThumbprint=$cert.Thumbprint
            digestAlgorithm='sha256'
            timestampUrl='http://timestamp.digicert.com'
            tsp=$true
        }}}
        $settings | ConvertTo-Json -Depth 5 | Set-Content -Path $config -Encoding utf8NoBOM
        $buildArgs += @('--config',$config)
    }
    & npx @buildArgs
    if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
    $setups = @(Get-ChildItem src-tauri/target/release/bundle/nsis/*.exe)
    if ($setups.Count -ne 1) { throw 'Expected a single NSIS installer' }
    $status = 'Unsigned build. SmartScreen acceptance untested.'
    if ($cert) {
        foreach ($binary in @($setups[0].FullName, 'src-tauri/target/release/openfolio.exe')) {
            $result = Get-AuthenticodeSignature -FilePath $binary
            if ($result.Status -ne 'Valid' -or $result.SignerCertificate.Thumbprint -ne $cert.Thumbprint -or !$result.TimeStamperCertificate) {
                throw 'Unverified signature or timestamp'
            }
        }
        $status = 'Authenticode verified on installer and main executable with timestamp. SmartScreen untested.'
    }
    $status | Tee-Object -FilePath (Join-Path $env:RUNNER_TEMP 'windows-signing.txt')
    $status >> $env:GITHUB_STEP_SUMMARY
} finally {
    Remove-Item -LiteralPath $certFile,$config -Force -ErrorAction SilentlyContinue
    if ($cert) { Remove-Item -Path ("Cert:\CurrentUser\My\" + $cert.Thumbprint) -DeleteKey }
}
