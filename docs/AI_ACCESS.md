# AI 接入基线

更新时间：2026-12-15

雨城通采用“A+B+D”的 AI 接入路线：先建设可发现的语义化页面和稳定公共只读 API，再通过 MCP 提供只读工具服务。当前不部署大模型、Embedding、向量数据库或站内 RAG Worker；网页版问一问优先使用访问者自己配置的模型 Key，也可以由站点配置可选的默认 Key。

## 当前公开边界

公共层只读取已经发布或明确公开的读模型，不读取草稿、审核记录、账号、后台、内部任务、票务订单和登录会话。

当前公共 API 入口：

| 能力               | 路径                              |
| ------------------ | --------------------------------- |
| API 目录           | `/api/v1/public`                  |
| OpenAPI            | `/api/v1/public/openapi`          |
| 运营内容           | `/api/v1/public/operations`       |
| 单条运营内容       | `/api/v1/public/operations/{id}`  |
| 服务目录           | `/api/v1/public/services`         |
| 公共交通概览       | `/api/v1/public/transit/overview` |
| 站内设施详情       | `/api/v1/public/transit/stations` |
| 地图地点和线路标记 | `/api/v1/public/map/markers`      |
| 地图路线规划       | `/api/v1/public/map/route-plan`   |
| 周边地点           | `/api/v1/public/map/nearby`       |
| 沿线地点           | `/api/v1/public/map/along-line`   |
| 班次查询           | `/api/v1/public/travel/schedules` |

公共响应统一使用 `data` 和 `meta`：

```ts
interface PublicApiMeta {
  apiVersion: 'v1';
  generatedAt: string;
  sourceStatus: 'ready' | 'not_configured' | 'unavailable';
  locale: 'zh-CN' | 'zh-Hant' | 'en';
  timezone: 'Asia/Shanghai';
  asOf?: string;
  canonicalUrl?: string;
  message?: string;
}

interface PublicApiErrorResponse {
  error: {
    code: 'not_found' | 'source_unavailable';
    message: string;
  };
  meta: PublicApiMeta;
}
```

AI 或第三方客户端处理时间敏感数据时，必须同时检查 `sourceStatus`、`generatedAt`、`asOf` 和 `timezone`，不能只根据正文作出“当前状态”判断。

## A 层：可发现性

当前提供：

- `/robots.txt`：允许公开页面，禁止账号、后台、认证和内部接口。
- `/sitemap.xml`：包含公开固定页面、已发布运营内容和交通线路详情。
- `/llms.txt`：提供页面、API 和 OpenAPI 的导航，不复制整库内容。
- 根布局 `WebSite` JSON-LD。
- 运营内容页 `Article` JSON-LD。
- FAQ 页 `FAQPage` JSON-LD。

`llms.txt` 只是辅助导航，不是事实源。时间敏感事实必须回到公共 API，并引用 `canonicalUrl`。

## B 层：公共只读 API

公共接口运行在现有 Next.js standalone 应用内，复用当前已发布读模型。默认响应使用短缓存和 `Access-Control-Allow-Origin: *`，但不会开放写入能力。

地图标记接口优先读取 `.yct-data/map-marker-public-snapshot.json` 中最近一次成功快照；内部任务 `runInternalTasks` 只调度后台刷新（响应的 `mapMarkerSnapshot.status` 为 `scheduled/skipped`，并携带上一次刷新结果 `lastRefresh`），不阻塞事件与通知等关键任务。刷新最长 120s，结果写入同目录 `map-marker-snapshot-refresh-status.json`，并反映在 `/api/health` 的 `mapMarkerSnapshot.lastRefresh`。公开 AI 请求和 `/api/map/markers` 本身都不再写快照。响应中的 `asOf` 表示快照数据时间，不能把请求时间当成地图数据更新时间。

生产部署需要确认：

1. `YCT_PUBLIC_SITE_URL` 使用真实公网地址，不能是 `localhost` 或 `127.0.0.1`。
2. 反向代理保留正确的公网 Host 和 HTTPS 协议。
3. 公共 API 的限流、缓存和访问日志由 Nginx 或上游网关承担。
4. 普通发版继续保留 `.env*`、`.yct-data` 和上传素材，不把这些内容打进发布包。

部署包会把本文复制为根目录 `AI_ACCESS.md`，并附带 `check-yct-web-smoke.ps1`。生产启动后执行：

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass `
  -File '.\check-yct-web-smoke.ps1' `
  -Origin 'https://yct.shangxiaoguan.top' `
  -BasePath '/'
```

