param(
    [ValidateSet('Start', 'Status', 'Stop', 'Restart')]
    [string]$Action = 'Start',
    [switch]$NoOpen,
    [string]$DataDir = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$pythonPath = Join-Path $projectRoot '.venv\Scripts\python.exe'
$nodePath = 'D:\Node.js\node.exe'
$frontendRoot = Join-Path $projectRoot 'frontend'
$distPath = Join-Path $frontendRoot 'dist'
$apiUrl = 'http://127.0.0.1:8896'
$webUrl = 'http://127.0.0.1:8896/'
$port = 8896

$configPath = if ($env:GEWU_WORKBENCH_CONFIG) { $env:GEWU_WORKBENCH_CONFIG } else { Join-Path (Join-Path $env:LOCALAPPDATA 'GeWuWorkbench') 'workbench.json' }
$configDir = Split-Path -Parent $configPath
if (-not (Test-Path -LiteralPath $configDir)) { New-Item -ItemType Directory -Path $configDir -Force | Out-Null }
$statePath = Join-Path $configDir 'run-state.json'
. (Join-Path $PSScriptRoot 'workbench-health.ps1')

function Read-WorkbenchConfig {
    $values = @{ data_dir = (Join-Path $projectRoot 'local-dev-data') }
    if (-not (Test-Path -LiteralPath $configPath)) { return $values }
    try {
        $raw = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($property in $raw.PSObject.Properties) { $values[$property.Name] = $property.Value }
    } catch { }
    return $values
}

function Save-WorkbenchConfig($Values) {
    $Values | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $configPath -Encoding UTF8
}

function Get-Listener([int]$Port) {
    return Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
        Select-Object -First 1
}

function Get-ApiHealth {
    try { return Get-WorkbenchHealth -BaseUrl $apiUrl -TimeoutSec 2 } catch { return $null }
}

function Test-ExpectedApi([string]$ExpectedData) {
    $health = Get-ApiHealth
    if (-not $health -or $health.application -ne 'product-tagging-workbench') { return $false }
    $actualStorage = [string]$health.storage
    if (-not $actualStorage) { return $false }
    try {
        return [string]::Equals(
            [IO.Path]::GetFullPath($actualStorage).TrimEnd('\'),
            [IO.Path]::GetFullPath($ExpectedData).TrimEnd('\'),
            [StringComparison]::OrdinalIgnoreCase)
    } catch { return $false }
}

function Test-ExpectedWeb {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $webUrl -TimeoutSec 2 -ErrorAction Stop
        return ($response.StatusCode -eq 200 -and $response.Content.Contains('id="root"'))
    } catch { return $false }
}

function Test-PythonProcess([int]$ProcessId) {
    $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $process) { return $false }
    return ($process.ProcessName -ieq 'python' -or $process.ProcessName -ieq 'pythonw')
}

function Get-OwnedListenerPid([string]$ExpectedData) {
    $listener = Get-Listener $port
    if (-not $listener) { return 0 }
    $owner = [int]$listener.OwningProcess
    if (-not (Test-PythonProcess $owner)) { return 0 }
    if (-not (Test-ExpectedApi $ExpectedData)) { return 0 }
    return $owner
}

function Stop-OwnedProcess([int]$ProcessId, [bool]$Owned) {
    if (-not $Owned -or $ProcessId -le 0) { return }
    $process = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $process) { return }
    if (-not (Test-PythonProcess $ProcessId)) {
        # The PID no longer belongs to a Python process: it exited and the number was reused.
        # Never kill an unrelated process; the caller re-checks the listener identity.
        return
    }
    & taskkill.exe /PID $ProcessId /T /F | Out-Null
    if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) {
        throw "Could not stop the recorded process $ProcessId."
    }
}

function Stop-Workbench {
    if (-not (Test-Path -LiteralPath $statePath)) {
        Write-Output '没有本地工作台进程记录；未停止其他程序。'
        return
    }
    $state = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ([IO.Path]::GetFullPath([string]$state.project_root) -ine [IO.Path]::GetFullPath($projectRoot)) {
        throw '本地工作台记录与当前项目不匹配；没有停止任何进程。'
    }
    $recordedData = [string]$state.data_root
    $listener = Get-Listener $port
    if ($listener) {
        $ownedPid = Get-OwnedListenerPid $recordedData
        if ($ownedPid -le 0) {
            throw "Port $port is held by a process that is not this workbench's data directory; it was left running."
        }
        Stop-OwnedProcess $ownedPid $true
    }
    Stop-OwnedProcess ([int]$state.api_pid) ([bool]$state.api_owned)
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        if (-not (Get-Listener $port)) { break }
        Start-Sleep -Milliseconds 200
    }
    if (Get-Listener $port) {
        throw '停止请求已发送，但端口仍被占用；记录保留以便继续检查。'
    }
    Remove-Item -LiteralPath $statePath -Force
    Write-Output "本地工作台已停止。数据仍保留在 $recordedData。"
}

function Ensure-FrontendDist {
    $index = Join-Path $distPath 'index.html'
    if (Test-Path -LiteralPath $index) { return }
    $vitePath = Join-Path $frontendRoot 'node_modules\vite\bin\vite.js'
    if ((Test-Path -LiteralPath $nodePath) -and (Test-Path -LiteralPath $vitePath)) {
        Push-Location $frontendRoot
        try { & $nodePath $vitePath build *> $null } finally { Pop-Location }
    }
    if (-not (Test-Path -LiteralPath $index)) {
        throw "前端页面尚未构建：$index。请先在 $frontendRoot 目录执行 npm run build。"
    }
}

