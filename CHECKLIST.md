# CHECKLIST.md — XYZ Podcast 实施清单与进度追踪

> **使用规则**：
> 1. 状态标记：`[ ]` 待办 · `[/]` 进行中 · `[x]` 已完成（必须附带验证结果） · `[!]` 阻塞
> 2. **实时更新**：认领任务时改为 `[/]`，完成验证后改为 `[x]` 并更新底部「交接日志」与 `AGENTS.md` 第 9 节，然后再提交 git commit。
> 3. **禁止跳步**：未运行对应验证（单测 / `wrangler dev` 实测）不得标记 `[x]`。

---

## Phase 0：调研、架构设计与交接体系（已完成）

- [x] **P0-01** 调研参考架构 `icheer/aigc-gallery`（Workers + 零构建 `public/` + Wrangler 配置方式）
  - *结果*：已核实单 Worker 入口 + 静态 HTML + CDN 图标库模式；结合本项目多视图需求采用 Workers Static Assets (`[assets]`) 零构建多文件拆分方案。
- [x] **P0-02** 实测 `xyzrank.com` 4 个 API（`episodes` / `podcasts` / `new-episodes` / `new-podcasts`）
  - *结果*：已确认均限制 `limit <= 100`、全量约 9,132 条（~93 页），提取了完整字段、中位数结构及小宇宙 `eid`/`pid` 解析规则（见 `AGENTS.md` §3.1）。
- [x] **P0-03** 实测 `xiaoyuzhoufm.com` 播客页与单集页数据提取及音频 CDN 特性
  - *结果*：已确认 `__NEXT_DATA__` 可免登录提取频道最新 15 集、单集 `enclosure.url`、`shownotes` 与约 20 条热评；确认 `media.xyzcdn.net` 支持 Range 但无 CORS 头，需 Worker 提供下载代理（见 `AGENTS.md` §3.2）。
- [x] **P0-04** 与用户确认核心方案并编写 `AGENTS.md`、`CHECKLIST.md`
  - *结果*：已确定 D1 + Free Plan 分批接力 Cron、全局常驻播放器 + `localStorage`、内页路由 + 移动卡片流/PC 自适应、浅色高对比风与流式下载代理。

---

## Phase 1：工程脚手架与 D1 数据库基础

- [x] **P1-01** 初始化 `package.json`、`wrangler.toml`、`.gitignore`、`.dev.vars.example`
  - *验收标准*：`npm install` 成功安装 `wrangler@^4`；`wrangler.toml` 包含 `DB` (D1 binding)、`ASSETS` (`./public`, SPA fallback, `run_worker_first = ["/api/*"]`) 及 `[triggers] crons = ["*/2 0,12 * * *"]`；`.gitignore` 排除 `node_modules/`、`.wrangler/`、`.dev.vars`、`.env`。
  - *验证命令*：`npx wrangler --version` -> `wrangler 4.163.0`
- [x] **P1-02** 编写 D1 数据库初始化迁移 `migrations/0001_init.sql`
  - *验收标准*：创建 `episodes_rank`、`podcasts_rank`、`board_meta`、`sync_runs`、`app_state` 5 张表及对应查询/唯一索引（参见 `AGENTS.md` §4.3）。
  - *验证命令*：`npx wrangler d1 migrations apply xyz-podcast-db --local` -> `0001_init.sql ✅` (`11 commands executed successfully`)
- [x] **P1-03** 搭建 Worker 主入口 `src/index.js` 与基础工具 `src/utils/http.js`
  - *验收标准*：实现请求路由分发（`/api/health`、占位 API 404 JSON、非 `/api/*` 交由 `env.ASSETS.fetch(request)`）、统一异常捕获 JSON 返回与 `scheduled()` 骨架。
  - *验证命令*：`wrangler dev` 实测 `/api/health` 返回 `200 {"ok":true,"db":"ok",...}`、`/api/unknown` 返回 `404` JSON、`/` 返回静态页。
- [x] **P1-04** 编写 D1 数据访问辅助模块 `src/db/schema.js`
  - *验收标准*：封装读取 `active_sync_version`（含冷启动回退逻辑）、查询最近有效版本及批量 `env.DB.batch()` 写入工具。
  - *验证命令*：`npm test` (`test/schema.test.js`) 4/4 通过。

---

## Phase 2：xyzrank 分批接力同步 & 榜单 API

- [x] **P2-01** 实现 `xyzrank` 字段解析与校验工具（纯函数）及单元测试 `test/sync.test.js`
  - *验收标准*：正确从 `link` 提取 `eid`、从 `links` 提取小宇宙 `pid`、计算单集 `interactiveRate`、防御缺省字段。
  - *验证命令*：`npm test` 全部通过（10/10）。
- [x] **P2-02** 实现兼容 Free Plan 的分批接力状态机 `src/db/sync.js`
  - *验收标准*：
    - 每次调用控制外部 `fetch()` `<= 30` 次（默认 `DEFAULT_MAX_PAGES_PER_BATCH = 15`，远低于 Free Plan 50 上限）。
    - 按 `episodes -> new-episodes -> new-podcasts -> podcasts` 顺序分批拉取（`limit=100`）并批量 `UPSERT` 到 D1。
    - 维护 `sync_runs` 游标与防重入锁 `locked_until`；同 slot 已 `completed` 时直接快速返回（0 次外部请求）。
    - 整轮完成后原子切换 `app_state.active_sync_version` 并清理过期旧版本（保留最近 1 个历史版本）。
  - *验证命令*：`test/sync.test.js` 多轮接力、版本切换、旧版本清理、已完成跳过测试全部通过。
- [x] **P2-03** 接入 `scheduled()` Cron 与受保护的管理端手动同步接口 `src/handlers/admin.js`
  - *验收标准*：实现 `POST /api/admin/sync`（校验 `X-Admin-Key === env.ADMIN_KEY`）与 `GET /api/admin/sync/status`；`scheduled()` 接入状态机并在 `ctx.waitUntil()` 执行；`wrangler.toml` `run_worker_first` 包含 `/__scheduled`。
  - *验证命令*：`wrangler dev --test-scheduled` 实测未鉴权返回 `401`、`/__scheduled` 返回 `200 Ran scheduled event`、4 批次同步真实 `xyzrank.com` 共 `9,132` 条（791+19+131+8191）完整入库。
- [x] **P2-04** 实现榜单元信息与查询接口 `src/handlers/boards.js`
  - *验收标准*：
    - `GET /api/boards/meta` 返回当前 `syncVersion`、各榜单总数/同步时间及可选分类列表（`primary_genre` 去重）。
    - `GET /api/boards/:board` 支持 `offset`、`limit` (`<= 100`)、`q`（关键词匹配标题/播客名/主播）、`genre`、`sort`（严格白名单映射 SQL 列）、`dir` (`asc|desc`)，返回 `{ board, items, total, offset, limit, medianValues, syncVersion, updatedAt }`。
  - *验证命令*：`wrangler dev` 实测 `meta` 与 4 榜单分页、关键词搜索（`q=AI` -> 43条）、分类过滤（`犯罪纪实` -> 31条）与排序均正确。
- [x] **P2-05** 排查 D1 免费套餐每日写入超限，验证保留免费套餐的方案。
  - 线上只读核实 11 月 18 日两轮各同步 9,121 条，11 月 19 日晨间同步 9,111 条并发布。D1 Insights 与本地 D1 验证每条榜单 `UPSERT` 插入计 5 次写入，清理每条旧记录计 1 次。按稳态每天两轮估算约 109.6k 写入，超过账户每天 100k 的限额。限额在北京时间 08:00 重置。
  - 本地验证榜单表改用业务键组成的 `WITHOUT ROWID` 主键，保留排名和分类索引，预计两轮约 73.2k 写入。用缩小样本运行接力同步并核对 16 组榜单 API 返回，结果一致。搬迁两份快照并重建索引另需约 54.7k 写入，迁移当日应单独预留额度。`npm test` 25/25。本次仅记录诊断，线上数据库只读查询。
- [x] **P2-06** 每天北京时间 08:00 同步一次全量榜单，使用 `WITHOUT ROWID` 联合主键，保留排名和播客分类索引，移除单集分类索引。
  - Wrangler 本地空库应用两次迁移成功。用两份合计 18,232 行快照验证存量库，所有业务数据和 21 组榜单 API 返回一致，版本切换及同窗口重复触发跳过通过。查询计划确认排名、播客定位和播客分类走索引，单集分类最多扫描当前单集榜。
  - 本地 D1 记录迁移写入 53,130 行，当前规模估算稳态每天约 35.8k。README 补充已有数据库升级窗口。`npm test` 25/25。
  - 11 月 20 日北京时间 09:02，Workers Builds 迁移 `0002` 并发布 Worker。通过 Cloudflare API、D1 和公开榜单接口只读确认线上只有 `*/2 0 * * *`，两个联合主键和三个索引已生效，`20261119T00` 四榜共 9,111 条，接口仍显示完整。新计划首轮预计 11 月 21 日 08:00 自动执行。
  - 同日用户手动补跑 93 页，09:12 完整发布 `20261120T00`（9,107 条，重试 0）。只读核实账户当日写入从补跑前 53,145 增至 88,926，差额 35,781，与日常单轮估算吻合。

---

## Phase 3：小宇宙实时代理 & 流式音频下载

- [x] **P3-01** 实现 `__NEXT_DATA__` 提取与数据清洗纯函数（前后端共享 `public/js/xyzParser.js`，`src/utils/parser.js` 重导出）及单测 `test/parser.test.js`
  - *验收标准*：
    - 能从 HTML 中安全提取 `<script id="__NEXT_DATA__">` 并解析播客频道结构与单集+热评结构。
    - 正确处理图片缺失继承、时长统一（秒）、付费标志 `payType` 透传、边界情况（如 404/无 `__NEXT_DATA__`）报错。
  - *验证命令*：`npm test` 全部通过（15/15）。
- [x] **P3-02** 打通小宇宙播客频道实时抓取（浏览器端 CORS 直连为主 + Worker `/api/xiaoyuzhou/podcast/:pid` 可选 `XYZ_RELAY_URL` 兜底）
  - *验收标准*：校验 `pid` 格式；浏览器端直连 `https://www.xiaoyuzhoufm.com/podcast/:pid` 绕过 Worker `CF-Worker` 头限制并由 `xyzParser.js` 清洗返回频道元信息 + 最新 15 集列表 + `limited: true`；后端保留同构兜底接口。
  - *验证命令*：真实浏览器环境（Playwright + Obscura 连接本地 `http://127.0.0.1:8787/`）实测浏览器 CORS `fetch` 返回 `200`、标题 `岩中花述`、完整 `15` 集。
- [x] **P3-03** 打通小宇宙单集详情实时抓取（浏览器端 CORS 直连为主 + Worker `/api/xiaoyuzhou/episode/:eid` 可选 `XYZ_RELAY_URL` 兜底）
  - *验收标准*：校验 `eid` 格式；浏览器端直连实时解析单集详情（含 `enclosureUrl`、所属播客 `podcast.pid`、`shownotes`、`payType`）及热评列表（含置顶、二级回复）+ `limited: true`。
  - *验证命令*：真实浏览器环境实测 CORS `fetch` 返回 `200`、含 `enclosure.url`（`media.xyzcdn.net`）及 `21` 条热评。
