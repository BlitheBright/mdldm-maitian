// 抖音开放 CLI 适配层（骨架）：作为浏览器采集通道的备用 / 校验数据源。
//
// 能力边界（以本机 CLI 1.0.12 实测为准）：
// - 可取：作品清单、标题、文案、发布时间、分享链接、封面，以及赞 / 评 / 藏 / 转。
// - 取不到：播放量、粉丝数、评论内容；也不能发布作品、回复评论。
// - 定位：浏览器通道失败 / 为空时的回退，或双跑时按作品 ID 对齐补缺；不替代浏览器主通道。
//
// 配置见 config.example.json 的 douyinCli 块。
import { spawn } from 'node:child_process';
import { config } from './feishu.mjs';

const cliCfg = (config && config.douyinCli) || {};
const DEFAULT_BIN = process.platform === 'win32'
  ? 'D:\\Program Files (x86)\\douyin-open-cli\\bin\\douyin-open-cli.exe'
  : 'douyin-open-cli';
const BIN = cliCfg.bin || DEFAULT_BIN;
export const CLI_ENABLED = cliCfg.enabled === true;

function runCli(args, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('抖音 CLI 调用超时')); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`抖音 CLI 启动失败：${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`抖音 CLI 退出码 ${code}${err ? '：' + err.slice(0, 160) : ''}`));
      let json;
      try { json = JSON.parse(out); }
      catch { return reject(new Error('抖音 CLI 返回不是 JSON：' + out.slice(0, 160))); }
      if (json.ok === false) {
        const msg = json?.data?.err_msg || json?.error?.details || json?.error?.message || 'CLI 返回失败';
        return reject(new Error(String(msg).slice(0, 200)));
      }
      resolve(json);
    });
  });
}

// 非负安全整数；不合法返回 null（与入库校验一致）。
const int = (v) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);

// 健康探针：检查 OpenAPI 授权是否有效，供采集前预检与飞书告警使用。
// 返回 { enabled, valid, loggedIn, expiresAt, reason, openId }；探针自身失败不抛错，记到 reason。
export async function douyinCliStatus() {
  if (!CLI_ENABLED) return { enabled: false, valid: false, reason: '未启用 douyinCli' };
  try {
    const j = await runCli(['auth', 'status']);
    const d = j.data || {};
    return {
      enabled: true,
      valid: d.credential_status === 'valid' && d.logged_in === true,
      loggedIn: d.logged_in === true,
      expiresAt: d.expires_at || null,
      reason: d.reauthorization_reason || (d.reauthorization_required ? '需要重新授权' : ''),
      openId: d.open_id || null,
    };
  } catch (e) {
    return { enabled: true, valid: false, reason: e.message };
  }
}

// 单条作品 → 麦田入库行结构 { id,title,url,publishedAt,views,likes,comments,favorites,shares,extra }。
function mapVideo(item) {
  const base = item?.ItemInfo?.BaseInfo || {};
  const stat = item?.StatisticsInfo || {};
  const cover = item?.VideoInfo?.Cover?.UrlList?.[0] || null;
  const id = String(base.Id || base.GroupId || '');
  if (!/^\d+$/.test(id)) return null;
  const created = Number(base.CreateTime);
  return {
    id,
    title: String(base.ItemTitle || base.Desc || id),
    url: item?.ItemInfo?.ShareInfo?.Url || `https://www.douyin.com/video/${id}`,
    publishedAt: Number.isFinite(created) && created > 0 ? new Date(created * 1000).toISOString() : null,
    views: null, // CLI 不返回播放量，留空由浏览器通道补
    likes: int(stat.DiggCountI64),
    comments: int(stat.CommentCountI64),
    favorites: int(stat.CollectCount),
    shares: int(stat.ShareCountI64),
    extra: { cover, desc: base.Desc || null, caption: base.Caption || null, source: 'douyin-cli' },
  };
}

// 备用采集：走官方 OpenAPI 拉自己的作品清单与互动指标。
// 按 Cursor 串行翻页（Count 1–30）；只补清单 / 赞评藏转，播放量留空。
// 浏览器通道失败或为空时，由调用方（account-collect.mjs）回退到这里。
export async function collectDouyinVideosViaCli({ maxPages = 100, count = 30 } = {}) {
  if (!CLI_ENABLED) throw new Error('抖音 CLI 兜底未启用（config.douyinCli.enabled）');
  const videos = new Map();
  let maxTime = 0, page = 0;
  while (page < maxPages) {
    const args = ['video', 'list', '--count', String(count)];
    if (maxTime > 0) args.push('--max-time', String(maxTime));
    const j = await runCli(args);
    const data = j?.data?.data || {};
    const list = Array.isArray(data.AwemeList) ? data.AwemeList : [];
    for (const item of list) { const row = mapVideo(item); if (row) videos.set(row.id, row); }
    if (!data.HasMore || !data.Cursor) break;
    maxTime = Number(data.Cursor);
    if (!Number.isFinite(maxTime) || maxTime <= 0) break;
    page++;
  }
  return [...videos.values()];
}
