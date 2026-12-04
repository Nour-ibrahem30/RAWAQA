<#
.SYNOPSIS
    Creates an isolated PostgreSQL test database for RAWAQA integration tests.

.DESCRIPTION
    This script:
    1. Checks if rawaqa_test database or rawaqa_test_user role already exist
    2. ABORTS if either exists (never drops, resets, or overwrites)
    3. ABORTS if .env.test.local already exists
    4. Creates a dedicated test role with minimal privileges
    5. Creates the rawaqa_test database owned by that role
    6. Writes DATABASE_URL_TEST to backend/.env.test.local (atomic, user-only perms)

    Credentials are entered via secure interactive prompt only.
    No passwords are logged, printed, or passed as command-line arguments.
    All temporary files have current-user-only permissions and are cleaned in finally.

.NOTES
    Prerequisites:
    - PostgreSQL 18 running on 127.0.0.1:5432
    - postgres superuser access

.EXAMPLE
    .\setup-test-db.ps1
#>

$ErrorActionPreference = "Stop"
$pgBin = "C:\Program Files\PostgreSQL\18\bin"
$backendDir = "D:\Client\RAWAQA\backend"
$envFile = Join-Path $backendDir ".env.test.local"

# Track resources for cleanup
$script:pgpassFile = $null
$script:sqlFiles = @()
$script:envTempFile = $null
$script:originalPgpassfile = $env:PGPASSFILE

function Set-UserOnlyPermissions {
    param([string]$Path)
    $acl = Get-Acl $Path
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        [System.Security.Principal.WindowsIdentity]::GetCurrent().Name,
        "FullControl",
        "Allow"
    )
    $acl.SetAccessRule($rule)
    Set-Acl $Path $acl
}

function New-SecureTempFile {
    $tempPath = [System.IO.Path]::GetTempFileName()
    Set-UserOnlyPermissions $tempPath
    return $tempPath
}

function Invoke-PsqlCommand {
    param(
        [string]$Database = "postgres",
        [string]$Command,
        [switch]$Query
    )
    $args = @("-X", "-w", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres", "-d", $Database)
    if ($Query) {
        $args += @("-tAc", $Command)
    } else {
        $args += @("-c", $Command)
    }
    $result = & "$pgBin\psql.exe" @args 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "psql failed (exit $LASTEXITCODE): $result"
    }
    return $result
}