function Start-Workbench([string]$DataRoot) {
    foreach ($requiredPath in @($pythonPath)) {
        if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) { throw "缺少本地启动依赖：$requiredPath" }
    }
    Ensure-FrontendDist
    $logRoot = Join-Path $DataRoot 'logs'
    New-Item -ItemType Directory -Path $DataRoot, $logRoot -Force | Out-Null

    $state = [ordered]@{
        project_root = $projectRoot
        data_root = $DataRoot
        api_pid = 0
        api_owned = $false
        started_at = (Get-Date).ToString('o')
    }

    $listener = Get-Listener $port
    if ($listener) {
        $ownedPid = Get-OwnedListenerPid $DataRoot
        if ($ownedPid -gt 0) {
            $state.api_pid = $ownedPid; $state.api_owned = $true
        }
        else {
            $health = Get-ApiHealth
            $switching = $false
            if ($health -and $health.application -eq 'product-tagging-workbench' -and (Test-Path -LiteralPath $statePath)) {
                try {
                    $previous = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
                    if ([string]::Equals([IO.Path]::GetFullPath([string]$previous.data_root).TrimEnd('\'),
                            [IO.Path]::GetFullPath([string]$health.storage).TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
                        $switching = $true
                    }
                } catch { }
            }
            if ($switching) {
                Stop-Workbench
            } else {
                throw "端口 $port 已被其他服务占用；未停止它。"
            }
        }
    }
    if (-not (Get-Listener $port)) {
        $env:PYTHONUTF8 = '1'
        $env:GEWU_PROFILE = 'dev'
        $env:GEWU_INSTANCE_ID = 'LOCAL-DEV'
        $env:TAG_STORAGE = $DataRoot
        $env:TAG_CACHE = Join-Path $DataRoot 'cache'
        $env:TAG_PROVIDER_HOME = Join-Path $DataRoot 'providers'
        $env:GEWU_REPORTS_DIR = Join-Path $DataRoot 'reports'
        $env:GEWU_CREDENTIAL_VAULT_PATH = Join-Path $DataRoot 'credentials.dpapi'
        $env:TAG_FRONTEND_DIST = $distPath
        $env:GEWU_DEV_API_URL = $apiUrl
        $env:GEWU_FRONTEND_URL = $webUrl
        $env:GEWU_DEV_EXTERNAL_EFFECTS = 'online'
        Remove-Item Env:DATABASE_URL, Env:GEWU_ALLOW_EXTERNAL_EFFECTS, Env:GEWU_TEST_EXTERNAL_EFFECTS -ErrorAction SilentlyContinue
        $apiProcess = Start-Process -FilePath $pythonPath -ArgumentList @('-m', 'uvicorn', 'backend.app:app', '--host', '127.0.0.1', '--port', "$port") -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logRoot 'api.out.log') -RedirectStandardError (Join-Path $logRoot 'api.err.log') -PassThru
        $state.api_pid = $apiProcess.Id; $state.api_owned = $true
        $state | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding UTF8
        $ready = $false
        for ($attempt = 0; $attempt -lt 90; $attempt++) {
            if ((Test-ExpectedApi $DataRoot) -and (Test-ExpectedWeb)) { $ready = $true; break }
            $apiProcess.Refresh()
            if ($apiProcess.HasExited) { break }
            Start-Sleep -Milliseconds 300
        }
        # The venv launcher can hand off to the base interpreter; record the real listener so a later
        # Stop can identify it by PID instead of by a name match.
        $listenerPid = Get-OwnedListenerPid $DataRoot
        if ($listenerPid -gt 0) { $state.api_pid = $listenerPid }
        if (-not $ready) {
            Get-Content -LiteralPath (Join-Path $logRoot 'api.err.log') -Tail 30 -ErrorAction SilentlyContinue
            $diagnostic = Get-ApiHealth
            if ($diagnostic) {
                Write-Output ("API identity mismatch: application={0}; storage={1}; expected={2}" -f $diagnostic.application, $diagnostic.storage, $DataRoot)
            } else {
                Write-Output 'API health endpoint did not respond before timeout.'
            }
            Stop-OwnedProcess $apiProcess.Id $true
            throw "工作台启动失败。日志：$(Join-Path $logRoot 'api.err.log')"
        }
    }

    $state | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statePath -Encoding UTF8
    if (-not $NoOpen) { Start-Process -FilePath $webUrl | Out-Null }
    Write-Output "本地工作台已启动：$webUrl"
    Write-Output "源码：$projectRoot"
    Write-Output "数据：$DataRoot"
}

$config = Read-WorkbenchConfig
if ($DataDir) { $config['data_dir'] = [IO.Path]::GetFullPath($DataDir); Save-WorkbenchConfig $config }
elseif (-not (Test-Path -LiteralPath $configPath)) { Save-WorkbenchConfig $config }
$dataRoot = [IO.Path]::GetFullPath([string]$config['data_dir'])

if ($Action -eq 'Status') {
    $apiReady = Test-ExpectedApi $dataRoot
    $webReady = Test-ExpectedWeb
    if ($apiReady -and $webReady) {
        $health = Get-ApiHealth
        Write-Output "本地工作台已启动：$webUrl"
        Write-Output "源码：$projectRoot"
        Write-Output "数据：$($health.storage)"
        exit 0
    }
    if (-not $apiReady -and -not $webReady) { Write-Output "本地工作台已停止。" }
    else { Write-Output "本地工作台未完整就绪。API=$apiReady，页面=$webReady。" }
    exit 1
}

if ($Action -eq 'Stop') { Stop-Workbench; exit 0 }

if ($Action -eq 'Restart') {
    Stop-Workbench
    Start-Workbench $dataRoot
    exit 0
}

Start-Workbench $dataRoot