- [x] **P3-04** 实现 `GET /api/audio/download` (`src/handlers/download.js`)
  - *验收标准*：严格校验 `url` 为 `https://` 且 hostname 在白名单（`media.xyzcdn.net` / `*.xyzcdn.net` / `*.xiaoyuzhoufm.com`），非白名单返回 400/403；流式转发 `res.body`，返回安全清理后的 `Content-Disposition: attachment; filename*=UTF-8''...`。
  - *验证命令*：`wrangler dev` 实测 `HEAD /api/audio/download` 转发 `media.xyzcdn.net` 返回 `200`（`audio/mp4`, `75582408` bytes, `Accept-Ranges: bytes`, 完整 UTF-8 `Content-Disposition`）；`evil.com` 返回 `403`，`http://127.0.0.1` 返回 `400`；`test/parser.test.js` 安全校验单测全过。

---

## Phase 4：前端基础框架、响应式样式 & 首页 4 榜单

- [x] **P4-01** 创建 `public/index.html` 与样式系统 `public/css/app.css`
  - *验收标准*：引入 `vue@3/dist/vue.global.prod.js`、`vue-router@4/dist/vue-router.global.prod.js`、`dompurify`、`sortablejs`、`lucide`（CDN/unpkg）；添加 `<meta name="referrer" content="no-referrer">` 与移动端 `viewport-fit=cover`；完成浅色高对比 CSS 变量体系及底部迷你播放器安全留白。
  - *验证结果*：Playwright 实测 5 个 unpkg 资源全返回 `200`，浅/深色主题变量与底部播放器留白正常。
- [x] **P4-02** 编写前端公共模块 `public/js/api.js`、`public/js/utils.js`、`public/js/storage.js`
  - *验收标准*：封装 API 请求、时长格式化（`mm:ss` / `hh:mm:ss`，注意区分榜单分钟 vs 小宇宙秒）、数字缩写（如 `42.9万`）、Shownotes 时间戳 HTML 高亮转换工具，以及 `localStorage` 读写接口。
  - *验证结果*：`test/frontend.test.js` 全数通过（包含小宇宙原生 `<a data-timestamp="...">` 与纯文本时间戳转换）。
- [x] **P4-03** 实现根应用 `public/js/app.js`（Vue 3 Options API + VueRouter）
  - *验收标准*：配置 `/`, `/hot-podcasts`, `/hot-episodes-new`, `/new-podcasts`, `/podcast/:pid`, `/episode/:eid` 路由；顶部吸顶 Header（Logo、搜索防抖 400ms、4 榜单 Tab 切换、同步时间提示）。
  - *验证结果*：真实浏览器实测全部路由切换、搜索防抖与历史回退正常，0 控制台报错。
- [x] **P4-04** 实现首页榜单组件 `public/js/components/RankBoard.js`
  - *验收标准*：
    - 4 榜单支持排序下拉/列头切换、分类筛选、触底 `IntersectionObserver` 分页加载更多。
    - 手机端 (`< 768px`) 为高可读卡片流（单集榜支持快捷播放/加队列；播客榜进入 `/podcast/:pid`）。
    - PC 端 (`>= 768px`) 自适应完整多列排序表格（含中位数提示）。
  - *验证结果*：Playwright 实测 390px 移动卡片流（40条、`horizontalOverflow: False`）与 1280px 桌面表格（`tableVisible: True`、`overflow: False`）、4 榜单切换、搜索 `"AI"`（43条）与列排序全部通过。

---

## Phase 5：播客频道页 & 单集播放详情页

- [x] **P5-01** 实现播客频道页 `public/js/components/PodcastView.js` (`/podcast/:pid`)
  - *验收标准*：展示频道封面、名称、作者、订阅数/总集数、简介（长文本支持展开/收起）、"去小宇宙官网"外链、明确提示「网页端仅展示最新 15 集」；每集支持「▶ 播放」「+ 加入播放列表」「看详情」，顶部提供「全部加入播放列表」快捷按钮。
  - *验证结果*：Playwright 实测 `/podcast/620e4b8f52d497504647ce24`（霓达播客）与 `岩中花述` 均正常渲染 15 集并一键全部加入队列。
- [x] **P5-02** 实现单集播放页 `public/js/components/EpisodeView.js` (`/episode/:eid`)
  - *验收标准*：展示封面、标题、可点跳转 `/podcast/:pid` 的所属播客、发布时间、时长、数据指标、付费/试听提示（若非免费）、"去小宇宙官网"外链；操作栏含「▶ 播放 / ⏸ 暂停 / 继续播放」「+ 加入播放列表」「⬇ 下载音频」（直连 `/api/audio/download`）。
  - *验证结果*：Playwright 实测跳转所属播客、下载链接指向 `/api/audio/download`、刷新后主按钮正确显示 `继续播放 (04:42)`。
- [x] **P5-03** 实现单集 Shownotes 净化与时间戳跳转 + 热评区渲染
  - *验收标准*：Shownotes 经 `DOMPurify.sanitize()` 净化后渲染，文中时间戳（含小宇宙原生 `data-timestamp` 与纯文本 `05:32`/`1:02:15`）自动可点击并触发播放定位跳转；热评区展示置顶标识、头像、昵称、IP 属地、点赞数、Badge 及二级回复，并展示「网页端仅显示部分热评」提示。
  - *验证结果*：Playwright 实测单集 `6aec7f8c5b7c4709bfe1a757` 渲染 26 个 `.ts-jump-btn` 与 21 条评论，点击 `04:42` 后播放器立即跳转并持久化进度 `282s`。

---

## Phase 6：全局播放器、播放列表与断点续播

- [x] **P6-01** 实现全局音频引擎与 `localStorage` 持久化（`app.js` + `storage.js`）
  - *验收标准*：单一 `<audio>` 实例跨路由切换不断播；每 3 秒、暂停、`seeked`、`pagehide` 及时间戳跳播时保存 `{ currentTime, duration, finished, updatedAt }`（最多保留 200 条按时间淘汰）；重新加载同一 `eid` 时自动恢复进度（剩余 > 5s）。
  - *验证结果*：Playwright 实测跨路由不断播及刷新后恢复队列（16集）与进度 `04:42`。
- [x] **P6-02** 实现底部迷你播放器与展开全屏播控页 `public/js/components/PlayerBar.js`
  - *验收标准*：
    - 迷你播放器：封面、标题、播放/暂停、-15s/+30s、进度条、展开按钮、列表按钮。
    - 全屏播控页：大封面、可拖动进度条（预览+seek）、**后退 15 秒 (`-15s`)**、**前进 30 秒 (`+30s`)**、**倍速 (`0.75x ~ 2.0x`)**、**三态循环 (`sequential` / `repeat-one` / `repeat-all`)**、下载音频入口。
    - 集成 `navigator.mediaSession` API 支持系统锁屏/媒体键控制。
  - *验证结果*：Playwright 实测 `-15s`/`+30s`、`1.5x` 倍速与循环模式切换并刷新持久化。
- [x] **P6-03** 实现播放列表抽屉与条目调序 `public/js/components/PlaylistDrawer.js`
  - *验收标准*：展示当前播放队列及每集已保存进度百分比；集成 `SortableJS` 实现移动端/PC 端拖拽排序，同时提供上移/下移/移除/清空按钮；在首页单集榜单点击「▶ 播放 / + 队列」时自动获取 `enclosureUrl` 后立即播放或入队。
  - *验证结果*：Playwright 实测 `window.Sortable` 就绪、首页快捷入队与抽屉上下移调序正常。
- [x] **P6-04** 播放状态机边界与 `storage.js` 单元测试
  - *验收标准*：测试循环模式/偏好设置、进度淘汰上限（200 条）及已播完重新从头播放逻辑。
  - *验证结果*：`npm test` (`test/frontend.test.js`) 全部通过。

---

## Phase 7：全链路测试、边界打磨与部署

- [x] **P7-01** 全链路回归验证（手机端 390x844 与桌面端 1280x800）
  - *验收标准*：验证 4 个榜单切换、搜索排序、进播客页播放、进单集页 Shownotes 时间戳跳转、切回首页不断播、队列调序、刷新浏览器后进度与队列恢复。
  - *验证结果*：Playwright + Obscura 实测全部通过，`CONSOLE/PAGE ERRORS: []`。
- [x] **P7-02** 异常场景与限流兜底审查
  - *验收标准*：小宇宙请求失败/404/超时（12s timeout）、无效单集路由均展示友好中文提示与重试/官网跳转入口，无未捕获控制台报错。
  - *验证结果*：实测访问无效单集 `/episode/nonexistent0000000000` 正确渲染友好错误态且无报错。
- [x] **P7-03** 文档与代码最终一致性审查
  - *验收标准*：核对 `AGENTS.md`、`CHECKLIST.md`、`CLAUDE.md` 与实际文件树、路由、命令完全一致，无遗留占位符。
- [x] **P7-04** 首次线上部署与 D1 绑定
  - *验收标准*：完成 `wrangler login`、创建远程 D1 (`224bbab0-b5e7-4547-9735-9038d63b8f53`)、应用远程迁移、配置 `ADMIN_KEY` 与 `wrangler deploy`。
  - *验证结果*：已上线至 `https://xyz-podcast.icheer.workers.dev`，`/api/health` 返回 `{"ok":true,"db":"ok"}`，已开始冷启动同步。
- [x] **P7-05** PWA 沉浸式体验、列表卡片重构、返回滚动保持与 `README.md`
  - *完成内容*：
    - PWA：`public/icon.svg`、`public/icon-192.png`、`public/icon.png` (256x256)、`public/icon-512.png`、`public/site.webmanifest`、`public/sw.js`、`index.html` PWA meta 与 `app.js` 注册/主题色同步。
    - 移动端卡片与播放器重构：`RankBoard.js` 两段式卡片（主标题占满全宽、底部虚线分隔数据与 `播放`/`+` 胶囊按钮）、加载骨架屏、`PlayerBar.js` 窄屏精简按钮、自适应安全区、`PlaylistDrawer.js` `min-height: 56vh` 防塌陷与顶部拖拽指示条。
    - 返回不刷新与滚动位置恢复：`app.js` 为 `RankBoard` / `PodcastView` 接入按路由区分 `:key` 的 `<keep-alive>`，抽离公共 `scrollKeeperMixin` (`public/js/utils.js`) 保存与恢复各列表的 `savedScrollY` 并管理 `IntersectionObserver` 激活态。
    - 最终 CSS 修正：统一 `font-weight` 为 `500/700`、移除 `backdrop-filter` 避免抽屉层透出底层文字、修复搜索框占位文字垂直居中；编写项目 `README.md`。
  - *验证结果*：后续 UI 走查与用户验收通过。
- [x] **P7-06** 移除音频下载功能、固定全局 Header、榜单虚拟滚动
  - *完成内容*：
    - 移除下载功能（版权合规）：删除 `EpisodeView.js` 与 `PlayerBar.js`「下载音频」按钮、删除 `public/js/api.js` `buildAudioDownloadUrl`、移除 `src/index.js` `/api/audio/download` 路由并清理 `test/parser.test.js` 对应测试用例。
    - 固定整个 Header：将 `public/css/app.css` `html, body` 改为 `overflow-x: clip`，`.site-header` 改为 `position: fixed; top: 0; left: 0; right: 0;`，`.app-shell` 使用 `padding-top: var(--header-h, 146px)`；`public/js/app.js` 通过 `ResizeObserver` 与路由切换 `$nextTick` 实时同步 `--header-h`。
    - 榜单虚拟滚动：`public/js/utils.js` 新增 `computeVirtualWindow` 纯函数（支持前缀和与二分查找、动态行高缓存及 `test/frontend.test.js` 单测）；`RankBoard.js` 为移动端 `.rank-cards`（上下 padding 占位）与桌面端 `.rank-table`（上下 `virtual-spacer-row`）接入实测行高虚拟滚动并与 `<keep-alive>` / `onAfterScrollRestore` 协同。
    - 移动端迷你播放栏排版重构：`AppIcon.js` 新增将数字 `15` / `30` 内嵌于回环箭头中的自定义 SVG 图标（`skip-back-15` / `skip-forward-30`）并统一用于迷你栏与全屏播控页。
  - *验证结果*：后续多轮回归与用户验收通过。

