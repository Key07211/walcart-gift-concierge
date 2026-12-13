# Step 27: sends the prototype's own mailbox (the default sender for cards) to Google Secret Manager as MAIL_DEFAULT_TOKEN.
# The token is the sealed refresh token the local app stored when this mailbox was connected (useless without
# MAIL_TOKEN_KEY). It goes to gcloud through standard input (never on the command line, never on screen, no temporary
# file); the screen shows only the secret's name and whether it was created or updated, then the two changes to make to
# the Cloud Run service. This script does not run "gcloud run".
# Run:  powershell -ExecutionPolicy Bypass -File scripts\push-default-sender.ps1 -Project walmart-517106 -Email team@gmail.com [-Gcloud <path to gcloud>] [-Database <file>] [-Service gift-concierge] [-Region us-central1]
# First connect the mailbox once in the local app (My data > Connect Gmail), signed in with that address.
param(
  [string]$Project = "walmart-517106",
  [Parameter(Mandatory = $true)][string]$Email,
  [string]$Gcloud = "",
  [string]$Database = (Join-Path (Split-Path $PSScriptRoot -Parent) "data\concierge.sqlite"),
  [string]$Service = "gift-concierge",
  [string]$Region = "us-west1"
)
$ErrorActionPreference = "Stop"
$Email = $Email.Trim().ToLowerInvariant()
if ($Email -notmatch '^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$') { Write-Host "That does not look like an email address. Nothing was sent."; exit 1 }
if (-not (Test-Path -LiteralPath $Database)) { Write-Host "No local database at $Database. Connect this mailbox once in the local app first."; exit 1 }
if (-not $Gcloud) { $Gcloud = (Get-Command gcloud -ErrorAction SilentlyContinue).Source }
if (-not $Gcloud) { Write-Host "gcloud was not found. Install the Google Cloud CLI and sign in first, or pass -Gcloud <path>."; exit 1 }
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host "Node.js was not found; it is needed to read the local database."; exit 1 }

# The sealed token for that address, captured here and never printed.
$reader = Join-Path $PSScriptRoot "read-sealed-token.mjs"
$sealed = & $node $reader $Database $Email
$readExit = $LASTEXITCODE
if ($readExit -eq 2 -or -not $sealed) { Write-Host "No connected mailbox for $Email in the local database: connect this mailbox once in the local app first (My data > Connect Gmail)."; exit 1 }
if ($readExit -ne 0) { Write-Host "The local database could not be read. Nothing was sent."; exit 1 }
$sealed = ([string]$sealed).Trim()
if ($sealed -notmatch '^v1\.') { Write-Host "The stored token is not in the expected sealed form. Nothing was sent."; exit 1 }

# Runs gcloud with the given arguments; $InputText, when given, is written to its standard input as UTF-8 with no
# trailing line break and no byte-order mark. Returns the exit code; gcloud's own output is not shown.
function Invoke-Gcloud([string[]]$Arguments, [string]$InputText = $null) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  if ($Gcloud -match '\.(cmd|bat)$') { $info.FileName = $env:ComSpec; $info.Arguments = '/d /c "' + '"' + $Gcloud + '" ' + ($Arguments -join ' ') + '"' }
  else { $info.FileName = $Gcloud; $info.Arguments = ($Arguments -join ' ') }
  $info.UseShellExecute = $false
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $previous = [Console]::InputEncoding
  try { [Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
  try { $process = [System.Diagnostics.Process]::Start($info) }
  finally { try { [Console]::InputEncoding = $previous } catch { } }
  if ($null -ne $InputText) {
    $bytes = (New-Object System.Text.UTF8Encoding $false).GetBytes($InputText)
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
  }
  $process.StandardInput.BaseStream.Flush()
  $process.StandardInput.BaseStream.Close()
  $null = $process.StandardOutput.ReadToEnd(); $null = $process.StandardError.ReadToEnd()
  $process.WaitForExit()
  return $process.ExitCode
}

$name = "MAIL_DEFAULT_TOKEN"
Write-Host "Project: $Project"
if ((Invoke-Gcloud @("secrets", "describe", $name, "--project", $Project, "--format=value(name)")) -eq 0) {
  $code = Invoke-Gcloud @("secrets", "versions", "add", $name, "--project", $Project, "--data-file=-") $sealed
  if ($code -eq 0) { Write-Host ("{0,-22} updated" -f $name) } else { Write-Host ("{0,-22} FAILED (gcloud exit {1})" -f $name, $code); exit 1 }
} else {
  $code = Invoke-Gcloud @("secrets", "create", $name, "--project", $Project, "--replication-policy=automatic", "--data-file=-") $sealed
  if ($code -eq 0) { Write-Host ("{0,-22} created" -f $name) } else { Write-Host ("{0,-22} FAILED (gcloud exit {1})" -f $name, $code); exit 1 }
}
$sealed = $null

Write-Host ""
Write-Host "Now add these to the Cloud Run service (not run here):"
Write-Host "  --update-secrets=MAIL_DEFAULT_TOKEN=MAIL_DEFAULT_TOKEN:latest"
Write-Host "  --update-env-vars=MAIL_DEFAULT_EMAIL=$Email"
Write-Host "For example:"
Write-Host "  gcloud run services update $Service --project $Project --region $Region --update-secrets=MAIL_DEFAULT_TOKEN=MAIL_DEFAULT_TOKEN:latest --update-env-vars=MAIL_DEFAULT_EMAIL=$Email"
Write-Host "The service account also needs the Secret Manager Secret Accessor role on MAIL_DEFAULT_TOKEN (as for the other secrets)."
