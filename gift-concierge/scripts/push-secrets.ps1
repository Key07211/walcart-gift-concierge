# Sends the app's secrets to Google Secret Manager for Cloud Run (step 12), from the local .env and the Walmart key file.
# Each value goes to gcloud through standard input (never on the command line, never on screen, no temporary file);
# the screen shows only each secret's name and whether it was created, updated or skipped.
# Run:  powershell -ExecutionPolicy Bypass -File scripts\push-secrets.ps1 [-Project walmart-517106]
# ACCESS_CODE is asked for here (not shown as you type). COOKIE_SECRET is made once at random and then kept.
param(
  [string]$Project = "walmart-517106",
  [string]$EnvFile = (Join-Path (Split-Path $PSScriptRoot -Parent) ".env"),
  [string]$Gcloud = ""
)
$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath $EnvFile)) { Write-Host "No .env file found at $EnvFile."; exit 1 }
if (-not $Gcloud) { $Gcloud = (Get-Command gcloud -ErrorAction SilentlyContinue).Source }
if (-not $Gcloud) { Write-Host "gcloud was not found. Install the Google Cloud CLI and sign in first."; exit 1 }

# .env as name -> value (quotes taken off). Nothing is printed.
$envValues = @{}
foreach ($line in Get-Content -LiteralPath $EnvFile) {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
    $value = $Matches[2].Trim()
    if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) { $value = $value.Substring(1, $value.Length - 2) }
    $envValues[$Matches[1]] = $value
  }
}

# Runs gcloud with the given arguments; $InputText, when given, is written to its standard input as UTF-8 with no
# trailing line break. Returns the exit code; gcloud's own output is not shown (it could only echo names, but stays quiet).
function Invoke-Gcloud([string[]]$Arguments, [string]$InputText = $null) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  if ($Gcloud -match '\.(cmd|bat)$') { $info.FileName = $env:ComSpec; $info.Arguments = '/d /c "' + '"' + $Gcloud + '" ' + ($Arguments -join ' ') + '"' }
  else { $info.FileName = $Gcloud; $info.Arguments = ($Arguments -join ' ') }
  $info.UseShellExecute = $false
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  # Windows PowerShell opens the child's input with the console's input encoding and writes its byte-order mark at once;
  # for the start, that encoding is UTF-8 without one, so the secret arrives exactly as it is.
  $previous = [Console]::InputEncoding
  try { [Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
  try { $process = [System.Diagnostics.Process]::Start($info) }
  finally { try { [Console]::InputEncoding = $previous } catch { } }
  if ($null -ne $InputText) {
    $bytes = (New-Object System.Text.UTF8Encoding $false).GetBytes($InputText)
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
  }
  # Close the pipe itself: closing the StreamWriter would first write a byte-order mark into the secret.
  $process.StandardInput.BaseStream.Flush()
  $process.StandardInput.BaseStream.Close()
  $null = $process.StandardOutput.ReadToEnd(); $null = $process.StandardError.ReadToEnd()
  $process.WaitForExit()
  return $process.ExitCode
}
function Test-Secret([string]$Name) { (Invoke-Gcloud @("secrets", "describe", $Name, "--project", $Project, "--format=value(name)")) -eq 0 }
function Send-Secret([string]$Name, [string]$Value) {
  if (-not $Value) { Write-Host ("{0,-22} skipped (no value)" -f $Name); return }
  if (Test-Secret $Name) {
    $code = Invoke-Gcloud @("secrets", "versions", "add", $Name, "--project", $Project, "--data-file=-") $Value
    if ($code -eq 0) { Write-Host ("{0,-22} updated" -f $Name) } else { Write-Host ("{0,-22} FAILED (gcloud exit {1})" -f $Name, $code) }
  } else {
    $code = Invoke-Gcloud @("secrets", "create", $Name, "--project", $Project, "--replication-policy=automatic", "--data-file=-") $Value
    if ($code -eq 0) { Write-Host ("{0,-22} created" -f $Name) } else { Write-Host ("{0,-22} FAILED (gcloud exit {1})" -f $Name, $code) }
  }
}

# The Walmart private key as PEM text, from the file .env points to (relative to the project folder).
$walmartKey = $null
if ($envValues["WALMART_PRIVATE_KEY_FILE"]) {
  $keyPath = $envValues["WALMART_PRIVATE_KEY_FILE"]
  if (-not [System.IO.Path]::IsPathRooted($keyPath)) { $keyPath = Join-Path (Split-Path $PSScriptRoot -Parent) $keyPath }
  if (Test-Path -LiteralPath $keyPath) { $walmartKey = ([System.IO.File]::ReadAllText($keyPath)).Trim() }
  else { Write-Host "WALMART_PRIVATE_KEY_FILE points to a file that does not exist; WALMART_PRIVATE_KEY will be skipped." }
}

$secure = Read-Host -AsSecureString "Choose the site's access code and press Enter (it will not be shown)"
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $accessCode = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer).Trim() }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
if ($accessCode.Length -lt 6) { Write-Host "Use an access code of at least 6 characters. Nothing was sent."; exit 1 }

Write-Host "Project: $Project"
Send-Secret "ANTHROPIC_API_KEY" $envValues["ANTHROPIC_API_KEY"]
Send-Secret "WALMART_CONSUMER_ID" $envValues["WALMART_CONSUMER_ID"]
Send-Secret "WALMART_PRIVATE_KEY" $walmartKey
Send-Secret "GOOGLE_CLIENT_ID" $envValues["GOOGLE_CLIENT_ID"]
Send-Secret "GOOGLE_CLIENT_SECRET" $envValues["GOOGLE_CLIENT_SECRET"]
Send-Secret "MAIL_TOKEN_KEY" $envValues["MAIL_TOKEN_KEY"]
# The cookie secret: made once, then kept (a new one would sign everyone out).
if (Test-Secret "COOKIE_SECRET") { Write-Host ("{0,-22} kept (already there)" -f "COOKIE_SECRET") }
else {
  $bytes = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  Send-Secret "COOKIE_SECRET" ([Convert]::ToBase64String($bytes))
  $bytes = $null
}
Send-Secret "ACCESS_CODE" $accessCode
$accessCode = $null; $walmartKey = $null; $envValues = $null
Write-Host "Done. The Cloud Run service reads these through --set-secrets (see README, Deploy)."
