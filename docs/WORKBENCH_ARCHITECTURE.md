# 格物工作台维护指南

工作台使用一个 FastAPI 应用、一套 SQLite 数据和一个 React 前端。修改功能时先找下表对应的页面或接口，再沿调用关系进入执行引擎。涉及收费、覆盖、凭据或项目归属时，先用虚构数据补一条失败用例，再修改实现。

## 先找要改的页面

下表路径相对于 `frontend/src/`。页面入口负责协调状态和业务流程，子目录中的组件负责展示和用户操作。

| 想改什么 | 从哪里开始 |
| --- | --- |
| 导航、旧链接、刷新恢复 | `workbenchFlow.js` 中的页面与导航定义、`workbenchShell.jsx` 中的路由和错误边界、`WorkbenchHeader.jsx` |
| 项目选择和资料 | `useProjects.jsx`、`projectSidebar.jsx`、`projectManager.jsx`、`projectUpload.js` |
| 商品打标、表格和对话 | `tagging/WorksheetGrid.jsx`、`tagging/Conversation.jsx`、`tagging/draftStream.js`。跨组件状态在 `tagging/useTaggingWorkspace.jsx` |
| 关键词表单、核算、队列和结果 | `keyword/KeywordForm.jsx`、`BudgetConfirmation.jsx`、`KeywordQueue.jsx`、`KeywordResults.jsx`。由 `keywordResearch.jsx` 组织 |
| 评论采集和 VOC | `amazonReviewsVoc.jsx` 切换入口，`amazonReviews.jsx` 和 `amazonVoc.jsx` 分别组织 `reviews/` 与 `voc/` |
| 寻龙诀 | `Xunlongjue.jsx`、`scan/ScanForm.jsx`、`scan/ScanHistory.jsx`、`scan/ScanReport.jsx` |
| 图片采集 | `amazonScraper.jsx` 与 `images/` 下的输入、进度、历史组件 |
| 选品档案 | `productArchive.jsx` 组合页面，`archive/useProductArchive.js` 管档案，`useArchiveSamples.js` 管样本，`useArchiveResearch.js` 管调研 |
| 总览和设置 | `workbenchPages.jsx`、`settingsTools.jsx` 和 `settings/` 中各服务的配置组件 |

`main.jsx` 只挂载应用。`WorkbenchApp.jsx` 组合工作区、项目上下文和各工具，按需加载较大的页面。CSS 由 `workbenchStyles.js` 按固定顺序引入，避免先访问哪个页面影响样式覆盖顺序。

### 修改请求和任务流程

- JSON 请求用 `api(path, body, method)`，上传用 `formPost`。省略请求体默认 GET，传入请求体默认 POST。删除无请求体的资源时显式传 `api(path, undefined, 'DELETE')`。下载入口见 `downloadTaskFile.js`。
- `taskRequests.js` 管理同一请求的先后顺序。列表和详情分别持有自己的请求序号。切换项目、任务或卸载组件时作废旧请求，同时处理过期的成功和失败响应。
- 普通轮询用 `pollTask`，在 React effect 清理函数里停止。评论和 VOC 通过 `pollOwnedTask.js` 检查任务归属。关键词事件流和打标对话流各自处理业务事件。发起收费调用、覆盖或重试前仍需经过对应模块的确认流程。
- `workbenchDraft.js` 在当前会话中保存草稿。按模块和项目区分草稿，仅写入表单所需字段。密钥、授权信息和文件内容不能进入草稿、日志或样例。

## 后端从路由找到实现

`backend/app.py` 负责生命周期、请求安全检查、异常映射和路由装配。查接口时先按 URL 搜索装饰器和路由前缀。

| 入口 | 职责 |
| --- | --- |
| `backend/runtime_http.py` | 运行信息、设置、凭据和用量接口 |
| `backend/projects_http.py` | 项目与项目资料 |
| `backend/datasets_http.py` | 数据集、工作表和打标相关操作 |
| `backend/drafts_http.py` | 草稿和对话相关操作 |
| `backend/amazon_http.py` | 亚马逊采集相关接口与已有适配器 |
| `backend/events_http.py` | 事件流 |
| `backend/agent_http.py`、`keyword_research/`、`amazon_voc/`、`product_archive/`、`xunlongjue/` | 各自已有的业务路由和引擎 |

保留现有任务数据格式、调用量记录和执行引擎。新增或修改接口时同时检查参数、返回值、错误响应和下载格式。不要让路由模块反向导入应用入口。

## 在仓库根目录验证

使用项目虚拟环境和前端锁文件。以下 PowerShell 命令将构建和截图保存在临时目录，不覆盖日常运行的页面。浏览器检查需要 Python Playwright 和 Microsoft Edge。

```powershell
npm ci --prefix frontend
npm --prefix frontend run format:check
npm --prefix frontend run lint
npm --prefix frontend test
.venv/Scripts/python.exe -m pytest -q -rs
.venv/Scripts/python.exe scripts/repository_audit.py
.venv/Scripts/python.exe scripts/sync_version.py --check
npm --prefix frontend run build -- --outDir ../.test-temp/browser-dist
.venv/Scripts/python.exe scripts/test_workbench_navigation_browser.py --dist .test-temp/browser-dist
.venv/Scripts/python.exe scripts/test_workbench_navigation_browser.py --dist .test-temp/browser-dist --layout --screens .test-temp/browser-screens
```

- `tests/test_backend_route_contract.py` 使用 `tests/fixtures/backend_api_0748431.json` 检查 189 条路径、217 个操作。相同依赖版本下还核对各操作和公共模型的完整 OpenAPI 摘要。其他版本下核对路径、方法和操作 ID。出现差异时先审查接口变化，避免直接覆盖基线。
- 前端在 `frontend/tests/` 验证请求、状态和组件渲染。优先断言用户看到的行为、请求参数和响应结果。现有的部分源码匹配测试可在触及相应流程时逐步替换。
- 浏览器脚本的 `--dist` 模式使用临时存储、进程内 FastAPI 和模拟任务。默认检查六组交互，`--layout` 检查三个窗口尺寸下的 11 个页面。它不验证真实第三方服务、账户额度或用户的正式数据库。
- GitHub Actions 执行仓库与版本检查、Python 测试、前端格式和静态检查、前端测试与生产构建。浏览器检查独立在本地执行。