---

## 前端设计审查与功能演进（2026-11-17 ~ 2026-12-30）

- [x] **FIX-07** 修复全屏播放器分享菜单打开后点击外部区域误触底层标题或控件导致播控浮层消失的问题。
  - `PlayerBar.js` 移除冒泡 `@click="closeShare"`，新增全屏透明拦截层 `.share-backdrop`（`z-index: 1`）并提升 `.share-panel` 与展开态 `.share-toggle` 至 `z-index: 2`；`v-dialog-focus` 改为 `onOverlayEscape`，首次 `Escape` 仅关闭分享菜单并恢复焦点。`npm run predeploy` 97/97；Chrome 320px、390px（触屏）、1280px、1024×390 验证点击外部各控件与标题空白仅关闭菜单，不改变浮层/路由/进度/播放状态，菜单内分享/复制/手动选择与关闭后操作以及 UI-45 回归全部通过。

- [x] **UI-45** 播放器分享整集或指定时刻，支持系统分享和复制链接，单集页按分享起点播放。
  - `npm run predeploy` 96/96。Chrome 320px、390px、1280px 验证测试音频从头、指定时间、普通续播和无效时间回退。实际读写剪贴板，模拟系统分享、取消及剪贴板拒绝。手机原生分享面板待真机确认。

- [x] **FIX-06** 修复桌面全屏播放器打开时仍可拖动底层榜单滚动条的问题。
  - Chrome 启用原生滚动条，1280×800 下复现拖动令榜单从 900px 变为 1211px。修复后根滚动条隐藏，榜单维持在 900px。1024×390、390×844 回归内部滚动、队列返回、Esc 退出和恢复滚动通过。`npm run check` 94/94。

- [x] **CI-02** 复用 Cloudflare 的现有部署命令，在部署与 CI 检查前自动提取 Lucide 图标并更新缓存引用。
  - `npm run check` 94/94。临时副本 `npm ci` 后以 npm 离线模式运行 `npm run deploy -- --dry-run`，验证新增与移除图标、引用更新、拼错图标阻止部署、恢复及重复生成零写入。Chrome 390px、1280px 实测三种播放模式图标及 SW 缓存键。

- [x] **FIX-05** 部署切换时若脚本请求返回 HTTP 200 的 HTML，阻止错误外壳接管页面。
  - `npm run check` 93/93。本地 Chrome 分别模拟脚本 503、200 HTML、恢复 JS，前两次保留旧 SW，第三次成功升级至 v39。390px 和 1280px 再次验证按需加载与离线启动。

- [x] **PERF-06** 本地固定五个第三方库，仅保留用到的 Lucide 图标，按首屏与按需加载划分缓存。
  - 核对 npm 文件与原 unpkg 内容一致，重新生成两次校验一致。Lucide 52 个图标，Gzip 后从 118,004 字节降至 2,062 字节。
  - `npm run check` 通过，单测 92/92。本地 Wrangler 验证 HTTP 缓存头。Chrome 390px 和 1280px 验证首屏三库、简介净化、队列拖拽初始化、清除 HTTP 缓存后离线重开并从 SW 加载五库。另模拟 v36 升至 v38，预缓存失败时保留旧版，重试成功后只清理本项目旧缓存。

- [x] **UI-44** 走查手机与桌面榜单、详情和播放界面，优化信息层次和交互反馈。
  - 手机改为分隔线列表和单行筛选，宽屏合并导航，突出封面、标题和当前播放状态。全屏播放器增加封面背景和播放动效。
  - Chrome Headless Shell 使用本地榜单快照和测试音频。320 至 1440px 共 11 种宽度验证四榜、排序、搜索、三位数计数和虚拟滚动。另测手机横滑、分享链接、浅深色、频道、简介展开、播放暂停、倍速、队列和弹层返回。`npm run check` 通过，单测 89/89。

- [x] **UI-43** 榜单过期时复查服务端，发现新榜单后提示刷新页面。
  - 在本地 Wrangler 的 Chromium 320px 深色和 WebKit 1280px 浅色验证旧数据、未发布版本、网络失败、新数据、切榜和实际重载。重载 API 跳过浏览器缓存，两种横幅均符合预期。单测覆盖并发复查去重、保留页面元信息及停止重复检查。 `npm run check` 通过，单测 89/89。

- [x] **UI-42** 单集播完后自动移出播放列表，移除「清已播」按钮。
  - 播完立即出队并保存历史。顺序连播、单曲循环、列表循环回到剩余队首和「播完本集」定时分别验证。旧队列与旧备份清理已播条目，主动重新入队可在刷新及备份恢复后保留，撤销手动移除时不会恢复刚播完的条目。
  - 本地 Wrangler 使用真实音频，在 Chromium 和 WebKit 验证旧队列清理、当前条目移除、下一集连播、队列播空、刷新后历史保留和睡眠定时。 `npm run check` 通过，单测 88/88。

- [x] **UI-41** 修复触摸点过的榜单 Tab 在手势切榜后残留灰底。
  - WebKit 触屏模式保留 `:hover` 状态后模拟横滑，旧样式有两处底色，修正后仅当前 Tab 有底色。桌面鼠标悬停和键盘焦点验证通过。`npm run check` 单测 83/83。

- [x] **FIX-04** 隔离快速切换榜单时的分页请求和缓存。
  - Node 回归测试控制两榜请求的响应顺序，并模拟切换后的旧分页回调。旧代码在接口标识断言失败，修正后通过。`npm run check` 单测 83/83，本地 Wrangler 核对四个榜单的 SPA 入口与 API 响应。

- [x] **UI-40** 双击或双点同一榜单 Tab，清空该榜单并重新请求第一页。
  - Chromium 和 WebKit 验证鼠标及触屏的四榜刷新、滚动归顶、搜索与排序保留、迟到的旧分页响应和请求失败重试。切榜历史、详情返回、滚动恢复和播放器回归通过。`npm run check` 通过，单测 82/82。

- [x] **UI-39** 将频道最新单集列表的手机横向统计间距上限收至 12px。
  - Chromium、WebKit 对照五种宽度，390px 与 767px 实测由 14px 调至 12px，统计区无溢出。`npm run check` 通过，单测 81/81。

- [x] **UI-38** 统一频道最新单集列表的四项统计图标，保留现有间距。
  - Chromium、WebKit 验证 15 个条目在 320px 至 1280px 的七种宽度下图标正常且统计区无溢出，390px 样本保持单行，入队和整卡跳转通过。`npm run check` 通过，单测 81/81。

- [x] **UI-37** 放宽移动端单集榜及频道最新单集列表的四项统计间距。
  - Chromium、WebKit 对照 320px 至 1280px 的七种宽度，核对间距、原有换行、对齐和按钮位置。`npm run check` 通过，单测 81/81。

- [x] **UI-36** 放宽单集页头五项统计的横向间距，兼顾窄屏单行布局。
  - Chromium 和 WebKit 在 320px 至 1280px 的十种宽度及浅深色模式下核对实际横向间距，示例五项均为单行。`npm run check` 通过，单测 81/81。

- [x] **UI-35** 单集页头的频道名与关注按钮保持同一行，统计移到封面和标题下方并优先单行显示。
  - Chromium 和 WebKit 验证 320px、360px、375px、390px、767px、768px、1280px 下的浅深色布局。常规五项统计单行显示，较长数据换行时仍靠左。长频道名、省略后的箭头、关注状态、加入播放列表和频道导航均通过。`npm run check` 通过，单测 81/81。

- [x] **UI-34** 统一单集详情页头的统计图标与排版，窄屏按信息分组换行。
  - Chromium、WebKit 验证 320px、390px、767px、1280px 的浅深色布局、较大数值和发布日期缺省。复核榜单统计、频道导航和加入播放列表。`npm run check` 通过，单测 81/81。

- [x] **UI-33** 内页品牌按钮回到原榜单的历史位置，分享链接直达内页时用热榜首页替换落地页。
  - Chromium 390px、WebKit 1280px 验证四榜各往返三次，返回原榜单时历史位置不变；详情间跳转、刷新、滚动恢复、分享链接与弹层后退均通过。旧代码在首次往返就多出两步。`npm run check` 通过，单测 81/81。

- [x] **UI-32** 首页四榜的品牌按钮打开项目介绍，内页品牌按钮返回热榜首页，移除顶栏独立的热榜入口。
  - Chromium 390px、WebKit 1280px 验证四榜弹窗、频道和单集直达、404 及返回历史。`npm run check` 通过，单测 81/81。

- [x] **UI-31** 移动榜单「共 xx 条」上下留白统一为 9px。
  - Chromium、WebKit 对照 320px、390px、767px 四榜的实际坐标，首张卡片位置保持一致，1280px 桌面布局对照通过。`npm run check` 通过，单测 81/81。

- [x] **UI-30** 移动榜单单集统计的时长前增加 `clock-4` 时钟图标。
  - Chromium、WebKit 验证两张单集榜在 320px、390px 的浅深色主题均渲染图标，统计项无溢出。`npm run check` 通过，单测 81/81。

- [x] **UI-29** 统一移动榜单统计行，调整深色卡片底色、边框、封面和按钮强调色。
  - Playwright 对照线上截图和本地样式。Chromium、WebKit 用线上样本验证 320px、390px、430px、767px 四榜浅深色、窄屏换行和对齐，并检查队列、关注、卡片导航和 1280px 表格。`npm run check` 通过，单测 81/81。

- [x] **UI-28** 榜单排名箭头使用红色表示上升、绿色表示下降。
  - Chromium、WebKit 验证四榜在 390px 和 1280px 下的浅色和深色主题。`npm run check` 通过，单测 81/81。

- [x] **FIX-03** 合并重复缩略图后缀。榜单代理图加载失败时，尝试用其路径中编码的 HTTPS 原图恢复封面。
  - 示例代理图返回 404，原图返回 200。Chromium（390px、1280px）和 WebKit（390px）验证榜单不发送重复后缀的请求，且缩略图、原图和占位图分别按预期显示。`npm run check` 通过，单测 53/53。

- [x] **UI-27** 「关注播客」支持手动输入 PID 或频道链接，验证后保存到本地关注列表。
  - Chromium（320px、1280px）和 WebKit（390px）通过原生输入框验证入口位置、带参数和片段的链接、取消、无效链接、频道不可访问、重复添加及刷新恢复。用户示例频道官网返回 200，单测 28/28。

- [x] **PERF-04** 页面小宇宙图片统一请求 `@small` 版本。
  - Chromium 和 WebKit 验证榜单、详情、简介、评论、播放器及两个抽屉均直接请求对应缩略图，第三方图片与缺图占位正常。真实 CDN 示例从 21,544 字节降到 5,229 字节，单测 26/26。

- [x] **UI-26** 立即播放将单集移到队首并播放，单集入队插在当前单集之后。
  - Chromium 验证 390px 卡片、1280px 表格及频道、单集页的实际按钮操作，覆盖重复入队、暂停和空队列、队列抽屉调序、顺序续播与刷新恢复。单测 25/25。

- [x] **UI-25** 移动端顶栏右上角按钮间距改为 8px，360px 以下为 6px，狭窄空间下品牌标题可省略。
  - Chromium 和 WebKit 实测榜单与频道页顶栏不溢出，320px 下三个相邻间隙均不可点中按钮，三位数队列及收藏计数可完整展示。搜索、我的收听、播放列表及主题切换触摸验证通过。单测 25/25。

- [x] **UI-24** 去掉退役倍速的专用映射。无效本地档位回退到 1x，导入无效档位时保留当前倍速。单测 25/25，语法和差异检查通过。

