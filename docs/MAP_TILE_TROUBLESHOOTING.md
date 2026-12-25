# 地图瓦片源排查记录

## 2026 年 12 月 25 日生产问题

生产接口 `https://yct.shangxiaoguan.top/api/map/tile-providers` 返回：

- `临东较新瓦片`
- 模板由 YCT 代理生成，源配置默认指向 `http://ld.cmsy.xyz:19136/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.webp`
- 缩放范围为 `-5` 到 `1`

生产代理抽样请求返回透明 SVG，并带有 `X-YCT-Tile-Empty: not-found`。继续对上游 `http://ld.cmsy.xyz:19136` 做只读探测得到：

- `...tile.0.0.webp` 返回 404
- `...tile.0.0.jpeg` 返回 404
- `...tile.0.0.png` 返回 200，`Content-Type: image/png`，约 138 KB
- 上游 `unmined.map.properties.js` 明确声明 `imageFormat: "png"`

因此截图中的灰色空底不是 3D 遮罩或 POI 图层问题。代理请求了错误的 `.webp` 后缀，上游返回 404，后端按设计生成透明 SVG 占位，底图自然不可见。

## 代码修复

`/api/map/tile-proxy?source=fresh-http` 现在会从较新瓦片上游同目录的 `unmined.map.properties.js` 读取 `imageFormat`，在模板含图片扩展名时替换为 `png`、`jpeg` 或 `webp`。自定义模板没有标准图片后缀，或 metadata 不可读时保留原配置。代理不会把任意 URL 当作模板，也不会改变历史版本代理。

生产环境没有自动改变配置文件。要让线上现有发布立即恢复，需要部署包含此修复的 Web 包并重启 Web 进程。临时运维止血方案是在生产环境将：

```dotenv
YCT_TILE_FRESH_HTTP_TEMPLATE=http://ld.cmsy.xyz:19136/tiles/zoom.{z}/{xd}/{yd}/tile.{x}.{y}.png
```

然后重启 Web。建议优先部署代码修复并保留模板变量为空或使用正确的 PNG 配置，让 metadata 跟随未来重新导出格式。

## 验证

新增代理回归测试覆盖上游声明 PNG、配置模板仍写 `.webp` 时最终请求改为 `.png`，并确认响应类型是 `image/png`。现有静态瓦片格式、代理文件头识别、Web 类型检查均通过。

生产修复后可用下面的只读请求确认：

```text
GET /api/map/tile-proxy?source=fresh-http&z=-5&x=0&y=0&xd=0&yd=0
```

响应应为图片类型，不应带 `X-YCT-Tile-Empty: not-found`。如果仍返回透明 SVG，检查生产进程是否已切换到包含本修复的构建，以及 `YCT_TILE_FRESH_HTTP_TEMPLATE` 是否被旧环境变量覆盖。