烟雾检查会验证 `robots.txt`、`sitemap.xml`、`llms.txt`、公共 API 目录和 OpenAPI，同时拦截以下配置错误：

- canonical URL 或文档 URL 指向本机、内网端口、错误域名或错误 BasePath。
- `robots.txt` 的 `Host` 或 `Sitemap` 指向 localhost、错误域名或错误 BasePath。
- 公共 API 缺少 `Access-Control-Allow-Origin: *`。
- 反代把公开短缓存覆盖成全局 `no-store`。
- 公共 JSON 接口缺少 `X-Robots-Tag: noindex`。
- 地图标记接口不是 HTTP 200，或无法返回 `apiVersion: v1`。

如果反代需要限流，应根据实际流量和服务器容量在 Nginx 或上游网关中配置，并保留查询参数、`data/meta` JSON 结构和应用响应头。没有确认容量前不要在部署模板中猜测固定限额。

## QQ 机器人（问一问的聊天渠道）

[`integrations/qq-bot`](../integrations/qq-bot/README.md) 是问一问的 QQ 官方机器人接入层，作为独立 Node 进程运行，不进入 Next.js 部署包。它通过 WebSocket 接收群 @ 和单聊消息，再调用 `/api/assistant/chat`，模型 Key 只保存在机器人自己的 `.env` 里。

聊天渠道和网页的差异通过请求体里的 `channel` 表达：`qq-group` / `qq-c2c` 会在系统提示末尾追加更短、纯文本、不带引用编号和链接的回复规则；网页端不传该字段，行为不变。QQ 回复还会按被动消息窗口和次数切段，平台侧限制见 [QQ_BOT.md](./QQ_BOT.md)。

网页版问一问自 2026-12-02 起只允许登录用户使用大模型回答；QQ 机器人没有浏览器登录态，改为用机器人 / 网页端共享的 HMAC secret 对请求体签名（`x-yct-bot-signature`，与物料渲染接口同一套 secret：机器人 `QQ_BOT_MATERIAL_SECRET` ↔ 网页 `YCT_QQ_MATERIAL_SECRET`）。**部署顺序：先升级机器人包，再部署网页包**；网页先上而机器人未升级时，机器人问一问会收到 `bot_signature_required` 并提示升级。网页端未配置该 secret 时机器人问一问返回 `bot_signature_required`（服务端 503）。

## 网页版问一问的访问要求

网页版问一问按“使用谁的 Key”决定访问条件（2026-12-17 起支持匿名 BYOK）：

- **站点默认 Key**：只对已登录用户开放。`/api/assistant/chat`、`/api/assistant/transcribe`、`/api/assistant/tts` 未登录且未带访客 Key 时返回 401 `login_required`（语音接口为 `voice_key_missing`）；`/api/assistant/suggestions`（AI 推荐项）仍只允许登录用户。
- **访客自带模型 Key（BYOK）**：匿名用户也可以使用模型回答、语音识别与大模型语音合成，费用记在访客自己的 Key 上；但匿名用户拿不到账号位置、个人资料、票券、后台数据等上下文，也不会调用需要登录的工具。匿名请求不会回退到站点默认 Key。
- 未登录访客仍可使用站内搜索、地图、班次、运营信息和常见问题；导航页的实时导航、账号位置与登录专属工具仍要求登录。
- QQ 机器人是独立渠道：使用机器人自己的模型 Key，并以共享 secret 签名证明请求来自机器人进程，不受网页登录限制；QQ 用户要用到本人位置 / Wiki 资料时仍需私聊绑定并验证服务器账号。
- 嵌入模式（FluentOS / KJ OS）使用 `SameSite=None` 的独立会话 Cookie，读取登录态时会额外校验请求来自本站页面（同源 `Sec-Fetch-Site` 或本站 Origin），避免被跨站页面借用登录态；跨站嵌入的匿名站点默认 Key 请求返回 403 `forbidden_origin`。访客自带 Key 的 BYOK 请求按“用访客自己的 Key”处理，不借用登录态。

## 网页版问一问的模型 Key

网页版问一问优先使用访客自己配置的模型 Key；部署方也可以配置站点级默认模型，让登录后的用户无需填写 Key 直接提问：