- [x] **UI-23** 播放器倍速改为 0.9x / 1x / 1.1x / 1.2x / 1.3x / 1.5x / 1.75x / 2x，窄屏固定四列两行，宽屏单行。旧设置和备份中的 0.75x 与 1.25x 分别映射到 0.9x 和 1.3x。
  - Chromium 320/390/479/480/1280px 布局、选档及焦点、快捷键步进、刷新恢复与睡眠定时通过。单测 25/25，`git diff --check` 通过。

- [x] **REFACTOR-P3**（2026-11-18）`app.css` 级联架构单源化重构、跨组件冗余逻辑收敛与细节体验打磨（100% 保持既有视觉与交互）
  - **CSS 架构重构 (`public/css/app.css`)**：
    - 消除多轮迭代追加在尾部的 ~80 处重复选择器覆盖：合并重复的 `:root` / `[data-theme="dark"]` 变量定义，将 Header、榜单卡片/表格、详情页 Hero/Shownotes/评论、迷你与全屏播放器、双抽屉（播放队列与我的收听）各自的最终生效样式归入单一职责分节（11 个清晰章节）。
    - 将原本分散在 5 处的 `@media (min-width: 768px)` 与多处窄屏/短屏/减少动态效果媒体查询统一收拢到底部响应式章节，确保 `.library-panel` 桌面端 `100dvh` 高度与 `.ep-pod-row .podcast-link-pill` 水平基线对齐更加严谨。
  - **JS 公共逻辑去重与内存边界**：
    - `public/js/utils.js` 抽离统一进度文案纯函数 `formatProgressBadge`（并在 `test/frontend.test.js` 增加单测），替换 `RankBoard.js`、`PodcastView.js`、`PlaylistDrawer.js`、`LibraryDrawer.js` 四处重复的收听百分比/已播完计算逻辑（同时统一频道页已播完单集显示为 `已播完`）。
    - `PlaylistDrawer.js` 合并重复的 5 秒撤销定时器代码，与 `LibraryDrawer.js` 共享 `.drawer-head-title` / `.drawer-head-actions` / `.drawer-thumb` / `.accent-text` 样式类，清理模板内联样式。
    - `public/js/api.js` 为 `episodeDetailCache` / `podcastDetailCache` 增加 `MAX_DETAIL_CACHE = 60` 容量上限淘汰；`PlaylistDrawer.js` 升级为条目左→右 `--listen-pct` 背景进度条；`utils.js` 抽离 `inlineConfirmMixin` 为 `PlaylistDrawer`「清空」与 `LibraryDrawer`「清空历史」接入无模态框的红色高亮**原地二次确认**（`3.5s` 超时 / 点空白处 / 切 Tab / 按 `Esc` 自动取消，确认清空后仍保留 5 秒撤销兜底，含单测）；修复 Android PWA/WebAPK 底部虚拟按键导航栏被染成橙色的问题（移除 `site.webmanifest` 中写死的 `"theme_color": "#e04f26"` 并对齐 `"background_color": "#f7f4ec"`，`index.html` 改用浅/深双 `prefers-color-scheme` `<meta name="theme-color">` 配合脚本动态同步）；`index.html` 升至 `app.css?v=33`、`app.js?v=35`，`sw.js` 升至 `v8`。
  - **验证结果**：`npm test` **24/24** 全部通过，`git diff --check` 无空白异常，已提交推送并触发 Cloudflare Workers Builds 自动部署。

- [x] **FEAT-P2**（2026-11-18）实现免登录本地「我的收听」中心（关注播客 / 收听历史 / JSON 备份恢复 / OPML 导出）与 PC 桌面端全局播控快捷键
  - **P2-2「我的收听」中心完成内容**：
    - `public/js/storage.js` 新增 `xyzp_v1_favorites` 播客收藏（提取 `xyzrank` `links` 中的 RSS `xmlUrl`）、富元数据收听进度持久化（保留 `title`、`podcastName`、`pid`、`image`、`enclosureUrl`）、`exportUserDataObject` / `parseAndMergeBackupJson`（按更新时间戳智能合并收听记录与收藏）以及标准 **OPML 2.0** 生成器 `buildOpmlXml`。
    - 新建 `public/js/components/LibraryDrawer.js` 并接入 `overlayHistory.js` (`"library"`) 与 `app.js` 顶栏书签入口（含 `400px` 以下窄屏紧凑排布防溢出）：包含「关注播客」与「收听历史」双 Tab、一键续播/重播、单条移除/清空历史 5 秒撤销，以及底部 JSON 导出、JSON 导入恢复、OPML 导出。
    - `PodcastView.js`、`EpisodeView.js` 与 `RankBoard.js` 全面接入关注/取消关注按钮与四榜 `已关注` 标签高亮。
  - **PC 全局快捷键完成内容**：
    - `public/js/utils.js` 新增 `shouldIgnoreGlobalHotkey(event)`（自动避让 `INPUT`/`TEXTAREA`/`SELECT`/`contentEditable`、修饰键、IME 输入法组合及按钮/链接上的 `Space`）；`app.js` 监听全局按键支持 `Space`（播放/暂停）、`←`/`→`（-15s/+30s）、`[`/`]`（步进倍速）、`M`（静音切换，同步更新 `PlayerBar.js` 全屏静音按钮与迷你栏提示）、`/`（聚焦榜单搜索框），并在 `AboutDialog.js` 与 `PlayerBar.js` 补充快捷键提示。
    - `test/frontend.test.js` 新增收藏、RSS 提取、富历史保留、JSON 导入合并冲突消解、OPML XML 转义及全局热键守卫单测。
  - **验证结果**：用户本地验收通过（2026-11-18）。

- [x] **FEAT-P0-P1**（2026-11-18）一次性完成 P0 稳定性/缓存保护与 P1 核心收听/热榜发现升级
  - **P0 完成内容**：
    - 外链冷启动返回兜底与 404 路由：`app.js` 新增 `smartBack()`、详情页顶栏「热榜」按钮与 `/:pathMatch(.*)*` 404 视图；`EpisodeView.js` / `PodcastView.js` 无站内历史时显示「逛热榜首页」并跳转 `/`，同步补齐详情页结构化骨架节点。
    - Service Worker 弱网安全回退：`public/sw.js` 升至 `v3`，仅在 `req.mode === "navigate"` 时回退 `"/"`，静态脚本/样式使用 `ignoreSearch: true` 缓存匹配，杜绝 ES Module 收到 HTML MIME 报错。
    - D1 查询瘦身与边缘缓存：`schema.js` / `sync.js` / `boards.js` 将分类聚合缓存于 `app_state` (`genres:<syncVersion>`) 并在旧版本清理时回收；`/api/boards/meta` 与 `/api/boards/:board` 增加 `Cache-Control` 响应头及按 `syncVersion` 隔离的 Worker `caches.default` 边缘缓存。
    - 深色防闪白与同步超时：`index.html` 内联脚本在首屏渲染前同步 `data-theme` 与 `theme-color`（未手动设置时跟随系统 `prefers-color-scheme`）；`sync.js` `fetchBoardPage` 增加 12s `AbortController` 超时；清空废弃 `src/handlers/download.js` 代码。
  - **P1 完成内容**：
    - 热评时间戳一键空降：`utils.js` 新增纯函数 `parseTextWithTimestamps(text, maxSeconds)`（`test/frontend.test.js` 单测覆盖），`EpisodeView.js` 在热评正文与二级回复中无 `v-html` 渲染可点击跳播按钮。
    - 睡眠定时器：`app.js` + `PlayerBar.js` 新增 `关闭 / 播完本集 / 15分 / 30分 / 45分 / 60分` 定时功能，支持实时倒计时显示与结束前 3 秒音量渐弱淡出。
    - 榜单升降趋势、单集直跳频道与已听标记：`boards.js` 通过索引点查关联上一期 `prev_rank` 与所属播客 `podcast_pid`（`test/schema.test.js` 与 `test/sync.test.js` 单测覆盖）；`RankBoard.js` 移动端（保持 18px 排名列宽不破坏 28px 左对齐）与桌面端展示 `↑ / ↓ / 新(NEW)`、可点击播客名跳转 `/podcast/:pid` 及 `已听 XX% / 已播完` 标记。
    - 锁屏进度同步与队列增强：`app.js` 接入 `navigator.mediaSession.setPositionState` 与音频报错自动强制刷新 `enclosureUrl` 重试；`PlaylistDrawer.js` 与 `EpisodeView.js` 新增「下一首播放」、「清已播」，并为单删、清已播、清空队列统一提供 5 秒撤销。
  - **验证结果**：用户本地验收通过（2026-11-18）。

- [x] **PERF-03** 将微信字号脚本内联到 CSS 之前，按需库加载器合入已有 `utils.js`，减少首屏请求。
  - 本地 Wrangler + Chromium，390px 冷缓存首页 JS 请求 18 → 16（同源 15 → 13，CDN 3）。5 个固定地址均直接返回 HTTP 200。真实 DOMPurify / SortableJS 验证简介净化、时间戳和队列初始化，微信桥接模拟通过。单测 18/18。

- [x] **PERF-02** 使用实测 Location 固定五个版本。Vue、Vue Router、Lucide 用 `defer`，在应用入口前按序执行。进入单集页加载 DOMPurify，打开有内容的队列时加载 SortableJS。
  - 4 个测试文件通过。静态检查确认首屏只请求 3 个 CDN 脚本。模拟验证简介等待期间详情可用、净化失败不渲染原始 HTML、加载失败可重试、队列关闭后不创建拖拽实例及重新打开正常。实际 CDN 请求待联网复核。

- [x] **PERF-01** 入口页 5 个 unpkg 脚本均固定完整版本号，保留原文件路径及加载顺序。
  - 核对发布记录及 unpkg 文件目录，HTML 检查确认 5 个链接均为完整版本，`npm test` 的 4 个测试文件通过。当前环境无法解析 unpkg 域名，HTTP 状态和重定向次数待联网复核。

- [x] **DOC-01** README将Fork+Workers Builds控制台部署提前为主路径；写明自建D1替换原作者ID、空构建命令、Cloudflare内自动迁移再部署、D1令牌权限，以及运行时密钥/首次Cron等待/控制台SQL查询。新增已有Worker关联Git步骤，终端部署折叠为进阶选项，并删除已下线下载API文档。
  - 核对Cloudflare官方Builds/配置/D1迁移/Secrets/Cron文档；README TOML与仓库配置、npm脚本映射、内存SQLite执行迁移和只读SQL、文档顺序及代码围栏检查通过，`npm test`全部4个测试文件通过，diff检查通过。
  - 本轮只改文档，未连接Cloudflare仓库或部署，也未修改原Worker/D1配置；线上Git构建仍需用户按步骤连接。当前环境`.git`只读，创建index.lock失败，文档改动已留在工作区但未能提交。

- [x] **UI-22** 四榜Tab点击/横滑使用replace共用当前历史位置，详情仍push并正确返回最近榜单及滚动位置，资源v27。
  - Chromium/WebKit 390/1280px验证连续点击四榜history.length与position不增长，手机横滑同样replace；进入频道页仅新增1步，后退返回最后榜单并恢复500px滚动及audio实例；项目介绍返回优先关闭正常，再切榜单后一次返回直接到先前站点文档。页面错误0。
  - `npm test`18/18、JS语法与diff检查通过；未部署。

