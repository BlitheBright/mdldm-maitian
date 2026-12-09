# 抖音开放 CLI 兜底通道（骨架）

给麦田抖音采集加一条官方 OpenAPI 备用 / 校验通道，对应适配层 `src/account-douyin-cli.mjs`。

## 定位

- **备用**：浏览器创作者中心通道改版、登录态失效或页面结构变化导致采集失败 / 为空时，回退到 CLI 拉取。
- **校验**：两条通道都跑时，按作品 ID 对齐，补缺漏作品、核对互动数。
- **不替代**浏览器主通道：播放量、粉丝数仍只能从浏览器后台拿。

## 能力边界（CLI 1.0.12 实测）

| 数据项 | CLI 是否可取 | 字段（video list 返回） |
| --- | --- | --- |
| 作品 ID / 标题 / 文案 / 发布时间 / 分享链接 / 封面 | ✅ | `ItemInfo.BaseInfo`、`VideoInfo.Cover`、`ShareInfo.Url` |
| 点赞 | ✅ | `StatisticsInfo.DiggCountI64` |
| 评论数 | ✅ | `StatisticsInfo.CommentCountI64` |
| 收藏 | ✅ | `StatisticsInfo.CollectCount` |
| 转发 | ✅ | `StatisticsInfo.ShareCountI64` |
| 播放量 | ❌ | 接口未返回，入库 `views = null` |
| 粉丝数 / 评论内容 / 回复评论 / 上传发布 | ❌ | 当前版本无命令入口 |

## 配置（config.example.json 的 douyinCli 块）

```json
"douyinCli": {
  "enabled": false,
  "bin": "可选：CLI 可执行文件路径；留空用平台默认",
  "fallbackOnly": true
}
```

- `enabled`：总开关，默认关；启用前先在本机完成 CLI 扫码授权。
- `bin`：可执行文件路径。留空时 Windows 默认 `D:\Program Files (x86)\douyin-open-cli\bin\douyin-open-cli.exe`，macOS/Linux 取 PATH 上的 `douyin-open-cli`。
- `fallbackOnly`：仅作回退，不覆盖浏览器主通道（预留字段）。

## 导出接口

- `douyinCliStatus()`：健康探针，返回 `{ enabled, valid, loggedIn, expiresAt, reason, openId }`，供采集前预检和飞书告警。
- `collectDouyinVideosViaCli({ maxPages, count })`：备用采集，返回与现有 collector 同构的 rows，可直接进 `saveAccountVideos`。

## 接入点（后续在 account-collect.mjs 里接，骨架阶段未改动现有文件）

1. 采集抖音前先跑 `douyinCliStatus()`，`valid=false` 时在结果里标记授权过期、提醒重新扫码。
2. 浏览器 `collectDouyinVideos()` 抛错或返回空时，回退调用 `collectDouyinVideosViaCli()`。
3. 双跑对齐：以作品 ID 为键合并，浏览器通道补 `views`，CLI 通道补缺漏作品。

## 注意

- CLI 授权票据约一天有效，跨天可能 `AUTH_REQUIRED`，需重新扫码；因此不适合当定时主力源。
- 本机 GitHub 直连克隆可能超时，拉取代码可改走 ZIP 下载。
