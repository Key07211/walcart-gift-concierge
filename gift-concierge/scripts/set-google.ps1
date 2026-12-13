# Saves the Google sign-in settings for "Connect Gmail" into .env, without showing the client secret on screen.
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File scripts\set-google.ps1
# Optional: -PublicUrl https://your-address (when the app is not reached at http://localhost:8790),
#           -EnvFile <path> to write another file (used to try the script on a copy).
# It changes only GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, MAIL_TOKEN_KEY (only when there is none yet) and PUBLIC_URL
# (only with -PublicUrl). It holds no credentials itself.
param(
  [string]$EnvFile = (Join-Path (Split-Path $PSScriptRoot -Parent) ".env"),
  [string]$PublicUrl = ""
)
if (-not (Test-Path -LiteralPath $EnvFile)) { Write-Host "No .env file found at $EnvFile. Copy .env.example to .env first."; exit 1 }

$clientId = (Read-Host "Paste the OAuth Client ID (it ends in .apps.googleusercontent.com)").Trim()
if ($clientId -notmatch '^[\w.-]+\.apps\.googleusercontent\.com$') { Write-Host "That does not look like a Google OAuth client ID. Nothing was saved."; exit 1 }

$secure = Read-Host -AsSecureString "Paste the Client secret and press Enter (it will not be shown)"
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer).Trim() }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
if ($secret.Length -lt 10 -or $secret -match '\s') { Write-Host "That looks too short to be a client secret. Nothing was saved."; $secret = $null; exit 1 }

$lines = @(Get-Content -LiteralPath $EnvFile)
# A key that is already there stays: replacing it would make every Gmail connection saved with it unreadable.
$hasKey = @($lines | Where-Object { $_ -match '^\s*MAIL_TOKEN_KEY\s*=\s*\S' }).Count -gt 0
$lines = @($lines | Where-Object { $_ -notmatch '^\s*#?\s*(GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET)\s*=' })
$lines += "GOOGLE_CLIENT_ID=$clientId"
$lines += "GOOGLE_CLIENT_SECRET=$secret"
if (-not $hasKey) {
  $lines = @($lines | Where-Object { $_ -notmatch '^\s*#?\s*MAIL_TOKEN_KEY\s*=' })
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $lines += "MAIL_TOKEN_KEY=" + [Convert]::ToBase64String($bytes)
  $bytes = $null
  Write-Host "Made a new MAIL_TOKEN_KEY (it seals the saved Gmail connections)."
} else {
  Write-Host "Kept the existing MAIL_TOKEN_KEY."
}
if ($PublicUrl) {
  $lines = @($lines | Where-Object { $_ -notmatch '^\s*#?\s*PUBLIC_URL\s*=' })
  $lines += "PUBLIC_URL=" + $PublicUrl.TrimEnd('/')
}
# UTF-8 without a byte-order mark, so Node reads the first line correctly.
[System.IO.File]::WriteAllLines($EnvFile, $lines, (New-Object System.Text.UTF8Encoding $false))
$secret = $null
$base = if ($PublicUrl) { $PublicUrl.TrimEnd('/') } else { "http://localhost:8790" }
Write-Host "Saved to .env. Restart the server for it to take effect."
Write-Host "In Google Cloud Console the OAuth client's redirect URI must be: $base/api/mail/google/callback"
Write-Host "To turn email off again, delete the GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET lines from .env and restart."