- [x] **UI-21**（2026-11-18）移动端榜单列表左右滑动切换相邻Tab：左滑下一个、右滑上一个，首尾不循环，保留各榜单滚动状态和全局音频实例，资源v26。
  - 仅<768px榜单页启用；12px方向锁、64px切换阈值、横向位移>纵向1.5倍且700ms内完成。排除控件、24px屏幕边缘、弹层、双指/取消手势，纵向起手不会中途触发横滑，拦截横滑后的误点击。
  - Chromium原生触摸320/390px四榜双向及首尾、短滑/斜滑/纵滑、600px滚动恢复、音频实例和正常卡片点击通过；1280px不切换。Chromium/WebKit事件验证控件/多指/取消/边缘/弹窗排除和路由后退通过，页面错误0。
  - `npm test`18/18，JS语法及diff检查通过；未部署，实体手机手感待复核。

- [x] **UI-20** 评论二级回复仅在至少3条时折叠并显示展开/收起，1～2条完整展示且无渐隐。资源版本v25。
  - Playwright 390/1280px验证0/1/2/3条边界、1～2条长回复不裁切也无mask、3条展开/收起高度及aria状态通过，页面错误0；`npm test`18/18，JS语法/diff检查通过；未部署。

- [x] **UI-19** 微信内保持设计字号：新增提前执行的 `wechatFont.js`，桥接立即可用/延迟就绪时恢复默认缩放，监听menu:setfont及pageshow，防重复订阅，接口不支持时安全降级；仅MicroMessenger环境启用。微信作用域html/body text-size-adjust固定100% important，保持普通浏览器与双指缩放原行为，资源v24。
  - Chromium/WebKit各5组桥接mock（立即/延迟/缺失/抛错/非微信）通过，页面错误0、布局尺寸保留；Chromium模拟body内联180%仍计算为100%。Linux WebKit不实现该CSS文字缩放属性，仅验证样式声明与桥接逻辑，未冒充微信原生实测。
  - `npm test`18/18、JS语法与diff检查通过；未部署，iOS/Android微信真机需部署后复核。

- [x] **UI-18** 修复项目介绍弹窗触摸滚动穿透，保留长弹窗内部滚动与关闭后的列表位置。
  - AboutDialog局部非passive触摸监听：遮罩、无溢出内容、顶部向下/底部向上滑动时preventDefault；可滚动方向交给弹窗自身，不修改根页面定位。资源版本v23。
  - Chromium原生触摸滑动验证390×844无溢出、390×480内部滚动及上下边界/遮罩均不带动600px处背景；关闭后位置保留且列表可继续滑动。WebKit两种高度触摸事件取消与内部允许滚动验证通过，页面错误0。
  - `npm test`18/18、JS语法与diff检查通过；本次未部署，实体手机待复核。

- [x] **UI-17** 修正手机端 Shownotes 渐隐：用88px背景渐变叠层替换mask-image依赖，展开/收起文案改主题强调色并加字重，资源版本升v22。
  - Chromium及WebKit均通过320/390/1280px浅深色、240px折叠/展开/收起、键盘、重载及动态高度验证，页面错误0；截图 `/tmp/xyz-review/notes-webkit-*.png`。WebKit测试禁用Service Worker以确保mock数据重载仍被拦截。
  - `npm test`18/18、diff检查通过；尚未部署本次修正，实体手机仍待用户复核。

- [x] **UI-16** 对照官网为长 Shownotes 增加240px默认预览、64px渐隐及展开/收起，短内容保持完整展示。
  - ResizeObserver测量实际正文高度；折叠正文inert避免键盘进入隐藏内容，展开可点击时间戳；收起长文滚动回简介区，重新加载默认收起。
  - Playwright 320/390/1280px浅深色、键盘展开、动态高度变化、重载及六组时间戳提示验证通过；真实节目4254px正文展开后时间戳正常启动迷你播放器，页面错误0。`npm test`18/18，JS语法/diff检查通过；未部署。

- [x] **UI-15** Header Logo 打开项目介绍模态框，包含项目用途、收听功能、来源致谢和 GitHub `icheer/xyz-podcast`。
  - 接入同URL历史；Playwright 320/390/1280px浅深色布局、返回/前进、关闭按钮、Esc、遮罩、键盘焦点循环与450px滚动位置保留验证通过，页面错误0。
  - `npm test`18/18、JS语法及diff检查通过；未部署。

- [x] **UI-14** 全屏播放器/队列通过同URL的Vue Router历史状态管理：返回依次关闭顶层弹层，之后再后退页面；手动关闭消费对应历史条目，播放器内导航先清理弹层历史再进详情。
  - 新增 `public/js/overlayHistory.js`，同URL导航不改变底层滚动；保留单一audio实例。队列删除最后一集时可移除播放器层历史并保留队列撤销；打开/关闭请求串行处理避免双击产生重复历史。
  - Playwright手机/桌面验证返回/前进/嵌套队列/手动收起/Escape/播放器内进详情/直接进入单集页/刷新展开态/连续快速返回/最后一集撤销及重复展开通过；底层滚动、音频实例、滚动锁清理正常，页面错误0。
  - `npm test`18/18，JS语法及diff检查通过；未部署。

- [x] **UI-13** 旧页面同步退出，详情仅保留120ms透明度淡入，去掉上移位移与旧页100ms淡出，避免滚动归零时仍显示旧列表。
  - Playwright帧采样复现修改前手机/桌面各7帧旧列表已归零但仍可见；修改后390/1280px均0帧。榜单及频道进入详情、后退恢复1100/1099px及频道原位置、减少动态效果设置通过，页面错误0。
  - `npm test`18/18、JS语法及diff检查通过；未部署。

- [x] **DATA-02** 核查Worker/浏览器现有请求头与浏览器限制。
  - 代码核查：xyzrank同步已有UA/Referer/Accept；Worker小宇宙抓取已有UA/Referer/Accept/Accept-Language；浏览器详情请求为cors+omit+no-referrer，保留真实浏览器生成的Origin/UA等。
  - 官方资料核对：MDN Forbidden request header、RequestInit、CORS-safelisted request header；Cloudflare HTTP headers文档确认fetch子请求附加CF-Worker。浏览器不能任意伪造Referer/Origin/Sec-*；referrer选项仅允许当前来源同源URL等合法值，额外非安全列表头可能引入CORS预检。
  - 建议：现有头无需为假设的未来反爬而堆叠；保持简单GET与当前no-referrer，按实际403/429/CORS变化调整，优先控制请求量、退避和故障可观测性。补Referer无法保证不被拦截，也不能消除CF-Worker平台标记。未修改产品代码。

- [x] **DATA-01** 调查网页热评20/21条差异，对比上游原始评论、置顶与解析结果。
  - 抽查线上热门单集前8项官网原始 `__NEXT_DATA__.props.pageProps.comments`：3项21条（1置顶+20普通），3项20条（无置顶），另2项20条（1置顶+19普通）；8项评论ID均唯一，解析后条数及置顶数与原始数据完全一致。
  - 结论：抽样未发现重复计数/多解析的bug；21条由上游提供且样本均含额外置顶评论；有置顶也可能仅20条，不能把21或20作为固定契约。上游服务端如何合并/去重置顶未公开，本次不将推断当作已证实算法。二级回复保留在replies中，不增加父评论列表条数。
  - 证据：`/tmp/xyz-comments/results.json`及8份原始HTML，运行项目parseEpisodePage逐一比对通过，检查官网页面JS也仅见置顶展示逻辑，未找到服务端列表合并实现；未修改产品代码。

- [x] **UI-12** 通过渲染后HTML中的时间戳跳转按钮判断是否显示「点击文内时间戳可跳转」。
  - Playwright六组内容验证：空内容/无时间戳/普通链接时间文本/无效时间不显示，普通有效时间戳及小宇宙原生时间戳显示；页面错误0，JS语法和diff检查通过。

- [x] **UI-11** 顶栏品牌改为「小宇宙播客热榜」，并在README补充定时同步确认方法。
  - 本地Playwright验证名称与390px无溢出；JS语法和diff检查通过。
  - 2026-11-17北京时间20:10只读查询线上D1：`20261117T12`为running，20:00:16启动，75页/7341条，podcasts偏移6400，retry_count=0、last_error=NULL、finished_at=NULL、active_sync_version=NULL，尚未全量完成。公开meta同样isComplete=false。
  - 本地ADMIN_KEY未通过线上管理接口鉴权；本轮通过已登录Wrangler只读查询核实，未手动触发/改写同步、未部署。

- [x] **UI-10** 为html/body、全屏播放器和队列滚动区设置 `overscroll-behavior-y: none`，关闭纵向边界回弹。
  - Chromium触摸事件模拟快速滑至顶部后继续滑动，采样180帧播放栏bottom均为844px；正常列表滚动保留，根页面及弹层计算样式为none，页面错误0，diff检查通过。
  - 未在实体iPhone/Safari验证原生惯性回弹；旧版浏览器不支持该CSS时不能保证屏蔽系统效果。

- [x] **UI-09** 去掉频道单集数据行叠加的顶部padding，数据与描述、按钮间距均设为8px。
  - Playwright验证320/390px全部15条上下间距均为8px，与描述左对齐误差0；1280px无横向溢出，diff检查通过。截图 `/tmp/xyz-ui02/channel-spacing-fixed.png`。

- [x] **UI-08** 频道单集底部整体右缩进64px，四项数据与上方描述文字左边缘对齐，窄屏调整间距保持单行。
  - Playwright验证320/390/1280px全部15条数据与描述左坐标误差小于1px，四项保持单行且无横向溢出；截图 `/tmp/xyz-ui02/channel-stats-text-aligned.png`，diff检查通过。

- [x] **UI-07** 简化频道最新单集卡片：移除详情按钮、整卡进入详情、移动端四项数据独占一行，播放/入队另行排列。
  - 限定榜单数据28px缩进只作用于榜单，避免影响频道列表；收听进度标签与操作放在第二行。
  - Playwright验证320/390/1280px下15条的日期/时长/播放/评论均为单行、无横向溢出；整卡及Enter跳转详情，播放/入队不触发导航；页面错误0，语法与diff检查通过。截图 `/tmp/xyz-ui02/channel-list-fixed.png`。

- [x] **UI-06** 隐藏搜索框浏览器原生清空图标，保留自定义清空按钮。
  - Playwright验证390/1280px输入AI后仅有一个自定义清空按钮，点击后内容清空且按钮隐藏；手机截图确认无重复叉号，`git diff --check`通过。

- [x] **UI-05** 将榜单卡片底部数据行右缩进28px，与封面左边缘对齐。
  - Playwright验证320/390px四榜封面与数据行左坐标一致（误差小于1px），无横向溢出；`git diff --check`通过。

- [x] **UI-04** 移除触摸时刺眼的橘红色焦点描边，将键盘焦点与搜索聚焦改为柔和中性色。
  - Playwright触摸模式验证：打开/关闭队列后按钮无outline；键盘Tab保留1px中性灰焦点；搜索聚焦无阴影、边框为中性色，浅深色均通过；`git diff --check`通过。

- [x] **UI-03** 按用户反馈去掉榜单条目彩色左线，缩小播放/加队列按钮、增加间距并移除加号圆框。
  - 验证：Playwright 实测播放/队列按钮高度28px、间距12px，已入队加号/勾选按钮边框0px且背景透明；卡片无inset彩色左线。播放/暂停、浅深色、320/390/1280px布局通过，页面错误0。截图 `/tmp/xyz-ui02/buttons-fixed.png`。

