# OpenMap 城市数据 fixture

这里的 `openmap-city-fixtures.ts` 是 **2026-11-29 抓取的 CGo OpenMap 真实城市数据**的
精简摘录（字段形状真实、条目数量裁剪到回归够用），供离线校验脚本使用：

- 原始数据：`tmp/openmap-data/city__<city>__data_*.js`（侦察时从
  `https://cdn.jsdelivr.net/gh/CGo-Project/CGo-OpenMap@main/city/<city>/` 抓取，
  `tmp/` 已 gitignore，不进版本库）；
- 裁剪原则：保留所有会影响断言的分支（多线共用口、无坐标口、closed 口、地面/站厅设施段、
  装饰线路、整线未开通线路、沿革 removed/suspended、幽灵点、缺文件城市、字符串拼接沿革），
  其余车站/线路删除；坐标与中文站名保持原值；
- 数据许可：城市数据 AGPL-3.0 / ODbL，出入口/设施来自高德与各城市地铁官网，仅作测试样例；
- 维护：城市数据字段变化时先更新本 fixture 与断言，不要直接让脚本读 `tmp/` 的 500 KB 原始数据；
  `verify-openmap-transit-network.ts` 里另有一段「真实数据可选核对」，只在本地存在
  `tmp/openmap-data/` 时运行（CI 自动跳过）。