| 环境变量                     | 说明                                                     |
| ---------------------------- | -------------------------------------------------------- |
| `YCT_WEB_ASSISTANT_KEY`      | 站点默认模型 Key；留空则不启用                           |
| `YCT_WEB_ASSISTANT_PROVIDER` | 默认服务商：`deepseek` / `glm` / `mimo`，默认 `deepseek` |
| `YCT_WEB_ASSISTANT_MODEL`    | 默认模型名；留空使用该服务商的默认模型                   |

解析顺序：登录校验 → 访客 Key（优先）→ 站点默认 Key（仅登录）→ 401。访客配置自己的 Key 时优先使用访客的，费用也记在访客账上；匿名用户没有站点默认 Key 兜底。`GET /api/assistant/config` 只告诉浏览器“站点是否提供默认模型 + 服务商/模型 + 当前是否已登录（`signedIn`）”，不返回 Key；前端据此决定直接提问、使用站点默认模型还是引导访客配置。

使用站点默认 Key 时，聊天和推荐项接口按来源 IP 做进程内限流（聊天 8 次/分钟、推荐项 20 次/分钟）；语音识别 10 次/分钟、语音合成 30 次/分钟（独立计数桶）。BYOK 请求不占站点限流额度，公网部署仍应由 Nginx 或上游网关承担主要限流。聊天接口只接受 JSON 请求体，语音转写接口接受 multipart 上传，因此后者在使用站点默认 Key 时额外校验同源 `Origin`；TTS 同样校验同源 `Origin`。

## 网页版问一问的语音输入（ASR）与大模型语音合成（TTS）

语音输入支持 DeepSeek / GLM / MiMo 三家 ASR，大模型语音合成支持对应的三家 TTS。两者默认跟随访客在问一问里配置的模型服务商；请求也可以用 `x-yct-provider-id` 请求头或 `providerId` 字段（ASR 为 multipart 字段、TTS 为 JSON 字段）指定，请求头优先。**站点默认模式下忽略请求里的 providerId**，只使用站点配置的默认服务商与 Key，避免把站点 Key 发到别的服务商。

### 语音识别（ASR）

浏览器只在用户主动录音时采集麦克风，把单声道 PCM 重采样为 16 kHz、16 位 PCM WAV，再上传到 `POST /api/assistant/transcribe`（multipart `file`）；服务端只负责转发和错误映射，不保存录音。各服务商适配：

| 服务商   | 上游接口                                             | 音频/限制                                                                                                                                              |
| -------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| DeepSeek | `POST /v1/tools/asr`（`file`，Bearer）               | WAV / Ogg；单段 ≤120 秒 / 8 MiB；返回 `{text,duration_ms}`                                                                                             |
| GLM      | `POST /audio/transcriptions`（`model=glm-asr-2512`） | WAV / MP3；单段 ≤30 秒 / 25 MB。超过 30 秒的 16 位 PCM WAV 会在服务端按 ≤29 秒分段、顺序识别并拼接文本；无法安全切分的超长音频返回 `400 invalid_audio` |
| MiMo     | `POST /chat/completions`（`model=mimo-v2.5-asr`）    | WAV / MP3，`input_audio` data URL，base64 ≤10 MB；`asr_options.language='auto'`；从 `choices[0].message.content` 取文本                                |

路由层统一限制上传音频与 multipart 体积（8 MiB + 256 KiB 余量）；超过返回 `413 audio_too_large`。客户端只负责展示结果与把错误码归一为配置/Key/音频/网络等提示。

访问与 Key 优先级：

1. 访客自带 Key（`x-yct-provider-key` + 可选 `x-yct-provider-id`）：匿名也允许，不校验来源、不占站点限流；不能回退站点默认 Key。
2. 没有访客 Key 时必须登录，再使用站点默认语音 Key：DeepSeek 优先 `YCT_DEEPSEEK_ASR_KEY`，其次 `YCT_WEB_ASSISTANT_KEY`，最后 `DEEPSEEK_API_KEY`；GLM / MiMo 使用 `YCT_WEB_ASSISTANT_KEY`。没有站点 Key 时返回 401 `voice_key_missing`。
3. 站点默认 Key 请求只接受同源浏览器来源（校验 `Origin` 与 Host；反向代理需要保留 Host，或配置 `x-forwarded-host` / `YCT_PUBLIC_SITE_URL`），并按来源 IP 做进程内限流（ASR 10 次/分钟）。