- [x] **UI-02** 按设计走查逐项改善布局、深色主题、详情阅读与交互动效
  - 完成：手机搜索展开/详情精简顶栏、三列稳定筛选、卡片层级与44px主要触控区、迷你栏精简、桌面可选指标与频道双列头部、长回复折叠、图片失败兜底、结构化骨架、深色按钮变量、自适应队列/调序菜单/置顶/5秒撤销、播放器/抽屉/路由/Toast动效、缓冲旋转、减少动态效果与弹层焦点管理。
  - 修复路由离场动画期间滚动事件可能覆盖列表保存位置的时序问题。
  - 验证：`npm test` 18/18；JS语法及 `git diff --check` 通过；Playwright 390×844、375×667、320×667、1280×800 验证。手机顶栏95.5px、首卡180.5px、四榜首卡位置一致；单条队列178.75px；虚拟DOM12卡；返回恢复1100px；搜索无结果/清空、播放/时间戳、撤销/置顶/15项鼠标拖拽、简介/回复展开、嵌套弹层Escape/焦点/滚动锁、深色按钮、图片兜底及减少动态效果通过，页面错误0。截图 `/tmp/xyz-ui02/`。
  - 未部署；P7-05/P7-06 的其余清理和完整验收保持独立。

- [x] **UI-01** 视觉与交互动效走查，仅提出建议
  - 验证：Browser MCP 成功访问线上/本地桌面页面；Playwright 截图检查 390×844、1280×800、375×667，覆盖四榜、频道/单集、播放/暂停、迷你/全屏播放器、单条队列、21 条热评与深色频道。
  - 发现：手机 Header 146px；播客榜排序方向换行；迷你栏长标题空间不足；单条队列留白过多；深色次要按钮突兀；桌面频道头部与长评论层级待改善。建议及动效规格见 `DESIGN_REVIEW.md`，截图在 `/tmp/xyz-review/`。
  - 环境限制解除后 Wrangler 与浏览器均已运行成功。未修改产品代码或部署，未将本次审查视作 P7-05/P7-06 全面回归验收。

---

## 评审整改（2026-11-23）

- [x] **PERF-05** 榜单接口不再对已发布版本的无筛选请求执行 `COUNT(*)`。
  - `COUNT(*)` 会扫完整个榜单分区：本地 workerd 实测热门播客一次首页请求读 8,277 行，其中 8,191 行来自 `COUNT(*)`，数据查询只有 81 行；按 Free Plan 每天 500 万行读取额度，约 600 次翻页即耗尽。
  - 改为读取同一请求里已查到的 `board_meta.total`；带 `q` / `genre` 的请求仍计数一次，并按同步版本缓存在 isolate 内存（已发布版本的行不再变化）。冷启动的未发布版本和 `board_meta.total` 不可用时回退到 `COUNT(*)`。响应字段不变。
  - 验证：新增 `test/boards.test.js` 与 `test/helpers/sqliteD1.js`（`node:sqlite` + 真实迁移），8 项通过，其中 3 项在改动前失败；`npm test` 36/36。本地 workerd 复测，响应的 `total` 与改前一致，读取行数：热门播客首页 8,277 → 86、第 6 页 8,677 → 486、新播客榜 218 → 86；搜索「AI」首次 9,671、同一筛选的第二页不再计数。
  - 遗留：按非排名列排序仍需全表扫描加排序，热门播客约 16,400 行/次（改前 24,578）。修复需要为排序列预计算名次并建索引，会增加每日写入，待决定方案。

- [x] **FIX-01** 一集播完后，「已播完」标记不再被后续保存覆盖。
  - 原因：`onAudioEnded` 存入 `finished: true` 后，连播切集调用的 `playTrack`、以及 `pagehide`/`beforeunload` 都会执行 `flushProgressNow()`，它固定以 `finished: false` 保存当前单集。结果是通过队列听完、或听完最后一集后关闭页面，单集都不显示「已播完」，「清已播」也清不掉。
  - 修改：`flushProgressNow` 依据 `audio.ended` 决定 `finished`。中途手动切集的行为不变。
  - 验证：新增 `test/player.test.js`（加载 `app.js` 中真实的 `methods`，配假 `<audio>` 和假 localStorage），修复前 2 项失败、修复后通过。本地 `wrangler dev` + Playwright 用 1.2 秒真实音频检查：Chromium、WebKit 各 12 项通过；换回未修复的 `app.js` 时连播后 `finished:false`、播放列表无「已播完」、`pagehide` 后标记丢失，3 项失败。

- [x] **FIX-02** 暂停时移除当前单集，不再自动播放下一集。
  - 原因：`removeFromQueue` 移除当前单集时直接调用 `playTrack(nextTrack)`，而它总会执行 `audio.play()`，暂停状态下也会开始播放。
  - 修改：`playTrack` 新增 `autoplay` 选项；`removeFromQueue` 按移除前的 `audio.paused` 决定是否自动播放。暂停时下一集只加载，`isPlaying` 和 `isBuffering` 均为 `false`。
  - 验证：`test/player.test.js` 增加暂停移除、播放中移除和中途切集 3 项（修复前「暂停移除」失败），`npm test` 41/41。同一套 Playwright 检查在 Chromium、WebKit 各 12 项通过：暂停移除后 `audio.paused === true`、迷你栏为播放图标且无加载动画，之后按播放键可正常播放；播放中移除则下一集继续播放。资源版本 `app.js?v=42`、`sw.js v16`。

- [x] **CI-01** 部署前门禁：ESLint、模块冒烟测试、GitHub Actions 与 `npm run deploy` 前自动检查。
  - ESLint 10（`eslint.config.js`，`eslint:recommended`），新增 `npm run lint`。推荐规则在现有代码中只报 3 处「重新抛错时丢失原始错误」，已改为保留 `cause`（`test/api.test.js` 覆盖兜底流程的 6 种结果，消息不变）。`npx eslint .` 通过。
  - 新增 `test/smoke.test.js`：对所有 JS 模块执行 `node --check`；按源码里的 `import` 语句逐个核对被导入的导出是否存在（入口 `app.js` 和 `sw.js` 不执行）；用与 `index.html` 同版本的 `@vue/compiler-dom`（锁定 3.5.45）编译全部组件模板及 `app.js` 内的根模板和 404 模板；校验两者版本一致。在临时副本中分别注入语法错误、导入不存在的导出、入口模板损坏、Vue 版本漂移，对应测试均失败；正常代码 4/4 通过，约 0.8 秒。
  - `package.json` 新增 `check`（`npm run lint && npm test`）和 `predeploy` 钩子。README 约定的部署命令是 `npm run db:migrate:remote && npm run deploy`，因此 Workers Builds 和本地 CLI 部署都会先跑检查；Cloudflare 文档写明 Workers Builds 不读取 `wrangler.toml` 的自定义构建命令，所以没有使用该配置。检查发生在迁移之后，README 给出了「先检查再迁移」的可选部署命令。
  - `.github/workflows/ci.yml` 在推送到 `main` 和 PR 时用 Node 24 执行 `npm ci` 与 `npm run check`（`actions/checkout@v7`、`actions/setup-node@v7`）。
  - 验证：Node 26 与 Node 24.22.1（Workers Builds 的默认版本）下 `npm run check` 均通过；在临时目录用新的锁文件执行 `npm ci` 成功；`npm run deploy -- --dry-run`（带无效令牌，不会发布）先完成 lint 和 51 项测试，再进入 `wrangler deploy` 的 dry run；把一个组件的模板改坏后（lint 不报），冒烟测试失败，同一命令以状态 1 退出，没有执行到 `wrangler deploy`。未在 GitHub 上运行工作流，也未触发线上构建。
  - 全部提交完成后对最终代码复查：Node 24.22.1 与 Node 26 下 `npm run check` 均通过（51/51）；本地 `wrangler dev` + Playwright 在 Chromium、WebKit 走查首页（榜单经新接口逻辑返回，`total` 为 791）、频道页（实时取到 15 集）、单集页（shownotes 与 21 条热评），页面错误 0；播放器检查 24/24。

- [x] **SYNC-01** 同步状态机每次调用的 D1 查询数远离 Free Plan 上限，游标逐页保存，加锁原子化。
  - 问题：每页 3 次查询（2 次写入榜单行 + 1 次 `board_meta`），游标只在整批结束时保存，加锁是先读后写。用 `test/helpers/sqliteD1.js` 对真实的 `runSyncBatch` 计数（`db.batch()` 计 1 次），93 页时各次调用为 48、49×5、19，上限是 50；总页数除以 15 余 14 或 0 时最后一次调用需要 51~54 次，`maxPages` 超过 15 时每次都超限。超限后游标退回批次起点、每 2 分钟重拉同一批、新版本不发布，这一段是按代码推断的，没有在线上复现。
  - 修改：每页的榜单行、`board_meta` 和游标合并为一个 `db.batch`。加锁改为一条带条件的 `UPDATE`，用 `meta.changes` 判断是否拿到；每页顺带把锁续到 90 秒后，批次结束释放。游标更新带 `pages_fetched` 比对，锁过期后被接管的调用在下一页写入时退出，不写游标、不记失败。标记完成、写入 `prev_sync_version` / `active_sync_version` / 分类缓存和清理旧版本在同一个 `db.batch` 里提交，每条语句以该行为 `completed` 为条件。`maxPages` 的上限由 `MAX_PAGES_PER_INVOCATION` 统一为 35。
  - 验证：`test/sync.test.js` 的状态机测试改用真实迁移和 SQLite。93 页时各次调用为 18、18×5、8；最后一批为满载的 29 页和 30 页两种规模分别是 18 + 19 和 18 + 20；`maxPages: 35` 时 38 条查询、35 次上游请求。其余用例覆盖中途失败后从断点续传、锁的等待与接管、过期调用不写游标 / 不记失败 / 不发布 / 不清理、切换失败后只补 1 次请求重试。11 种回退（如把 `board_meta` 拆成单独查询、去掉比对条件、切换不依赖完成状态）各有测试失败。`npm run check` 通过，单测 60/60（Node 24、Node 26）。
  - 本地 `wrangler dev` + 空库实测：管理接口连续调用 7 次同步完当天 94 页（764 + 16 + 130 + 8,203 条）并发布，第 8 次直接跳过；`/__scheduled`、榜单接口和搜索正常。线上未验证。

- [x] **SYNC-02** 同步失败不再累积成当天的永久失败，并且不发布残缺的版本。
  - 问题：`retry_count` 只增不减，累计 10 次就把当天标成 `failed`，之后的触发全部跳过。榜单中途的空页被当作该榜结束，会把缺了后续条目的版本发布出去并删掉上一版。
  - 修改：`retry_count` 改为连续没有存下页面的失败次数，游标语句每存一页就清零；存下过页面的失败只记 `last_error`，下一次触发重试；没有进展的失败记为 `failed` 并用 `locked_until` 退避 2、4、8、最多 16 分钟，之后自动继续。榜单中途返回空页（`items` 为空且 `offset < total`）按失败处理。发布前比较本轮声明的总条目数和当前版本，不到一半时拒绝发布并记录原因。
  - 验证：上游持续失败时，半小时窗口的 16 次触发里只有第 0、2、6、14、30 分钟发起请求，其余以 `backoff` 跳过；第 48 分钟上游恢复后接着同步，失败数清零。预置一行 `retry_count = 12`、`failed` 的旧记录，下一次触发照常接续。中途失败后的状态是 `running`、失败数 0、锁已释放。`podcasts@100` 返回空页时报错、不发布，下一次触发补齐后发布。当前版本 1,600 条而新一轮 430 条时拒绝发布，两个已发布版本原样保留。5 种回退（去掉空页检查、去掉条目数检查、不清零、不退避、把有进展的失败计数）各有测试失败。`npm run check` 通过。

