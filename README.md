# 📈 基金实时看板

一个自托管的基金实时估值追踪工具，支持 A 股基金实时估值、收益曲线、大盘对比等功能。

## ✨ 功能

- 💰 **持仓管理** — 添加/编辑/删除基金，支持加仓减仓
- ⭐ **自选基金** — 关注但不持有的基金
- 📊 **实时估值** — 盘中实时估算净值，收盘后自动切换官方净值
- 📈 **日内走势** — 服务器端每 5 分钟采集，盘后可回看
- 📉 **历史净值** — 支持 1月/3月/6月/1年/全部 时间范围筛选
- 🏛️ **大盘对比** — 沪深300/上证/创业板/深成指/国债 ETF 对比
- 📏 **成本线** — 图表上显示持仓成本价横线
- 🌙 **深色模式** — 自动跟随系统主题
- 📱 **响应式** — 手机/平板/电脑自适应布局

## 🏗️ 技术栈

- **前端**: 原生 HTML/CSS/JS，纯 Canvas 图表（零依赖）
- **后端**: Cloudflare Workers（API + 定时任务）
- **存储**: Cloudflare KV
- **数据源**: 天天基金 API
- **部署**: Cloudflare Workers + Cloudflare Pages
- **定时更新**: Workers Cron（每 5 分钟）

## 📦 项目结构

```
fund-tracker/
├── workers/
│   └── api.js              # Worker 后端（API + 前端内嵌）
├── frontend.html           # 前端源码（独立文件）
├── build.js                # 打包脚本（前端 → Worker + Pages）
├── wrangler-workers.toml   # Cloudflare Workers 配置
├── wrangler.toml           # Cloudflare Pages 配置
├── DEPLOY.md               # 部署指南
└── README.md
```

## 🚀 部署

### 1. 安装 Wrangler CLI
```bash
npm install -g wrangler
wrangler login
```

### 2. 创建 KV 存储
```bash
wrangler kv:namespace create FUND_KV
```
把输出的 ID 填入 `wrangler-workers.toml`。

### 3. 部署 Worker
```bash
node build.js
wrangler -c wrangler-workers.toml deploy
```

### 4. 部署 Pages（可选，提供更好的移动端访问）
```bash
wrangler pages deploy deploy --project-name=fund-tracker
```

### 5. 设置定时更新
Workers Cron 已在 `wrangler-workers.toml` 中配置，部署后自动生效。

## 🔧 开发

### 修改前端
1. 编辑 `frontend.html`
2. 运行 `node build.js` 打包
3. 部署

### 修改 API
1. 编辑 `workers/api.js`
2. 运行 `node build.js` 打包
3. 部署

## 📝 更新日志

### v1.0.0 (2026-06-10)
- 初始版本
- 持仓管理、自选基金
- 实时估值、历史净值
- 日内走势（服务端采集）
- 大盘对比（ETF 代理）
- 加仓减仓功能
- 收盘后自动切换官方净值
- 响应式布局 + 深色模式

## 📄 License

MIT