匿名无 Key 的 ASR 返回 401 `voice_key_missing`（不是 `login_required`），前端提示配置自己的 Key 或登录使用站点默认模型。

### 大模型语音合成（TTS）

`POST /api/assistant/tts` 接收 JSON `{ text, providerId?, gender?, language? }`，返回原始 `audio/wav`（`Cache-Control: no-store`、`X-Robots-Tag: noindex`）；失败返回 `{ error: { code, message } }`。文本先 trim，最长 1024 字符；请求体 ≤32 KiB；音频上限 32 MB。

| 服务商   | 上游接口与请求体                                                                                                                                                         | 音色                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| DeepSeek | `POST /v1/tools/tts`：`{text, voice_id, format:'wav', filter_markdown:true}`，直接返回 wav                                                                               | `stella`（女）/ `tide`（男）                                        |
| GLM      | `POST /audio/speech`：`{model:'glm-tts', input, voice, response_format:'wav', speed:1, volume:1}`                                                                        | `tongtong`（女）/ `xiaochen`（男）                                  |
| MiMo     | `POST /chat/completions`：`{model:'mimo-v2.5-tts', messages:[{role:'assistant',content}], audio:{format:'wav',voice}}`；音频在 `choices[0].message.audio.data`（base64） | 中文：`冰糖`（女）/ `苏打`（男）；英文：`Chloe`（女）/ `Milo`（男） |