- [x] **SYNC-03** 当天没同步完时在 10:00 和 18:00 接着跑，而不是等第二天。
  - 问题：Cron 只有 `08:00–08:30` 一个窗口；运行编号按触发的小时生成，之后再加触发会开一轮新的同步。管理接口的非强制调用跨过整点也会另起一轮。
  - 修改：`computeDailyRunKey` 用日期和 `08:00` 时段生成编号，全天的触发和非强制的 manual 调用都推进同一轮，`force` 仍另起一轮。Cron 改为 `0-30/2 0,2,10 * * *`，仍是 1 个 Cron Trigger（Free 账户上限 5 个）。兜底窗口沿用 15 页一批：Free Plan 每次 Cron 触发只有 10 ms CPU，本地实测一页的 JavaScript 开销中位数 0.3~0.7 ms，35 页一批有超限风险，所以没有加大批量。页面都抓完但发布失败的尝试（切换出错、条目数检查未通过）也算一次失败并等待后重试。
  - 验证：上午只跑了 15 页时，10:00 窗口 5 次触发补完并发布，全天的 `sync_runs` 只有 1 行；之后的 18:00 触发读 1 次、不发请求。整个上午窗口没跑时，10:00 窗口 7 次触发（15×6 + 3）补完 93 页。非强制 manual 调用推进同一轮且不算兜底，`force` 另起一轮。`wrangler.toml` 的 Cron 表达式有测试固定。`npm run check` 通过，单测 69/69。新的 Cron 计划没有在 Cloudflare 上部署验证。

- [x] **SYNC-04** 兜底窗口里的同步失败会发通知，每次定时触发的结果有日志可查。
  - 问题：同步失败后没有任何通知，`retry_count` 和 `last_error` 只能查数据库或调管理接口才看得到。定时入口只在出错时打一条日志，正常推进和跳过都没有记录。
  - 修改：`scheduled()` 每次触发都打一条结构化日志（完成、推进或跳过的原因、页数、累计失败数）。`runSyncBatch` 新增 `onAlert`：兜底窗口（10:00、18:00）里一次没有进展的失败，或者一次发布失败，在记下失败之后调用它。上午窗口不发；同一轮 4 小时内最多一条，用 `app_state` 的 `sync_alert:<runId>` 记上次发送的时间；投递失败不记，下一次失败再试；发布新版本时清除这些记录。`src/utils/alert.js` 的 `sendAlert` 读 `ALERT_WEBHOOK_URL`，未配置时不发。`wrangler.toml` 开启 `[observability]`，日志进 Workers Logs。
  - 验证：`test/alert.test.js` 4 项。`test/sync.test.js` 覆盖上午 16 次触发不发、10:00 窗口第一次失败发一条、4 小时后再发、当晚成功后不再发、投递失败不记为已发、发布后清除记录、存下过页面的失败不报、被接管的调用不报。本地 `wrangler dev` 上演练上游不可用的一天：08:00 失败不发，08:02 跳过；等过真实的 2 分钟后 10:00 再失败时收到 1 条通知，10:02 跳过；再等 4 分钟后 14:00 第三次失败没有新通知。Workers Logs 的保留和检索、真实推送服务没有验证，未部署。

- [x] **SYNC-05** 榜单数据没有按时更新时，页面和健康检查都能看出来。
  - 问题：当天的同步没有完成时，页面照常显示前一天的榜单，没有任何提示；`/api/health` 只检查数据库连通，外部监控发现不了数据已经过期。
  - 修改：新增前后端共享的 `public/js/freshness.js`（`isBoardDataStale`，最后更新时间超过 25 小时即过期）。根组件每 5 分钟核对一次，四个榜单顶部显示提示并带上数据的时间，桌面端顶栏的更新时间变为警示色。`/api/health` 的处理移到 `src/handlers/health.js`，`sync` 返回已发布版本、最后更新时间、数据年龄和 `stale`，仍是 1 次查询；首次同步开始超过 25 小时仍未发布也算过期。
  - 验证：浏览器检查（Chromium、WebKit，390px 和 1280px，浅深色）共 48 项：四个榜单都有提示且在顶栏下方、无横向溢出、文字对比度 6.98（浅色）和 8.25（深色）、顶栏更新时间为警示色且对比度 5.02 和 10.49、数据正常时没有提示、页面开着 5 分钟后自行出现、页面错误 0。检查中发现两个问题并已修复：数据正常时也显示提示（`new Date(null)` 是 1970 年），浅色主题下文字对比度只有 4.01。前者补了单测，旧代码下该单测失败。`npm run check` 通过，单测 81/81。最终代码经定时入口对真实上游完整同步一轮并发布（9 次触发，其中 1 次因上一个调用还在运行而跳过，共 94 页 9,113 条）；24 种人为回退各有测试失败；同一份代码重跑上面的演练，仍只收到 1 条通知。

## 交接日志（Handover Log）

| 日期 | 阶段/任务 | 完成/变更摘要 | 验证状态 | 遗留/下一步 |
|---|---|---|---|---|
| 2026-11-17 | Phase 0 (`P0-01`~`P0-04`) | 完成 `aigc-gallery`、`xyzrank.com`（4 API）、`xiaoyuzhoufm.com`（SSR `__NEXT_DATA__` 与音频 CDN 头）实测调研；确认 4 项架构决策；创建 `AGENTS.md` 与 `CHECKLIST.md` | 已通过 curl / python 脚本实测上游真实返回 | 进入 Phase 1 |
| 2026-11-17 | Phase 1 (`P1-01`~`P1-04`) | 初始化 `package.json`、`wrangler.toml`、`.gitignore`、`.dev.vars.example`、`migrations/0001_init.sql`、`src/index.js`、`src/utils/http.js`、`src/db/schema.js`、`public/index.html` 占位与 `test/schema.test.js` | `wrangler d1 migrations apply --local` 成功；`wrangler dev` `/api/health` 返回 200；`npm test` 4/4 通过 | 进入 Phase 2 |
| 2026-11-17 | Phase 2 (`P2-01`~`P2-04`) | 实现 `src/db/sync.js` 分批接力状态机（`DEFAULT_MAX_PAGES_PER_BATCH=15`）、`src/handlers/admin.js`、`src/handlers/boards.js`、接入 `scheduled()` 并修复 `wrangler.toml` `run_worker_first` 放行 `/__scheduled`；新增 `test/sync.test.js` | `npm test` 10/10 通过；`wrangler dev --test-scheduled` 实测拉取 `xyzrank.com` 全量 9,132 条入 D1，`/api/boards/*` 搜索/分类/排序正常 | 进入 Phase 3 |
| 2026-11-17 | Phase 3 (`P3-01`~`P3-04`) | 消除多余嵌套目录将仓库移至根路径；验证小宇宙官网支持浏览器 CORS 直连（`access-control-allow-origin` 动态回显 Origin），将解析器抽至前后端共享 `public/js/xyzParser.js`，后端保留 `XYZ_RELAY_URL` 可选兜底与 `/api/audio/download` | `npm test` 15/15 通过；真实浏览器（Playwright+Obscura）实测从 `http://127.0.0.1:8787/` CORS 请求小宇宙播客页与单集页均返回 `200` 并成功解析 | 进入 Phase 4 (`P4-01`~`P4-04`) |
| 2026-11-17 | Phase 4 ~ 7 (`P4-01`~`P7-03`) | 完成全部 Vue 3 Options API 前端视图（4 榜单/频道页/单集页）、全局播放器与播控抽屉、`SortableJS` 列表调序、`localStorage` 续播、Shownotes 时间戳跳转及 `test/frontend.test.js` | `npm test` **19/19** 通过；Playwright + Obscura 实测手机 (`390x844`) 与桌面 (`1280x800`) 全流程通过，0 控制台/页面报错 | 推进 `P7-04` / `P7-05` |
| 2026-11-17 | `P7-04` ~ `P7-06` | 完成线上首次部署（`https://xyz-podcast.icheer.workers.dev`）；新增 PWA、两段式卡片、骨架屏、`PlaylistDrawer` `min-height: 56vh`、`<keep-alive>` + `scrollKeeperMixin`；移除前后端音频下载功能、固定全局 `.site-header` 并接入 `--header-h` 观测、实现 `RankBoard` 移动端与桌面端虚拟滚动及单测、更新 `README.md` | PWA 与抽屉高度在上一轮通过；`P7-05` 收尾与 `P7-06` 改动因旧 `cwd` 被删未运行终端命令 | 在 `/home/projects/_ai-apps/xyz-podcast` 删除 `src/handlers/download.js`、运行 `npm test`、页面实测后提交并 `npm run deploy` |

| 2026-11-17 | UI-01 | 完成真实浏览器视觉走查并更新 DESIGN_REVIEW.md，提出布局、深色主题与动效建议 | MCP + Playwright 手机/桌面/短屏截图及操作通过 | 等待用户决定设计实施范围；P7 状态保持 |

| 2026-11-17 | UI-02 | 落实视觉审查建议，完善响应式布局、队列与动效，并修复离场滚动保存时序 | npm test 18/18；手机/桌面/短屏及拖拽、键盘、减少动效浏览器验证通过 | 本地完成，未部署 |

| 2026-11-17 | UI-03 | 按反馈移除条目彩色左线，按钮改28px并留12px间距，加号/勾选不带圆框 | Playwright浅深色/三种宽度、播放暂停及样式实测通过 | 未部署 |

| 2026-11-17 | UI-04 | 移除橘红色焦点描边及搜索光晕，保留中性灰键盘焦点 | Playwright触摸/键盘/浅深色搜索实测通过 | 未部署 |

| 2026-11-17 | UI-05 | 卡片底部数据与封面左边缘对齐 | Playwright 320/390px四榜坐标检查通过 | 未部署 |

| 2026-11-17 | UI-06 | 隐藏原生搜索清空图标，消除双叉号 | Playwright手机/桌面输入与清空、手机截图检查通过 | 未部署 |

| 2026-11-17 | UI-07 | 删除频道详情按钮、支持整卡导航，移动四项数据与操作分行 | Playwright三种宽度15条单行检查及点击/键盘验证通过 | 未部署 |

| 2026-11-17 | UI-08 | 频道单集数据与描述文字对齐 | Playwright三种宽度15条坐标、单行及溢出检查通过 | 未部署 |

| 2026-11-17 | UI-09 | 频道四项数据行上下留白统一8px | Playwright两种手机宽度15条间距检查及桌面溢出检查通过 | 未部署 |

| 2026-11-17 | UI-10 | 关闭根页面与弹层纵向边界回弹 | Chromium快速触摸滑动180帧播放栏位置稳定，仍需实体Safari核对 | 未部署 |

| 2026-11-17 | UI-11 | 修改品牌名称并说明定时同步检查方法 | 本地名称验证通过；20:10线上D1查询该轮仍running且无错误 | 等待正常Cron继续接力；本轮未部署 |

| 2026-11-17 | UI-12 | 仅存在真实时间戳跳转按钮时显示提示 | Playwright六组内容可见性验证通过 | 未部署 |

| 2026-11-17 | DATA-01 | 核实20/21热评差异来自上游原始列表，未发现本项目重复计数 | 8份官网原始HTML与项目解析器逐一比对通过 | 按上游实际条数展示 |

| 2026-11-17 | DATA-02 | 对照现有请求构造和官方文档评估Referer等标头 | 代码/MDN/Cloudflare资料核查完成 | 保持当前请求头，无产品变更 |

| 2026-11-17 | UI-13 | 消除列表进入详情前的归零闪跳，缩短新页淡入 | 手机/桌面帧采样旧列表顶部可见帧7→0，榜单/频道后退恢复通过，单测18/18 | 未部署 |

| 2026-11-17 | UI-14 | 全屏播放器和队列历史状态支持物理返回优先关闭弹层 | 手机/桌面返回前进/刷新/嵌套/快速返回及音频滚动保留验证通过；单测18/18 | 未部署 |

| 2026-11-17 | UI-15 | Logo 项目介绍弹窗与 GitHub 入口 | 320/390/1280px浅深色、返回前进、键盘/遮罩关闭、焦点及滚动保留通过；单测18/18 | 未部署 |

