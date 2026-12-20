# 本地工作台入口

## 日常使用

- 唯一桌面入口：**格物工作台**（`GeWuLocalDevConsole.exe`）。双击一次：服务没在跑就启动它，然后自动在浏览器打开页面；服务已在跑就直接打开页面。
- 程序源码：`D:\数据打标项目`。
- 页面和 API 都在同一个端口：<http://127.0.0.1:8896/>（不再有单独的页面端口）。
- 默认数据目录：`D:\数据打标项目\local-dev-data`。数据库、上传文件、缓存、报告、新凭据、巡航数据都在这个目录里；换机器时带走它即可。
- 启动配置：`C:\Users\Administrator\AppData\Local\GeWuWorkbench\workbench.json`，记录数据目录和可选的 Reasonix 路径；在工作台「总设置 → 工作台与 Agent」中修改。

## 启动、查看、停止

关掉浏览器不会停服务；关掉控制台窗口它会收进任务栏通知区域。再次双击桌面入口会直接打开页面。

需要手动操作时，在项目根目录执行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\local-dev.ps1 -Action Status
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\local-dev.ps1 -Action Stop
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\local-dev.ps1 -Action Start -NoOpen
```

## 前端与后端

- 后端是单个 Python 进程（`.venv` 里的 uvicorn），同时托管 `frontend/dist` 的页面文件；不再常驻 Node/Vite。
- 修改前端代码后执行一次 `cd frontend; npm run build` 刷新 `frontend/dist`，然后刷新页面或重启工作台。
- 修改后端代码后重启工作台（控制台“停止/启动”，或上面的 `-Action Restart`）。

## 可选组件：Reasonix（Agent 会话）

- 只有「Agent 会话 / 打标对话」需要 Reasonix 程序；其余全部功能不需要它。
- 自动查找顺序：`总设置 → 工作台与 Agent` 里填的路径 → 环境变量 `REASONIX_EXE` → 程序目录 `reasonix\reasonix.exe` → 系统 PATH。
- 找不到时工作台照常运行，只在 Agent 会话处提示“未检测到 Reasonix 程序”。

## 旧入口

旧的 5174 页面端口、双进程 Vite 方式、旧 Run Center 和 K 盘数据都不再使用，也不需要迁移。