function Invoke-PsqlFile {
    param(
        [string]$Database = "postgres",
        [string]$FilePath
    )
    $args = @("-X", "-w", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres", "-d", $Database, "-f", $FilePath)
    $result = & "$pgBin\psql.exe" @args 2>&1
    if ($LASTEXITCODE -ne 0) {
        # Do not include raw output which may contain credentials from SQL file
        throw "psql -f failed (exit $LASTEXITCODE) on database '$Database'"
    }
    return $result
}

function Format-PgpassEntry {
    param([string]$PgHost, [string]$Port, [string]$Database, [string]$User, [string]$Password)
    # Escape colons and backslashes in password per pgpass format
    $escapedPassword = $Password -replace '\\', '\\' -replace ':', '\:'
    return "${PgHost}:${Port}:${Database}:${User}:${escapedPassword}"
}

try {
    Write-Host "`n=== RAWAQA Test Database Setup ===" -ForegroundColor Cyan
    Write-Host "This script creates an isolated test database for integration tests."
    Write-Host "Credentials are entered via secure prompt only.`n"

    # Preflight: Check PostgreSQL is running
    $pgReady = & "$pgBin\pg_isready.exe" -h 127.0.0.1 -p 5432 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Host "ABORT: PostgreSQL is not running on 127.0.0.1:5432" -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] PostgreSQL is accepting connections." -ForegroundColor Green

    # Preflight: Check .env.test.local does not exist
    if (Test-Path $envFile) {
        Write-Host "ABORT: $envFile already exists. This script does not overwrite existing files." -ForegroundColor Red
        Write-Host "Remove it manually with explicit approval if you need to recreate." -ForegroundColor Yellow
        exit 1
    }
    Write-Host "[OK] .env.test.local does not exist." -ForegroundColor Green

    # Preflight: Verify .env.test.local is gitignored
    Push-Location $backendDir
    $gitIgnoreCheck = git check-ignore -q ".env.test.local" 2>&1
    $isIgnored = ($LASTEXITCODE -eq 0)
    Pop-Location
    if (-not $isIgnored) {
        Write-Host "ABORT: .env.test.local is NOT gitignored. Add it to .gitignore first." -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] .env.test.local is gitignored." -ForegroundColor Green

    # Prompt for postgres password (secure input, not echoed)
    Write-Host "`nEnter PostgreSQL administrator credentials:" -ForegroundColor Yellow
    $cred = Get-Credential -UserName "postgres" -Message "PostgreSQL admin password (secure input)"
    if (-not $cred) {
        Write-Host "ABORT: No credentials provided." -ForegroundColor Red
        exit 1
    }

    # Create secure pgpass file
    $script:pgpassFile = New-SecureTempFile
    $pgpassEntry = Format-PgpassEntry -PgHost "127.0.0.1" -Port "5432" -Database "*" -User "postgres" -Password $cred.GetNetworkCredential().Password
    [System.IO.File]::WriteAllText($script:pgpassFile, $pgpassEntry)
    $env:PGPASSFILE = $script:pgpassFile

    # Test authentication
    Write-Host "Testing authentication..." -ForegroundColor Cyan
    try {
        $null = Invoke-PsqlCommand -Database "postgres" -Command "SELECT 1" -Query
    } catch {
        Write-Host "ABORT: Authentication failed. Check your password." -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] Authentication successful." -ForegroundColor Green

    # Check if role already exists - ABORT if so
    Write-Host "Checking for existing role..." -ForegroundColor Cyan
    $roleExists = Invoke-PsqlCommand -Database "postgres" -Command "SELECT 1 FROM pg_roles WHERE rolname = 'rawaqa_test_user'" -Query
    if ($roleExists -eq "1") {
        Write-Host "ABORT: Role 'rawaqa_test_user' already exists. This script does not modify existing resources." -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] Role does not exist." -ForegroundColor Green

    # Check if database already exists - ABORT if so
    Write-Host "Checking for existing database..." -ForegroundColor Cyan
    $dbExists = Invoke-PsqlCommand -Database "postgres" -Command "SELECT 1 FROM pg_database WHERE datname = 'rawaqa_test'" -Query
    if ($dbExists -eq "1") {
        Write-Host "ABORT: Database 'rawaqa_test' already exists. This script does not modify existing resources." -ForegroundColor Red
        exit 1
    }
    Write-Host "[OK] Database does not exist." -ForegroundColor Green

    # Generate a random password for the test user (32 chars, alphanumeric)
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 24
    $rng.GetBytes($bytes)
    $rng.Dispose()
    $testPassword = [Convert]::ToBase64String($bytes) -replace '[+/=]', 'x'

    # Create the test user via SQL file (avoids command-line exposure)
    Write-Host "`nCreating test role..." -ForegroundColor Cyan
    $createRoleSql = New-SecureTempFile
    $script:sqlFiles += $createRoleSql
    # Escape single quotes in password for SQL
    $sqlPassword = $testPassword -replace "'", "''"
    $sqlContent = @"
CREATE ROLE rawaqa_test_user WITH 
    LOGIN 
    PASSWORD '$sqlPassword'
    NOSUPERUSER 
    NOCREATEDB 
    NOCREATEROLE;
"@
    [System.IO.File]::WriteAllText($createRoleSql, $sqlContent)
    Invoke-PsqlFile -Database "postgres" -FilePath $createRoleSql
    Write-Host "[OK] Role created." -ForegroundColor Green

    # Create the database owned by the test user
    Write-Host "Creating database..." -ForegroundColor Cyan
    Invoke-PsqlCommand -Database "postgres" -Command "CREATE DATABASE rawaqa_test OWNER rawaqa_test_user"
    Write-Host "[OK] Database created." -ForegroundColor Green

    # Grant schema privileges
    Write-Host "Granting schema privileges..." -ForegroundColor Cyan
    Invoke-PsqlCommand -Database "rawaqa_test" -Command "GRANT ALL ON SCHEMA public TO rawaqa_test_user"
    Write-Host "[OK] Privileges granted." -ForegroundColor Green

    # Build the connection string
    # Escape special chars for URL: @ : / need percent-encoding in password
    $urlPassword = [System.Uri]::EscapeDataString($testPassword)
    $connectionString = "postgresql://rawaqa_test_user:${urlPassword}@127.0.0.1:5432/rawaqa_test"

    # Write to .env.test.local atomically with user-only permissions
    $envContent = @"
# Auto-generated by setup-test-db.ps1
# This file contains credentials - do not commit to version control
DATABASE_URL_TEST=$connectionString
"@
    # Create random temp file with permissions set BEFORE writing secrets
    $rngForFile = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $randBytes = New-Object byte[] 8
    $rngForFile.GetBytes($randBytes)
    $rngForFile.Dispose()
    $randSuffix = [BitConverter]::ToString($randBytes) -replace '-', ''
    $script:envTempFile = Join-Path $backendDir ".env.test.local.tmp.$randSuffix"
    
    # Create empty file with CreateNew (fails if exists), then set permissions before writing content
    $fs = [System.IO.File]::Open($script:envTempFile, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $fs.Close()
    Set-UserOnlyPermissions $script:envTempFile
    
    # Now write content to the secured file
    [System.IO.File]::WriteAllText($script:envTempFile, $envContent)
    
    # Atomic move - .NET Move fails if destination exists (no overwrite)
    [System.IO.File]::Move($script:envTempFile, $envFile)
    $script:envTempFile = $null  # Clear since move succeeded

    Write-Host "`n=== Test Database Created Successfully ===" -ForegroundColor Green
    Write-Host "`nCredentials written to: $envFile" -ForegroundColor Cyan
    Write-Host "(File has current-user-only permissions and is gitignored)"

    Write-Host "`nNext steps:" -ForegroundColor Cyan
    Write-Host "1. cd d:\Client\RAWAQA\backend"
    Write-Host "2. Load the env file:"
    Write-Host '   Get-Content .env.test.local | ForEach-Object { if ($_ -match "^([^#][^=]+)=(.*)$") { Set-Item "env:$($matches[1])" $matches[2] } }'
    Write-Host "3. Set DATABASE_URL for migrations:"
    Write-Host '   $env:DATABASE_URL = $env:DATABASE_URL_TEST'
    Write-Host "4. npm run db:migrate:deploy"
    Write-Host "5. npm run test:integration"

    # Clear sensitive variables
    $testPassword = $null
    $connectionString = $null
    $sqlPassword = $null

    Write-Host "`nDone." -ForegroundColor Green

} finally {
    # Restore original PGPASSFILE
    if ($script:originalPgpassfile) {
        $env:PGPASSFILE = $script:originalPgpassfile
    } else {
        Remove-Item Env:\PGPASSFILE -ErrorAction SilentlyContinue
    }

    # Securely delete pgpass file
    if ($script:pgpassFile -and (Test-Path $script:pgpassFile)) {
        # Overwrite before delete
        [System.IO.File]::WriteAllBytes($script:pgpassFile, (New-Object byte[] 1024))
        Remove-Item $script:pgpassFile -Force -ErrorAction SilentlyContinue
    }

    # Securely delete all SQL temp files
    foreach ($sqlFile in $script:sqlFiles) {
        if ($sqlFile -and (Test-Path $sqlFile)) {
            [System.IO.File]::WriteAllBytes($sqlFile, (New-Object byte[] 1024))
            Remove-Item $sqlFile -Force -ErrorAction SilentlyContinue
        }
    }

    # Securely delete env temp file if move failed
    if ($script:envTempFile -and (Test-Path $script:envTempFile)) {
        [System.IO.File]::WriteAllBytes($script:envTempFile, (New-Object byte[] 1024))
        Remove-Item $script:envTempFile -Force -ErrorAction SilentlyContinue
    }

    # Force garbage collection to clear any in-memory credentials
    [System.GC]::Collect()
}