| 2026-11-17 | UI-16 | Shownotes 默认折叠与渐隐预览 | 手机/桌面浅深色、键盘、动态高度、重载和真实时间戳播放通过，单测18/18 | 未部署 |

| 2026-11-17 | UI-17 | 修正手机简介渐隐与展开/收起文字颜色 | Chromium/WebKit三种宽度浅深色与交互通过，单测18/18 | 本次修正未部署 |

| 2026-11-17 | UI-18 | 项目介绍弹窗触摸边界拦截，修复背景列表穿透 | Chromium原生手势及WebKit事件验证通过，长弹窗可滚动，关闭后位置和手势恢复；单测18/18 | 未部署 |

| 2026-11-17 | UI-19 | 微信设计字号锁定与桥接兼容降级 | 两引擎10组mock通过，Chromium文字缩放覆盖验证及单测18/18通过 | 未部署，微信真机待复核 |

| 2026-11-17 | UI-20 | 至少3条二级回复才折叠，少量回复去掉渐隐和按钮 | 手机/桌面0～3条及长回复完整展示、展开/收起通过；单测18/18 | 未部署 |

| 2026-11-18 | UI-21 | 移动端榜单左右横滑切换4个Tab，保护纵滚/控件/边缘及弹层 | Chromium原生320/390px与桌面回归、WebKit事件边界检查通过；单测18/18 | 未部署 |

| 2026-11-18 | UI-22 | 四榜切换共用浏览器历史位置，详情返回最近榜单 | Chromium/WebKit手机桌面连续切榜、详情/弹窗后退与滚动恢复通过；单测18/18 | 未部署 |

| 2026-11-18 | DOC-01 | README推荐Fork+Cloudflare Git部署，补充已有Worker迁移与D1自动建表/权限 | 官方文档核对、TOML/npm映射/SQLite SQL/Markdown检查及4个测试文件通过 | 未操作线上Worker，Git关联需在控制台完成 |
| 2026-11-18 | PERF-01 | 固定入口页 5 个 unpkg 脚本版本 | 发布记录、文件路径、HTML 和 4 个测试文件检查通过 | CDN 请求待联网复核 |
| 2026-11-18 | PERF-02 | 首屏脚本 defer，简介净化与队列拖拽按需加载 | 4 个测试文件及加载顺序、延迟、失败和队列状态模拟通过 | CDN 请求待联网复核 |
| 2026-11-18 | PERF-03 | 内联微信首屏初始化，合并按需库加载器 | Chromium 首页 JS 18 → 16，CDN 直接 200，主要功能及单测 18/18 通过 | 本地验证 |
| 2026-11-18 | FEAT-P0-P1 | 完成 P0（深链返回/404、SW修复、D1分类缓存+Edge Cache、深色防闪白、同步超时）与 P1（热评时间戳跳播、睡眠定时、榜单升降/新上榜+频道直跳+已听标记、锁屏进度同步、队列下一首/清已播/清空撤销、音频失效重刷）及新增单测 | 用户本地验收通过 | 已合入后续交付 |
| 2026-11-18 | FEAT-P2 | 新增免登录本地「我的收听」抽屉（关注播客、收听历史、JSON 备份恢复、OPML 2.0 导出）、四榜与内页关注联动，以及 PC 全局播控快捷键（`Space` / `←` / `→` / `[` / `]` / `M` / `/`）与单测 | 用户本地验收通过 | 进入 `REFACTOR-P3` |
| 2026-11-18 | REFACTOR-P3 | 重构单源化 `public/css/app.css`（11 个清晰章节）、抽离公共 `formatProgressBadge` / `inlineConfirmMixin`、实现播放队列背景收听进度条与原地二次确认、修复 Android PWA 底部导航栏橙色背景问题 | `npm test` 24/24 全部通过，`git diff --check` 通过 | 已推送至 `main` 触发 Cloudflare 自动部署 |
| 2026-11-18 | UI-23 | 更新倍速档位，窄屏固定四列两行 | Chromium 五种宽度、选档和持久化检查通过，单测 25/25 | 本地验证 |
| 2026-11-18 | UI-24 | 移除旧倍速专用映射 | 本地设置和备份回退验证通过，单测 25/25 | 本地验证 |
| 2026-11-20 | UI-25 | 拉开手机顶栏右上角按钮间距 | Chromium、WebKit 手机和桌面验证通过，单测 25/25 | 随 `main` 推送至 Workers Builds |
| 2026-11-23 | UI-26 | 立即播放移到队首，单集入队放到当前单集之后 | Chromium 手机和桌面实测三类页面，单测 25/25 | 本地验证 |
| 2026-11-23 | PERF-04 | 页面小宇宙图片统一使用 `@small` | CDN 下载体积及 Chromium、WebKit 请求验证通过，单测 26/26 | 本地验证 |
| 2026-11-23 | UI-27 | 手动关注 PID 或小宇宙链接 | Chromium、WebKit 按钮流程及持久化验证通过，单测 28/28 | 随 main 推送至 Workers Builds |
| 2026-11-23 | PERF-05 | 榜单接口去掉无筛选请求的 `COUNT(*)`，带筛选的计数按版本缓存 | 单测 36/36；本地 workerd 实测首页读取 8,277 → 86 行 | 排序查询的全表扫描待处理 |
| 2026-11-23 | FIX-01 | 连播切集和关闭页面不再覆盖「已播完」标记 | 单测 38/38；Chromium、WebKit 真实音频检查各 12 项通过 | 本地验证，未部署 |
| 2026-11-23 | FIX-02 | 暂停时移除当前单集只加载下一集，不自动播放 | 单测 41/41；Chromium、WebKit 真实音频检查各 12 项通过 | 本地验证，未部署 |
| 2026-11-23 | CI-01 | ESLint、模块冒烟测试、GitHub Actions 与部署前自动检查 | Node 24/26 下 `npm run check` 通过，单测 51/51；门禁拦截实测通过 | 工作流待推送后首次运行；Workers Builds 需保持部署命令为 `npm run deploy` |
| 2026-11-23 | FIX-03 | 合并重复缩略图后缀，并为榜单代理图回退到可还原的 HTTPS 原图 | Chromium、WebKit 请求验证通过，单测 53/53 | 本地验证 |
| 2026-11-23 | SYNC-01 | 同步状态机每页一次 D1 查询，游标逐页保存，加锁与版本切换原子化 | 单测 60/60；变异检查 11 项；本地 workerd 空库 94 页同步并发布 | 本地验证，未部署 |
| 2026-11-23 | SYNC-02 | 失败按连续无进展计数并退避，空页与条目数骤降的版本不发布 | 单测覆盖，变异检查 5 项 | 未部署 |
| 2026-11-23 | SYNC-03 | 全天共用同一轮同步，10:00 和 18:00 各加半小时兜底窗口 | 单测 69/69；变异检查 | 未部署，Cron 计划未在 Cloudflare 验证 |
| 2026-11-23 | SYNC-04 | 兜底窗口里的失败发通知（可选 webhook），每次定时触发写一条日志，开启 Workers Logs | 单测覆盖；本地 workerd 演练一天收到 1 条通知 | 未部署；未接真实推送服务 |
| 2026-11-23 | SYNC-05 | 榜单超过 25 小时未更新时页面显示提示，`/api/health` 带 `sync.stale` | Chromium、WebKit 48 项通过，单测 81/81；最终代码对真实上游经定时入口发布 94 页 | 本地验证，未部署 |
| 2026-11-25 | UI-28 | 榜单箭头上升用红色，下降用绿色 | Chromium、WebKit 验证四榜手机和桌面浅深色，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-29 | 打磨移动榜单统计行、深色卡片和封面 | Chromium、WebKit 四榜、三项交互及桌面回归通过，单测 81/81 | 本地验证 |
| 2026-11-26 | UI-30 | 移动单集榜的时长增加时钟图标 | Chromium、WebKit 验证窄屏浅深色，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-31 | 移动榜单条数上下留白统一为 9px | Chromium、WebKit 四榜与桌面回归通过，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-32 | 品牌按钮在首页打开介绍，在内页返回首页 | Chromium、WebKit 验证路由及弹窗，单测 81/81 | 本地验证 |
| 2026-11-26 | UI-33 | 品牌返回复用原榜单或分享落地页的历史位置 | Chromium、WebKit 验证重复往返、滚动、分享与弹层后退，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-34 | 单集详情页头统计使用单色图标并分组换行 | Chromium、WebKit 验证四种宽度的浅深色布局，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-35 | 关注按钮保持同排，统计独占完整宽度并优先单行显示 | Chromium、WebKit 验证七种宽度的浅深色布局及关注切换，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-36 | 放宽单集页头五项统计的横向间距 | Chromium、WebKit 验证十种宽度的浅深色布局，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-37 | 放宽移动单集榜和频道最新单集的统计间距 | Chromium、WebKit 对照七种宽度，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-38 | 统一频道最新单集四项统计的图标 | Chromium、WebKit 验证七种宽度和卡片操作，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-39 | 频道最新单集的移动统计间距上限调至 12px | Chromium、WebKit 对照五种宽度，单测 81/81 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-40 | 双击榜单 Tab 回到顶部并重新加载第一页 | Chromium、WebKit 验证鼠标、触屏和导航回归，单测 82/82 | 与 FIX-04 一同推送至 Workers Builds |
| 2026-11-26 | FIX-04 | 榜单分页请求按缓存实例隔离 | 慢响应和延迟回调回归，本地 Wrangler 四榜路由与 API 核对，单测 83/83 | 随 `main` 推送至 Workers Builds |
| 2026-11-26 | UI-41 | 消除手势切榜后的 Tab 灰底残留 | WebKit 验证触屏、鼠标和键盘，单测 83/83 | 本地验证 |
| 2026-11-30 | UI-42 | 播完立即出队，移除「清已播」按钮 | Chromium 和 WebKit 真实音频验证，单测 88/88 | 本地验证 |
| 2026-12-01 | UI-43 | 榜单过期时复查元信息，已有新版则提示刷新 | Chromium、WebKit 验证两种横幅和实际重载，单测 89/89 | 本地验证 |
| 2026-12-30 | UI-44 | 精简榜单导航和筛选，调整手机列表、桌面表格、详情与播放器 | Chrome Headless Shell 验证 11 种宽度及主要交互，单测 89/89 | 本地验证，未部署 |
| 2026-12-30 | PERF-06 | 五库本地化、Lucide 子集、版本化缓存 | 单测 92/92，Chrome 首屏与按需缓存、离线及升级验证通过 | 随 UI-44 推送至 Workers Builds |
| 2026-12-30 | FIX-05 | SW 安装时核对脚本类型，避免部署切换时把 HTML 当成脚本使用 | Chrome 三种升级响应、离线与单测 93/93 通过 | 随 main 推送至 Workers Builds |
| 2026-12-30 | CI-02 | 部署与 CI 自动生成 Lucide 图标及缓存引用 | 94 项测试、离线 dry-run、异常拦截和 Chrome 验证通过 | 本地验证，未部署 |
| 2026-12-30 | FIX-06 | 弹层打开时锁住页面根滚动条 | Chrome 桌面、短屏和手机验证通过，单测 94/94 | 本地验证，未部署 |
| 2026-12-30 | UI-45 | 分享整集或指定播放起点 | Chrome 三种宽度、剪贴板、测试音频及 96 项测试通过 | 本地验证，系统分享采用模拟接口 |
| 2026-12-30 | FIX-07 | 全屏播放器分享菜单改用透明拦截层阻断外部误触并收敛 Escape 退出 | Chrome 手机/桌面/短屏验证 11~12 个外部目标、菜单内操作与 UI-45 回归，`npm run predeploy` 97/97 | 随 `main` 推送至 Workers Builds |