`gender` 缺省或 `auto` 取女声；`language` 缺省/`zh`/`auto` 用中文音色，`en` 选英文音色（仅 MiMo 有独立英文音色），`yue` 用中文音色；MiMo 在 `yue` 时同时发送自然语言风格指令（user 消息）并在目标文本前加 `(粤语)` 风格标签（见 [MiMo 风格控制](https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/speech-synthesis-v2.5)）。DeepSeek TTS 没有语种参数，按文本自动识别普通话/粤语/英语等语种（见 [DeepSeek 语音合成](https://api-docs.deepseek.com/zh-cn/guides/tts/)）。访问策略与 ASR 相同（匿名 BYOK 允许；无访客 Key 时登录 + 站点默认 + 同源 + 按 IP 限流 30 次/分钟）；站点 TTS 只使用 `YCT_WEB_ASSISTANT_KEY`，不使用旧的 `YCT_DEEPSEEK_ASR_KEY` 回退。上游 4xx/5xx、超时、空音频等统一映射为 `invalid_request` / `invalid_key` / `too_large` / `rate_limited` / `timeout` / `provider_error`。

触发语音输入的方式（期间没有按下其他键，松开 Shift 结束录音并转写）：

- 问一问浮层或 `/ask` 页面已打开、输入框未聚焦时，按住 Shift 1 秒；
- 任意页面双击 Shift，并按住第二下 1 秒（输入框聚焦时单按 Shift 不触发，这条双击按住仍可用）；
- 长按顶栏（或二级页头部）的问一问图标约 0.6 秒，松开结束；短按仍是原来的打开搜索/问一问；
- **导航页 `/map/navigate`**：长按屏幕任意位置约 0.6 秒（按钮、输入框、进度条、弹层等交互区域除外；移动超过约 12px 视为拖动/滑动，短按/点击不触发、保持地图原行为），或双击并按住 Shift；不挂全局面板。导航页问一问的**回答会由语音播报念出**（即使导航语音播报设为关闭）；回答只在没有导航/提醒语音、没有排队导航且离下一动作有足够空余时开始，文字先显示、浮层按朗读时长延长自动消失；回答期间普通导航播报延后到回答结束按最新情况补播，极端时序下近提醒会打断回答并在播报完成后从被打断那句的开头继续。顶部单句界面无图标/标题眉/材质背景/按钮，文字白色常规字重居中，顶端色带向下均匀淡化；点击界面外区域或按 Esc 关闭。录音开始/结束、回答就绪、错误和手势提醒有短提示音（独立于导航语音播报）。手势提醒仅在运行/暂停态出现、开始导航约 20 秒后只提醒一次（准备页/到达页不提示；更多 → 问一问手势提醒一个开关同时控制文字与语音；用过一次或关闭 allPages 后不再提醒）；提醒只在没有其他语音且离下一动作有足够空余时间时显示并播报（避开近提醒/路口前缀窗口），条件不满足会延后。

焦点在输入框里时不会响应单次长按 Shift，避免和输入法、大小写输入冲突；普通双击 Shift 打开问一问的既有行为保留。转写结果写入输入框，不会自动发送。

### 导航页大模型语音播报（LLM TTS）

导航页「更多」里新增**大模型语音播报（实验）**开关，默认关闭；开启后导航起播句、动作提醒、近提醒、回答、手势提醒等语音都改走当前模型服务商（跟随问一问的模型服务商配置）的 TTS：

- 匿名用户只有在配置了自己的模型 Key 时可用；已登录用户可使用站点默认模型。没有可用配置时开关禁用并提示先配置 Key 或登录。
- 请求按句/分句切段（中文约 24 字、英文约 64 字符），首段先合成先播，播放当前段时预取下一段；起播句不再等整段长文本合成完成才开始播放。
- 交给 TTS 前把阿拉伯数字改写成文本语言读法：中文/粤语用汉字数字（时间、百分比、小数、量词前的“两”，序数“第 2 个”读“二”），英文用英文数词；避免模型把数字按字符或错误语言读出。
- 语音语言只显示当前大模型 TTS 服务商真正支持的选项：DeepSeek/MiMo 只保留中文/英文，**粤语选项已下线**（实测听感不像粤语，不再开放用户选择；DeepSeek 尾句、MiMo `(粤语)` 等后端实现保留但 UI 不触发）；GLM 只有中文。中文界面只剩“跟随”时隐藏整组语音语言控件；**英文界面提供“普通话（默认）”和“English”**，并在控件下方说明“普通话 TTS 读拼音地名更准”。只属于浏览器系统语音的地区变体（如国语/普通话、英式/美式英语）在大模型 TTS 开启时移除（英文界面收起 US/UK，只保留一个 English 选项）。关闭大模型 TTS 时，中文界面仍可能显示系统粤语音色。DeepSeek/MiMo 上的旧设置若仍是粤语，生效时会回退到允许的选项（英文默认普通话、中文回退跟随）。
- 英语播报只把**拼音部分**换回汉字，英文后缀/翻译保留：例如 `Nujiang St.` 处理后读作「怒江 Street」，而不是整条路名变成「怒江街」。`lib/map-navigation/speech-names.ts` 按 marker 源中文与英文译名对齐拼音音节，只替换英文标签中的拼音词（含 `BEITAILU` 这类全拼、`Bainiao Park` 中的 `Bainiao`、`Beizhan Rd. & Jinyang Ave.` 中的两段拼音）；`Building 10`、`Park` 等纯英文翻译保持英文。**音色跟随用户选择**：英文界面选“普通话”时，整段英语播报按中文音色（`language: 'zh'`）合成/播放，文本是“怒江 Street”这类拼音汉字 + 英文后缀；选“English”时，整段用英语音色读英文原文（不做拼音替换）；不再中英分段切换音色，也不再无条件强制普通话。浏览器系统语音同理：选普通话时有普通话系统音色就整段用普通话，没有时退回英语原文/英语音色。该替换只影响语音，不改页面显示。英文序数 `1st/2nd/3rd/21st…` 在数字口语化阶段先转成 `first/second/third/twenty-first`（`42nd → forty-second`），避免读成 `two-nd`；LLM 与浏览器共用同一转换。
- 失败（网络/服务异常/解码失败）时回退浏览器系统语音，只补播未播放的剩余片段，并提示一次已回退；用户打断/近提醒打断时立即停止当前片段，回答续播仍从句首开始。
- 导航页问一问走**快答预算**：DeepSeek / MiMo 与可关闭思考的 GLM 模型会传 `thinking: { type: 'disabled' }`；GLM-5.3/5.4 等强制思考模型无法关闭，导航快答会自动改用同系列可关闭思考的 `glm-4-flash`（普通页面仍使用用户所选模型）。`max_tokens` 收紧到 600、单轮流超时 12 秒，系统提示要求直接给一句短答、不展示思考过程。对**不调用工具**的导航短答（服务端 `meta.earlyAnswer=true`），流式回答只要第一句完整就立即显示并开始播报，同时主动结束流，不等待后续句子或整段生成完成；这类短答以第一句为准，后续即使原本会触发校验/重试也按已完整首句结束。需要工具调用（可能 `reset` 或替换首句）的请求会等工具结果校验后再播。

站点默认语音 Key 的优先级（登录用户、没有访客 Key 时）：ASR 同上一节；TTS 只用 `YCT_WEB_ASSISTANT_KEY`。站点的 ASR / TTS 能力跟随 `YCT_WEB_ASSISTANT_PROVIDER`；部署了 DeepSeek 站点 Key 的旧环境仍走 DeepSeek ASR，其他服务商的站点 Key 需要同时配置对应的默认服务商与聊天 Key。

## 事件边界

公共只读请求本身不发布领域事件。未来如果增加搜索索引或 MCP 审计，应由现有业务事件驱动监听器：

| 事件                           | 后续消费者               |
| ------------------------------ | ------------------------ |
| `ContentPublished`             | 更新运营内容索引         |
| `ContentArchived`              | 删除运营内容索引         |
| `EntityTranslationUpdated`     | 更新实体名称和别名索引   |
| `TransitDataRevisionPublished` | 更新线路、站点和拓扑索引 |
| `TravelSchedulePublished`      | 更新班次索引             |
| 对应的 POI 发布/更新事件       | 更新地图地点索引         |

监听器只能读取已发布投影并执行异步副作用，不能绕过审核直接改变公共数据。

## D：MCP（已实现）

`/api/mcp` 提供无状态、只读的 Streamable HTTP MCP 服务，与问一问共用同一份工具清单（`apps/web/lib/assistant/tools`），工具变更只注册一次，两端自动同步。

当前工具：

| 工具                      | 能力                                                           |
| ------------------------- | -------------------------------------------------------------- |
| `search_places`           | 按名称或类别检索地图地点                                       |
| `search_transit`          | 检索公交/地铁线路与站点详情，含未开通线路状态                  |
| `nearby_places`           | 以地点为圆心的周边检索                                         |
| `along_line_places`       | 线路沿线地点检索                                               |
| `line_timetable`          | 线路运营状态、首末班、上下行下一班与特殊班次标注               |
| `plan_journey`            | 按客运班次规划起终点换乘                                       |
| `plan_route`              | 地图路线规划（步行、打车、公共交通），可导航方案附模拟导航链接 |
| `plan_navigation`         | 步行/打车路线的逐向导航指令与模拟导航链接                      |
| `poi_notices`             | 地点当前生效的运营公告                                         |
| `service_notices`         | 客运停运与调整公告                                             |
| `network_health`          | 线网数据健康摘要                                               |
| `search_wiki`             | 检索临东 Wiki，区分超时与无结果                                |
| `list_material_templates` | 已发布的物料模板                                               |
| `search_site_content`     | 运营公告、服务目录与 FAQ 检索                                  |
| `search_release_notes`    | 按版本/关键词检索版本更新日志                                  |
| `get_operation_detail`    | 按 ID 读取运营公告正文                                         |
| `query_travel_schedules`  | 按站点、日期、类型浏览客运班次列表                             |
| `get_server_status`       | 服务器状态与在线玩家名单                                       |
| `railway_station`         | 中国铁路车站档案                                               |
| `railway_train`           | 中国铁路车次时刻、经停与正晚点                                 |
| `railway_bigscreen`       | 12306 车站出发/到达大屏                                        |
| `railway_emu`             | 动车组车组配属与近期担当                                       |
| `railway_prefix`          | 车次字头规则                                                   |
| `weather_current`         | 城市天气（需要登录）                                           |
| `metro_station`           | 真实城市地铁车站（含站外换乘/国铁接驳与出入口）                |
| `metro_line`              | 真实城市地铁线路（站序、首末班与未开通区段）                   |

约束：

- 匿名可用，不读取账号、后台、票务订单和登录会话，也没有写入能力。
- 协议版本为 `2025-06-18` / `2025-03-26` / `2024-11-05`，不支持 resources、prompts 和批量请求。
- 引用链接在 MCP 响应中会转换为绝对地址；`initialize` 的 instructions 会给出站点地址与 MCP 端点。
- 当前限流为进程内内存（来源 IP 每分钟 60 次）。多实例部署时应改由上游网关限流，或替换为共享存储实现，否则每个实例会独立计数。
- 工具复用已发布的读模型；`sourceStatus`、`asOf`、时区等时间语义仍以公共 API 或引用中的 `asOf` 为准。
- 问一问里的工具结果还可能带结构化卡片；MCP 只接收 `summary` 与 `references`，不渲染卡片，因此需要 MCP 客户端也能看到的信息必须写进 `summary` 或 `references`。
