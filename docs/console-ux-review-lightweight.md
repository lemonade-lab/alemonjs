# ALemonJS 控制台复审 · 轻量组件版

> 历史记录，保留当时的界面、测试条件与结论。当前操作请以[控制台使用指南](./console.md)为准。

本次以当前工作区构建产物为准。上轮记录保留在[首次审查](console-ux-review.md)，打包数据见[资源体积回归](console.md#网页资源与体积回归)。以下问题表保留审查时的原始结果。

## 后续修复与复测

工作流现在检查各触发器的暂存输入，保存前说明仅提交当前内容。脚本或样式加载失败时可返回概览或重新加载控制台，重新加载后需要登录。手机通知放在标题下方，桌面通知避开保存栏。

[浏览器回归](../frontends/core-frontend/tests/console-browser.mjs)覆盖上述路径，以及菜单键盘操作、配置恢复焦点、市场与社交筛选、性能采样中断和时间范围、素材重试与移动端预览。运行 `yarn workspace @alemonjs/core-frontend build` 后执行 `yarn workspace @alemonjs/core-frontend test:browser`。故障与采样空档由测试注入。

## 第二轮组件复查

控制台基于 Preact。以下组件沿用仓库内的轻量实现，交互参考 shadcn/ui 的 [Input Group](https://ui.shadcn.com/docs/components/radix/input-group)、[Toggle Group](https://ui.shadcn.com/docs/components/radix/toggle-group)、[Alert](https://ui.shadcn.com/docs/components/radix/alert) 和 [Collapsible](https://ui.shadcn.com/docs/components/radix/collapsible)。本轮未新增前端依赖。

| 页面 | 调整与复查点 |
|---|---|
| 运行概览、性能监控 | 性能读取失败使用 Alert。采样中断使用 Collapsible，回车展开后可读具体时间。保留原生范围输入和图表时间轴。 |
| 应用管理、应用市场、安装记录、素材库 | 组合搜索和筛选。清空搜索保留选项，重置筛选清空全部条件并归还焦点。应用状态改由 Badge 统一控制，版本号与修订号相同时只显示一次。 |
| 指令中心、帮助菜单、事件响应 | 搜索框提供清空操作，指令冲突使用状态提示，设计器图层使用 Button 选中样式。画布命中区域、缩放手柄、取色器保留专用实现。 |
| 框架配置 | 配置搜索与其他列表共用输入组件，配置导入错误使用 Alert。 |
| 自动化工作流 | 星期使用多选 ToggleGroup，方向键只移动焦点，空格或回车切换。窄容器按四列换行。触发器保持单选。 |
| 好友管理、群聊管理、申请管理 | 共用账号和搜索布局。清空关键词返回第一页，保留所选机器人。账号状态与时间分开显示。 |

## 第三轮组件复查

沿用 Preact 和现有的 shadcn/ui 风格组件，未新增运行时依赖。全局命令搜索保留独立的组合框键盘逻辑。

| 组件参考 | 应用与操作 |
|---|---|
| [Field / FieldGroup](https://ui.shadcn.com/docs/components/radix/field) | 指令、插件配置与工作流目标使用显式标签。触发词、加载顺序和发送目标在离开空字段时显示提示，修正后清除。插件密钥留空保留原值。 |
| [Button Group](https://ui.shadcn.com/docs/components/radix/button-group) | 消息与节点排序、图层顺序、撤销与重做分组展示。移除按钮独立，边界位置禁用不可用方向。 |
| [Sidebar](https://ui.shadcn.com/docs/components/radix/sidebar) | 桌面可切换图标模式，浏览器本地记录偏好。960px 及以下使用 Sheet，打开后定位当前页，Esc 关闭。 |
| [Data Table](https://ui.shadcn.com/docs/components/radix/data-table) | 安装记录和插件处理器使用 Table、Pagination、Checkbox 和 Collapsible 组合，数据来自当前响应。桌面点表头依次升序、降序和恢复默认，手机用下拉框。每页 10 条，筛选回到第一页，主列始终显示。 |

浏览器用 12 条模拟处理器数据检查数值排序、翻页、筛选、隐藏列及移动排序。对安装记录检查筛选为空再恢复时保留排序。性能详情的处理器表格按需加载，避免在概览引入表单控件导致循环依赖。

## 第四轮逐页复查

本轮对照 shadcn/ui 的 [Item](https://ui.shadcn.com/docs/components/radix/item)、[Kbd](https://ui.shadcn.com/docs/components/radix/kbd)、[Separator](https://ui.shadcn.com/docs/components/radix/separator)、[Spinner](https://ui.shadcn.com/docs/components/radix/spinner) 和 [Slider](https://ui.shadcn.com/docs/components/radix/slider)，沿用项目的 Preact 组件实现。全局搜索显示结果数量，空查询下 Home 和 End 跳到首尾。输入文字后保留原生光标移动。

| 页面 | 调整与复测重点 |
|---|---|
| 运行概览 | 快捷操作使用等宽网格，手机两列。应用与任务加载异常使用 Alert。 |
| 性能监控 | 连接使用紧凑列表。历史采样仅有一个点时禁用滑块，手机时间独占一行。 |
| 应用管理 | 名称、状态与操作分区，长内容可折行。 |
| 应用市场 | 安装项共用列表布局，目录独立展示筛选数量和总量。 |
| 安装记录 | 手机搜索与操作筛选分行，记录数量由表格统一显示。 |
| 好友、群聊、申请管理 | 头像、名称及操作对齐，翻页回到结果标题。群成员弹窗沿用相同布局。 |
| 事件响应 | 筛选重置同时清空搜索和仅启用开关，保留继续传递与阻止传递。 |
| 指令中心 | 应用指令每页 15 条，搜索返回第一页。自定义指令的批量操作仍作用于全部匹配项。 |
| 帮助菜单 | 与指令和事件编辑器共享手机预览跳转，返回时恢复编辑焦点。 |
| 素材库 | 每页 24 张，预览可以用按钮或左右方向键遍历全部筛选结果。 |
| 自动化工作流 | 本地搜索已保存的任务名称、触发方式、触发词与时间，保留正在编辑的任务。 |
| 框架配置 | 搜索和只看修改时展示命中数，清空入口归入搜索框，手机控件占满可用宽度。 |

复查覆盖 14 个页面的手机截图和 6 个视口的溢出检查。手写交互继续保留在图层拖动、取色、文件上传与性能曲线采样定位等需要浏览器原生行为的地方。

## 先处理三条会中断任务的路径

| 优先级 | 实测问题 | 用户后果 | 首选改法 |
|---|---|---|---|
| P0 | 工作流切回原触发器后，其他触发器缓存不参与离开判断 | 输入在页面内还在，离开后消失 | 区分当前流程修改、其他触发器的临时输入，离开时一并检查 |
| P1 | 首次打开页面时脚本或依赖样式请求失败 | 标题出现、正文空白，恢复网络后重进也可能仍为空 | 页面级错误边界，保留导航，显示可执行的恢复操作 |
| P1 | 窄屏下成功通知覆盖配置操作栏 | 保存按钮可用，但中心点击被浮层接收 | 有固定操作栏时将通知移到栏上方，非交互区域允许点击穿透 |

P0 表示可能无提示丢失用户输入，P1 表示核心任务受阻或信息可能误导，P2 表示效率、可发现性或一致性问题。优先级依据可观察后果，未统计线上发生频率。

### A · 非当前触发器的草稿

1. 打开默认的消息工作流，切到「成员入群」，在默认频道 ID 填入 13579。
2. 切回「消息触发」。原触发词恢复，此时模拟 beforeunload 返回未拦截。再次切到「成员入群」仍能读到 13579。
3. 再切回消息触发，点击「运行概览」。实际导航成功，确认框数量为 0。回到工作流再切入群，字段为空。

[Workflows.tsx](../frontends/core-frontend/src/pages/Workflows.tsx) 的 change 只比较当前 w 和原始快照，触发器缓存另存在 triggers.current。上轮修好的慢保存保护仍有效。建议只对真正编辑过的其他触发器提醒，单纯切换再切回不应触发。保存前明确只会保存当前触发器，避免误以为一个任务可同时启用多个触发器。测试还要覆盖切换任务、保存、刷新和主动放弃。

### B · 按需资源加载失败

- 首次访问时拦截 Workflows.js，等待页面稳定。页面只有标题、搜索和刷新，浏览器报告动态导入失败。切回概览可正常操作。取消拦截再进工作流，同一会话仍只有标题。
- 新会话单独拦截 BlockList.css，打开事件响应也只显示页头。正常加载时，从概览进入响应编辑器可看到网格与固定预览。
- [App.tsx](../frontends/core-frontend/src/pages/App.tsx) 用 Suspense 处理等待，缺少页面加载错误的恢复界面。现有顶部「刷新」请求控制台数据，不能保证重新加载脚本。[Vite 社区案例](https://github.com/vitejs/vite/issues/11804)记录了同类动态导入失败；本次人为制造的是网络失败，不推定生产根因。
- 验收时分别阻断 JS 和 CSS。错误区需给出页面名、重试、返回概览；同一模块失败被缓存时提示重新载入控制台，先处理未保存内容，不做无限自动刷新。断言正文业务控件或可见错误区至少存在一个。

### C · 成功提示挡住保存

Chrome，320 × 650，框架配置。点击「刷新」，在「已同步运行状态」仍可见时把端口改为 34125。保存按钮已启用，顶部位于 y=602，中心命中的元素属于通知。通知默认约 3.2 秒后消失，悬停或聚焦会暂停计时。这个问题在文档宽度检查中不会报错。

[App.tsx](../frontends/core-frontend/src/pages/App.tsx) 将通知放在右下角，[Toast](../frontends/core-frontend/src/components/ui/toast.tsx) 保留关闭按钮，配置页底部另有固定操作栏。参考 [Carbon 通知模式](https://www.carbondesignsystem.com/building-blocks/core/components/notification/guidelines)及 [W3C 焦点遮挡说明](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum)。建议沿用文字反馈，位置与操作栏联动。验收覆盖一条和两条通知、键盘聚焦、触屏点击、横屏和安全区。除测量矩形外，还要确认点击后只出现一次保存确认框。此处没有作出 WCAG 合规结论。

## 逐页结论

以下每项包含社区依据、当前实现和可核验的调整目标。社区讨论用来理解问题，不将其他产品的个例当作通用规则。源码文件以 [pages 目录](../frontends/core-frontend/src/pages/) 为基准。

### 01 运行概览 · P2

[Grafana 社区讨论跨仪表板保留时间范围](https://community.grafana.com/t/switching-between-dashboard-while-keeping-the-time-range-selection/3262)。摘要跳转要带上读者刚才看到的范围。

- 实测「已启用自定义指令」带入 enabled，异常应用也有状态入口。保留四张统计卡。App.tsx 的性能区域显示趋势，「查看性能」跳入独立页面。
- 建议在紧凑趋势旁明确时间范围、最后采样时间。若详情已选 60 分钟，离开再返回时保留范围。冷启动只有一个点时给出「正在积累采样」，避免误读为无数据。验收用 1 个点、连续数据和接口超时三种状态。

### 02 性能监控 · P1

[Grafana 社区区分共享游标与共享提示](https://community.grafana.com/t/grafana-tooltip-customization/66221)。比较负载需要同一时间点，也需要看出哪些时间没有读数。

- 实测注入 0、5、180 秒三个时间点。chart.tsx 使用实际时间定位，但画成一条连续折线，后两点之间的 175 秒无采样。鼠标经过图表并移开后，「跟随最新」仍可点击，说明读数已停在历史位置。
- 建议将悬停预览与主动固定分开。鼠标移出恢复实时，点击、触摸或键盘选择才固定。按采样周期和允许抖动断开缺失区段，显示空档起止，不能填零。验收时三张图必须选中同一时间，空档无虚构数值，时间范围变化后同步恢复。

### 03 应用管理 · P2

[VS Code 社区反馈重载提示语义不清](https://github.com/microsoft/vscode/issues/60053)。运行状态与下次启动配置需要并列显示。Settings.tsx 的 Apps 已分别提供状态徽标与启动规则，建议保留。

- 实测选择「加载失败」后再次点当前侧栏「应用管理」，状态变回全部。指令中心同样操作却保留已启用。App.tsx 的 navigate 无条件设置筛选，而 Commands 只使用初值。
- 建议重选当前页面只回到顶部，使用明确的「重置」清筛选。概览带入的显式筛选优先。检查准备中、已停用但进程仍在运行、下次启动不同三类状态。取消停用后回到原菜单按钮的回归已通过。

### 04 应用市场 · P1

[Home Assistant 社区的更新发现问题](https://community.home-assistant.io/t/how-do-add-ons-get-updated/93537)说明用户需要知道何时检查、检查了哪些应用。

- 实测单独选「版本有变化」能看到未检查提示。先搜「测试」，分类选「功能」，再选「版本有变化」却显示「没有匹配的应用」。点检查更新后，查询及分类都变为空。Market.tsx 的空状态先判断查询条件，检查完成后主动清空筛选。
- 建议将检查状态放在列表上方，独立于结果数量。优先展示未检查、进行中或失败，再解释筛选结果。保留筛选；若变化项被隐藏，提供「查看全部变化」。用 1.0 已装、2.0 可用、一个失败仓库及无已装应用验收。

### 05 安装记录 · P2

[Home Assistant 社区关于更新前备份入口的实践](https://community.home-assistant.io/t/simple-ui-for-making-backups-of-add-ons/828036)强调先说明可恢复范围。保留前置历史表和已有回退确认。

- 实测回退确认包含 1.0 → 0.9，测试仅到取消。源码中历史记录有名称、版本、阶段、结果和时间，当前安装列表另放在下方。旧记录没有完整的前后版本链。
- 建议按应用展开时间线，第一行显示动作、结果、目标版本，第二行放时间和失败阶段。只在有可靠历史值时展示来源版本。将「回退插件」与「业务数据不会撤销」放在同一确认区域。320 宽度下不用横向寻找失败原因。

### 06 好友管理 · P2

[UX 社区讨论筛选状态保留范围](https://ux.stackexchange.com/questions/125114/saving-filter-state-in-an-application)。Social.tsx 目前在同一账号刷新时保留搜索和有效页码，账号切换会清理列表。

- 实测 35 名好友翻到第 2 页再刷新仍为 2/2，切换群聊后返回变为 1/2。输入「 对象12 」无结果，而「对象12」能匹配。
- 建议统一去掉查询两端空白，返回列表时按账号和页面恢复本次会话内的位置。换账号后不复用旧搜索结果。用重名、备注、ID、最后一页减员验证。

### 07 群聊与成员 · P1

[Discourse 按组查人讨论](https://meta.discourse.org/t/can-we-filter-people-in-user-by-group-name/44656)强调保留当前群范围。[shadcn Dropdown Menu](https://ui.shadcn.com/docs/components/radix/dropdown-menu)和 [WAI 菜单按钮模式](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/)用于核对触发方式与焦点。

- 实测侧栏内方向键循环、End、Escape、菜单打开禁言确认并取消都通过。568 × 320 横屏菜单底部约 y=266，仍在屏内。但在桌面和短横屏，菜单打开后按 Tab，侧栏仍在，焦点落到 BODY；桌面再按一次才到「关闭」。
- 建议针对 Tab 与 Shift+Tab 明确选择侧栏内下一个或上一个可达操作，Escape 才回触发器。菜单因滚动导致锚点离屏时关闭。平台没有可靠状态时保留成对动作，不猜成员身份。验收按真实 Tab 顺序记录焦点，不只判断弹窗是否可见。

### 08 申请管理 · P1

[Discourse 审核队列改版](https://meta.discourse.org/t/a-new-review-queue-layout-with-all-new-features/388194)展示对象与上下文分区，[审核动作歧义讨论](https://meta.discourse.org/t/confused-by-approve-and-reject-in-the-review-queue/115233/1)指出动作名称应说明处理对象。

- 实测每页 30 个「同意」按钮具有相同可访问名称，确认窗标题只写「同意」。模拟数据只验证行操作与焦点；[服务端 social.ts](../packages/alemonjs/src/application/runtime/console/social.ts) 实际将类型放在 name，将用户、群和时间合为 note。成功提示仅用 name 与动作时难以追溯具体对象。
- 建议按「申请类型 / 申请人 / 群 / 时间」排版。行按钮和确认框带对象，成功后聚焦下一条，末条处理后回到列表标题。若要按时间或对象排序，接口先增加结构化字段，避免解析拼接文字。

### 09 事件响应 · P1 加载恢复，P2 编辑效率

[Discourse 欢迎消息配置讨论](https://meta.discourse.org/t/can-i-send-an-automated-welcome-message-to-all-new-users/383974)说明用户首先要能找到触发条件和回复内容。继续采用「继续传递 / 阻止传递」两种选择。

- 实测直接进入群成员加入编辑器，正常时宽屏为网格、预览固定；共享样式失败时整页正文空白，见 B。EventReplies.tsx 已提供回复摘要、仅启用筛选、静默拦截和发送失败仍会拦截的说明。
- 建议把实际后果放在二态选择下方，移动端将「示例预览」做成可定位区块，点后可返回原输入位置。保留独立启用开关。检验纯文字、图片、关闭响应、阻止且消息为空四种情况。无需增加第三种策略，也无需恢复模拟对话或事件追踪。

### 10 指令中心与权限 · P2

[Discord 开源社区关于命令权限的讨论](https://github.com/discord/discord-api-docs/issues/2315)说明命令能否被看见、能否执行、对谁有效需要分别描述。

- 源码 Commands.tsx 已把状态筛选和批量操作放进自定义指令区域，显示实际变更数量，确认时按命中情况提示帮助菜单。应用指令单独检索。已启用筛选从概览进入后能保留。
- 建议在权限按钮旁用一行说明限制对象和作用域，并给出同别名共享、拒绝优先的简短解释。筛选重置规则与应用管理一致。带两条自定义指令、受限应用指令、别名和帮助规则验证，批量操作不得包含仅名称相近的应用指令。

### 11 帮助菜单与消息编辑 · P2

[discord.py 权限与指令可见性讨论](https://github.com/Rapptz/discord.py/discussions/9859)适合校准帮助预览。Commands.tsx 已写「示例目录」，按已启用规则及应用命令构造示例，实际接收人还受权限和会话限制。

- 源码中设计图「应用到回复」可替换旧内容，特定路径只保留原来的图片块。设计器退出保护已通过。建议在替换前展示会替换哪些块、会保留哪些块，并区分「应用到草稿」和「保存菜单」。
- 验收用固定文案、动态目录、已有在线图片、空目录和受限指令。分别检查取消设计、应用后离开、保存失败重试。预览不承诺所有收件人都看到同一份目录。

### 12 素材库 · P1

[WordPress 社区的素材使用位置问题](https://wordpress.org/support/topic/how-to-see-if-and-where-an-image-is-already-used/)区分未检测到引用和实际未使用。[Element Plus 图片组件](https://github.com/element-plus/element-plus/blob/dev/docs/en-US/component/image.md)提供加载失败状态的对照。

- 实测向临时状态加入一条本地素材并让图片请求返回 404。预览框显示文件名与静态引用信息，图片元素数为 0，无加载失败提示或重试。shared.tsx 的 Picture 捕获异常后不更新错误状态。
- 建议缩略图与详情分别处理加载中、失败和已加载；失败时保留文件名，显示「无法读取图片」与重试按钮，允许返回列表。引用信息继续标注为已保存内容的静态来源。分别模拟 404、超时、格式错误与重试成功。失败不能显示成未引用或暗示可删除。

### 13 自动化工作流 · P0

[n8n 社区对历史执行与当前参数不一致的反馈](https://community.n8n.io/t/execute-workflow-sub-workflow-output-shows-node-parameters-have-changed-when-viewing-past-executions/118880)提醒编辑器需要区分草稿、当前配置和历史结果。

- 优先处理 A 的隐藏草稿丢失与 B 的空白页。现有手动模拟和读取历史有请求序号检查，成员自动预览另有序号。慢保存锁定、同页往返触发器已通过。并发错序的所有组合尚未实测。
- 建议将未保存标识与当前触发器名称放在同一行，历史时间和模拟输入分区展示。手机上给编辑区和运行检查加互相跳转入口。用 A 慢 B 快、切任务、切触发器、带额外频道值再离开分别验证。无需把顺序编辑强制改成节点画布。

### 14 框架配置 · P1

[VS Code 社区讨论如何让已修改筛选易于发现](https://github.com/microsoft/vscode/issues/65214)，[UX 社区讨论列表项消失后的焦点](https://ux.stackexchange.com/questions/99344/where-to-put-focus-after-deleting-an-item-in-a-list)。Settings.tsx 已有跨区搜索、逐项恢复、提交差异以及重启标记。

- 实测仅看本次修改时恢复唯一一项，草稿保护正确解除，但焦点落到 BODY。320 宽下触发 C 的通知遮挡。冲突后草稿保留并可重试已通过。
- 建议恢复后优先聚焦下一项的恢复按钮，最后一项移除后回到「仅看本次修改 · 0」。筛选为零时提供「查看全部配置」。一次修改三个分区，逐项恢复至零，确认差异数量、焦点和实际提交内容同步。

## 组件检查清单

[ui 目录](../frontends/core-frontend/src/components/ui/) 共 27 个 TSX 文件和 collection-navigation.ts。以下分组覆盖全部组件文件。复用 shadcn/ui 的布局和状态语义，避免仅靠同名组件推断行为。审查未添加运行时依赖。

| 组件 | 当前结果与验收重点 |
|---|---|
| DropdownMenu、Sheet、Dialog、AlertDialog | 轻量菜单支持原生 Popover 和固定定位回退，嵌套确认取消已通过。补 Tab 顺序、短屏滚动和触发项消失。[shadcn 菜单与弹窗案例](https://github.com/shadcn-ui/ui/issues/4068)只作对照，本地未复现整页锁死。 |
| Toast、Alert、Skeleton、Empty | 关闭通知和正常加载通过。修复底栏遮挡、失败无反馈、未检查误作空结果。错误可操作且持续可见，成功通知不挡主动作。 |
| Input、InputGroup、NativeSelect、Textarea | 配置字段已有提示关联。统一搜索去空白；错误描述关联具体字段。聚焦数值框后弹出软键盘的真实设备体验仍待测。 |
| Checkbox、Switch、ToggleGroup、Tabs | 启用与互斥策略分开。触发器方向键通过。确认 Tab、Space、Home、End、标签点击与焦点外观，含禁用态，避免只看控件外框大小。 |
| Command、Tooltip、Collapsible、Pagination | Command 在按键处理中有合成输入保护，参考 [输入法社区问题](https://github.com/meta/astryx/issues/4892)。真实中文输入法候选确认未测试。主题提示悬停和列表页码刷新通过。折叠区有错误时应能定位字段。 |
| Chart、Progress、Table | 趋势联动通过，缺采样仍连线。容量条保留文字值。历史表检查长版本号、失败阶段和横屏阅读顺序。 |
| Button、Badge、Avatar、Card | 状态不能仅靠颜色。多行相同操作增加对象名称；头像失效时保留名称和 ID。卡片按任务选择主动作，按钮不可在通知下方失去点击区域。 |

### 独立入口与布局

- **登录与安全**。参考 [Auth0 社区关于重发验证码的讨论](https://community.auth0.com/t/wrong-attempts-count-and-resend-the-otp/84169)。固定密码登录通过；验证码倒计时、失效后重发只核对了 Access.tsx。验收还应看重发后旧码提示、登录失败后的焦点与浏览器密码填充，不在报告或截图保留凭据。
- **图片设计器**。参考 [Penpot 选中项引起滚动跳变的案例](https://github.com/penpot/penpot/issues/13002)。320 宽度下图层切换、添加色块、取消退出通过。Designer.tsx 现在只在选中项越过可视边界时调整滚动。长图层列表、画布缩放与撤销后保持定位仍需复测。
- **响应布局**。参考 [W3C 重排说明](https://www.w3.org/WAI/WCAG22/Understanding/reflow)。页面没有横向溢出只能说明文档宽度满足条件，不能证明按钮未遮挡、菜单可达或空白页已恢复。

## 验收方法与接下来应固定的用例

本地 Node 22.22.3、Playwright CLI 0.1.27、Chrome，复用已构建网页和隔离 Koa 服务。运行 `yarn workspace @alemonjs/core-frontend test:browser`，退出码 0。14 页分别以 1366、961、960、768、375、320 宽度和 812 高度进入，84 次检查通过。另用临时脚本测试 320 × 650、568 × 320、1366 × 840。临时用例没有写入正式测试。

1. **保护输入**。缓存有修改再切回初始触发器，验证同页、跨页和刷新。记录是否真正显示离开确认，不能只检查输入框当前值。
2. **恢复界面**。分别阻断 JS 和 CSS，检查可见错误和恢复操作；素材 404 后重试成功。当前脚本只验证标题、等待结束和宽度的通用遍历，个别页面有额外控件断言。
3. **可达性**。检查保存按钮中心与边缘点击命中、菜单 Tab 顺序、恢复最后一项后的焦点、按键与触控。
4. **数据解释**。组合筛选、无数据、部分检查失败、采样空档、切换账号和任务请求错序分开造例。

本次市场、社交列表、异常资源和缺采样使用模拟数据或请求拦截。没有真实安装或回退插件、处理好友申请、执行禁言、连接真实平台或发布。社区来源用于比较交互方法，不构成本产品的用户行为统计。
