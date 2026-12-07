# 四个业务系统：Portal 视觉统一验收

验收日期：2026-12-07。界面基准为 `frontend/index.html` / `frontend/index.cloud.html` 的 Royal Regent 深蓝工作台，而非 GitHub 网页。

## 范围与依赖

- 接单表入单、总排期入单、发票号自动录入（含登录页）、兴信大陆发票。
- 本变更基于功能补齐 PR #1182 的 `28f2519e`，界面 PR 的 base 是 `codex/nexus-four-local-parity-20261205`。先合入界面 PR 到功能分支，再评审 #1182；或 #1182 合并后重新整理界面分支。不要跳过功能基线直接覆盖 main。
- 仅增加主题样式、平台导航和 React 布局类；不修改接口、解析器、业务事件、金额公式或 Excel 模板。未部署线上。
- 公共样式源：`frontend/styles/business-portal.css`。执行 `node scripts/sync-business-portal-theme.mjs` 同步三个 Jinja include 和兴信 CSS；应用镜像可独立发布，不依赖跨服务 CSS URL。

## 自动化检查

| 检查 | 结果 |
| --- | --- |
| 接单表 Python 回归 | 28 passed，738 subtests passed |
| 接单表输出转义 / 模板安全 | 3 passed |
| 总排期 Python 回归 | 32 passed |
| 发票号自动录入 Python 回归 | 11 passed |
| 兴信 Vitest（含模块状态、上传生成、客户隔离） | 83 passed / 13 files |
| TypeScript / Vite 生产构建 | 通过 |
| `node scripts/test-business-portal-contract.mjs` | 通过：原有内联 JS、表单/事件属性、React 业务逻辑保持一致，四份主题同步 |
| `git diff --check` | 通过 |

共 157 项回归测试、738 个子用例通过；浏览器验收另外进行，不计入上述数量。Python 测试在各应用目录执行 `python -m pytest -q`；接单表另执行 `node --test tests/template-safety.test.mjs`；兴信执行 `npm test` 和 `npm run build`。本机兴信验证使用官方 Node 24.11.1（不修改项目依赖）。

## 浏览器端到端验收

在隔离的本机 Flask / Vite 服务及 Chromium 中，使用合成 Excel；总排期测试服务模拟生产 `/zuru-master/` 前缀。未向生产服务上传测试数据。

| 系统 | 实际操作与输出检查 |
| --- | --- |
| 接单表 | 空文件时处理按钮禁用；上传虚构 PO → 处理 → 下载。读回数量为 10，金额公式仍为 `=F3*G3`；SKU 提示正常显示。 |
| 总排期 | 上传虚构总排期 / 分排期 → 核对 → 下载报告；结果包含“核对总览”等工作表。三个页签切换、黑名单弹窗打开/关闭通过。 |
| 发票号 | 未选文件提示 → 上传虚构发票建库 → 上传排期 → 处理 → 下载；回填 `91001` 加日期后缀，填充色 `FFB6C1` 保留。 |
| 兴信 | 四个模块切换后搜索条件保留；上传虚构其他客出货明细 → 生成面单 → 下载；源金额 20，大陆金额 19.34，折港币与汇总公式保留。 |

四个首页及处理结果均检查桌面 1440px / 小屏 390px；无页面级横向溢出，无未捕获页面脚本异常。保留表格自身横向滚动，不强制压缩业务列。修正了底部操作栏白底、提示文字对比度、状态提示配色。弹窗自动化等待 Bootstrap `shown.bs.modal` 后再关闭，避免在打开动画中点击造成测试竞态。

## 截图（合成数据）

![接单表](nexus-four-portal-ui/order.png)
![总排期](nexus-four-portal-ui/master.png)
![发票号](nexus-four-portal-ui/invoice.png)
![兴信小屏](nexus-four-portal-ui/xingxin-mobile.png)

## 边界与上线复核

- 验证结果代表上述本机、合成样本及现有回归集，不等于所有真实客户文件均已验证。
- 未覆盖生产登录网关、生产网络 / CDN 可用性、真实手机浏览器和多人并发。部署后须在正式入口进行一次上传、下载及导航抽查。
- Vite 提示主 JS chunk 超过 500 kB；构建成功，未在外观变更中调整加载架构。
- 回滚仅撤销本界面提交；业务功能、历史数据及 #1182 不需回滚。
