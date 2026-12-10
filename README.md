# Freedom Monitor · 市场观察

这里是 Freedom Monitor 的 GitHub Pages 发布仓库。`public/` 部署与本机版同一套市场视角、布局和指标详情，并包含按交易日保存的加密市场快照。收盘后由本机采集和生成解读，GitHub Actions 部署静态产物。

打开站点后使用访问密码解锁。页面默认显示最新日，可用日期列表、「上一交易日」和「最新」切换。有次日补录的日期可在同日的收盘版与补录版之间切换。每项指标显示自己的观测日期和状态。

日期目录在 `public/snapshots/index.json`，各交易日内容在 `public/snapshots/YYYY-MM-DD.enc.json`。数据、解读和访问密码独立于页面代码。站点包含市场数据和日终复盘解读。
