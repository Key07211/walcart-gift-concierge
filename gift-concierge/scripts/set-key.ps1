# Saves your Anthropic API key into .env without showing it on screen.
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File scripts\set-key.ps1
$envFile = Join-Path (Split-Path $PSScriptRoot -Parent) ".env"
if (-not (Test-Path $envFile)) { Write-Host "No .env file found at $envFile. Copy .env.example to .env first."; exit 1 }

$secure = Read-Host -AsSecureString "Paste your Anthropic API key and press Enter (it will not be shown)"
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer).Trim() }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }

if ($key.Length -lt 20) { Write-Host "That looks too short to be a key. Nothing was saved."; exit 1 }

$lines = @(Get-Content -LiteralPath $envFile | Where-Object { $_ -notmatch '^\s*#?\s*ANTHROPIC_API_KEY\s*=' })
$lines += "ANTHROPIC_API_KEY=$key"
# UTF-8 without a byte-order mark, so Node reads the first line correctly.
[System.IO.File]::WriteAllLines($envFile, $lines, (New-Object System.Text.UTF8Encoding $false))
$key = $null
Write-Host "Saved to .env. Restart the server for it to take effect."
