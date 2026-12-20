# 工作台控制台（本地入口）

桌面入口 `格物工作台`（`tools\DevControlPanel\publishramework-dependent\GeWuLocalDevConsole.exe`）是本地工作的唯一入口。双击后：服务未运行 → 启动并等待就绪 → 自动在浏览器打开 `http://127.0.0.1:8896/`；服务已运行 → 直接打开页面。控制台随后收进任务栏通知区域；再次双击入口会直接打开页面。

## 控制台操作

- **刷新状态**：检查本地 API 与实际数据目录。
- **启动工作台**：启动服务，就绪后打开页面并收起窗口。
- **打开工作台**：在浏览器中打开 `http://127.0.0.1:8896/`（页面与 API 同端口）。
- **停止工作台**：只停记录为本次启动、端口与数据目录核对匹配的 Python 进程。
- **打开项目 / 数据 / 日志目录**：直接打开对应位置。

每 20 秒刷新一次状态。关闭窗口会收起到通知区域；退出控制台不会停止工作台。

## 构建控制台

```powershell
dotnet publish .	ools\DevControlPanel\GeWuDevControl.csproj -c Release -r win-x64 --self-contained false -p:UseAppHost=true -p:DebugType=None -o .	ools\DevControlPanel\publishramework-dependent
```

自测：`dotnet run --project tools\DevControlPanel.SelfTest\DevControlPanel.SelfTest.csproj -c Release`。

## 手动脚本

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\local-dev.ps1 -Action Status
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\local-dev.ps1 -Action Stop
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\local-dev.ps1 -Action Start -NoOpen
```

设置文件：`%LOCALAPPDATA%\GeWuWorkbench\workbench.json`（数据目录、可选 Reasonix 路径），由“总设置 → 工作台与 Agent”修改；下次启动生效。
