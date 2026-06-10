# 🚀 部署指南

## 方案一：Cloudflare Workers（推荐，每分钟更新）

### 步骤 1：注册 Cloudflare
1. 打开 https://dash.cloudflare.com/sign-up
2. 填邮箱 + 密码，注册
3. 去邮箱验证

### 步骤 2：安装 Wrangler CLI
```bash
npm install -g wrangler
```

### 步骤 3：登录 Cloudflare
```bash
wrangler login
```
会弹出浏览器，授权即可。

### 步骤 4：创建 KV 存储
```bash
cd fund-tracker
wrangler kv:namespace create FUND_KV
wrangler kv:namespace create FUND_KV --preview
```
把输出的 ID 复制下来，填入 `wrangler.toml`：
```toml
[[kv_namespaces]]
binding = "FUND_KV"
id = "你的KV_ID"           # ← 改这里
preview_id = "你的PREVIEW_ID" # ← 改这里
```

### 步骤 5：部署
```bash
wrangler deploy
```
部署成功后会给你一个 URL，类似：
```
https://fund-tracker.xxx.workers.dev
```

### 步骤 6：设置定时更新
1. 打开 https://cron-job.org 注册（免费）
2. 创建新任务：
   - URL: `https://你的worker地址/api/update`
   - 间隔: 每 1 分钟
   - 方法: POST
3. 保存并启用

### 步骤 7：打开网页
用手机浏览器打开 `https://你的worker地址.workers.dev`
微信收藏这个链接，随时查看！

---

## 方案二：GitHub Pages（备选，每30分钟更新）

### 步骤 1：创建 GitHub 仓库
```bash
cd fund-tracker
git init
git add .
git commit -m "Initial commit"
```
在 GitHub 上创建仓库 `fund-tracker`，然后：
```bash
git remote add origin https://github.com/你的用户名/fund-tracker.git
git push -u origin main
```

### 步骤 2：启用 GitHub Pages
1. 打开仓库 → Settings → Pages
2. Source: Deploy from a branch
3. Branch: main, 文件夹: / (root)
4. 保存

### 步骤 3：配置 GitHub Actions
1. 打开仓库 → Settings → Actions → General
2. 选择 "Allow all actions"
3. 保存

### 步骤 4：添加基金数据
创建 `data/portfolio.json`：
```json
[
  {
    "code": "110027",
    "name": "易方达安心回报债券A",
    "buyNav": 2.1777,
    "shares": 1000,
    "type": "fund",
    "market": "cn"
  }
]
```

### 步骤 5：手动触发一次更新
打开仓库 → Actions → Update Fund Data → Run workflow

### 步骤 6：访问
`https://你的用户名.github.io/fund-tracker`

---

## 添加基金后的操作

### 持仓基金
在网页上点击 "+" 按钮，输入：
- 基金代码（如 110027）
- 买入净值（你买入时的价格）
- 持有份额（你买了多少份）

### 自选基金
在"自选"页面点击 "+" 按钮，输入基金代码即可。

---

## 常见问题

### Q: 数据更新不及时？
A: 检查 cron-job.org 是否正常运行，Cloudflare Workers 是否有错误日志。

### Q: 基金估值不准？
A: 估值是基于最新季报持仓估算的，季报更新后会自动更准。

### Q: 美股基金怎么看？
A: 系统会自动识别市场交易时间，美股时段（北京时间 21:30-04:00）会自动更新。

### Q: 数据会丢失吗？
A: Cloudflare KV 是持久化存储，不会丢失。但建议定期备份。
