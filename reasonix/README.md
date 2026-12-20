# 随仓库固定的 Reasonix（可选 Agent 组件）

Reasonix 已基本停止更新，Agent 会话所用的兼容版本需要长期固定，不能只依赖每次重新下载。

- `reasonix.exe`：Reasonix v1.25.1（Windows x64，来源 `@reasonix/cli-win32-x64@1.25.1`；
  source commit `c4fbdd1d07400180fe9b4746f2c6326e53116e28`；SHA-256
  `738de62b4a123147a16748e632c548cd53755129631ed16c2891f72783c7c76b`）。
- `LICENSE.txt`：Reasonix MIT 许可证（SHA-256 `dc024237821ac82056c37f8d82e3be919bd51e39a4529ec12a8ab3e2a346dc4c`）。

构建与测试：

- `build-tools.lock.json` 中的 `reasonix.exe` / `reasonix-LICENSE.txt` 用 `repo_path` 指向这两个文件；
  `scripts/fetch_build_inputs.py` 校验通过后使用仓库副本，不再依赖外部下载可用。
- `scripts/build_windows.py` 把固定后的程序打进每个安装包、候选包和便携包的 `reasonix/` 目录；
  `VERSION.json` 的 `reasonix_baseline` 与 `build-tools.lock.json` 的 `version` 保持 1.25.1。
- 打包前 `scripts/freeze-test-candidate.ps1` 核对 `build-manifest.json` 里的 Reasonix SHA-256 与锁定值一致。

后续升级或替换 Agent CLI：

1. 替换时同时更新 `VERSION.json` 的 `reasonix_baseline`、`build-tools.lock.json` 的 `version`/`source_commit`/`sha256`/`repo_path`，以及本目录的两个文件；
2. 更新 `backend/harness.py` 中与 ACP 协议相关的最小版本要求与集成测试；
3. 运行 `tests/test_workbench_config.py` 和 `pytest -q`，确认校验值与测试一致。
