#!/usr/bin/env python3
"""
基金实时看板 - 数据更新脚本
用途：GitHub Actions 定时运行，抓取基金数据并更新 JSON 文件

依赖：pip install requests
用法：python update.py
"""

import json
import os
import sys
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

try:
    import requests
except ImportError:
    print("请安装 requests: pip install requests")
    sys.exit(1)

# ============================================================
# 配置
# ============================================================

DATA_DIR = Path(__file__).parent.parent / "data"
CST = timezone(timedelta(hours=8))

# ============================================================
# 数据源
# ============================================================

def fetch_fund_info(fund_code: str) -> dict | None:
    """从天天基金获取基金实时估值"""
    try:
        url = f"https://fundgz.1234567.com.cn/js/{fund_code}.js"
        headers = {
            "Referer": "https://fund.eastmoney.com/",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
        }
        resp = requests.get(url, headers=headers, timeout=10)
        text = resp.text
        # 格式: jsonpgz({"fundcode":"110027","name":"...","gsz":"1.2345",...});
        import re
        match = re.search(r'jsonpgz\((.+)\)', text)
        if not match:
            return None
        data = json.loads(match.group(1))
        return {
            "code": data["fundcode"],
            "name": data["name"],
            "nav": float(data["dwjz"]),           # 最新净值
            "navDate": data["jzrq"],               # 净值日期
            "estNav": float(data["gsz"]),          # 估算净值
            "estChange": float(data["gszzl"]),     # 估算涨跌幅%
            "estTime": data["gztime"],             # 估算时间
        }
    except Exception as e:
        print(f"  ❌ 获取 {fund_code} 失败: {e}")
        return None


def fetch_fund_history(fund_code: str, days: int = 90) -> list:
    """从天天基金获取历史净值"""
    try:
        url = "https://api.fund.eastmoney.com/f10/lsjz"
        params = {
            "fundCode": fund_code,
            "pageIndex": 1,
            "pageSize": days,
            "startDate": "",
            "endDate": "",
        }
        headers = {
            "Referer": "https://fund.eastmoney.com/",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
        }
        resp = requests.get(url, params=params, headers=headers, timeout=10)
        data = resp.json()
        if not data.get("Data", {}).get("LSJZList"):
            return []
        return [
            {
                "date": item["FSRQ"],
                "nav": float(item["DWJZ"]),
                "change": float(item.get("JZZZL", 0)),
            }
            for item in data["Data"]["LSJZList"]
        ]
    except Exception as e:
        print(f"  ❌ 获取 {fund_code} 历史数据失败: {e}")
        return []


# ============================================================
# 主逻辑
# ============================================================

def load_json(filename: str) -> dict | list:
    filepath = DATA_DIR / filename
    if filepath.exists():
        with open(filepath, "r", encoding="utf-8") as f:
            return json.load(f)
    return {} if "quotes" in filename else []


def save_json(filename: str, data):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    filepath = DATA_DIR / filename
    with open(filepath, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"  💾 已保存 {filename}")


def update_quotes():
    """更新所有基金的实时行情"""
    portfolio = load_json("portfolio.json")
    watchlist = load_json("watchlist.json")
    all_funds = portfolio + watchlist

    if not all_funds:
        print("  ⚠️ 没有基金数据，请先添加基金")
        return

    quotes = {}
    success = 0
    fail = 0

    print(f"  📊 正在更新 {len(all_funds)} 只基金...")

    for fund in all_funds:
        code = fund["code"]
        info = fetch_fund_info(code)
        if info:
            quotes[code] = info
            success += 1
            print(f"  ✅ {code} {info['name']}: 估算涨跌 {info['estChange']:+.2f}%")
        else:
            fail += 1
        time.sleep(0.3)  # 避免请求过快

    # 计算持仓盈亏
    portfolio_with_pnl = []
    for fund in portfolio:
        quote = quotes.get(fund["code"])
        if quote:
            current_nav = quote["estNav"] or quote["nav"]
            pnl = (current_nav - fund["buyNav"]) * fund["shares"]
            pnl_percent = (current_nav - fund["buyNav"]) / fund["buyNav"] * 100
            portfolio_with_pnl.append({
                **fund,
                "currentNav": current_nav,
                "nav": quote["nav"],
                "estNav": quote["estNav"],
                "estChange": quote["estChange"],
                "name": quote["name"],
                "pnl": round(pnl, 2),
                "pnlPercent": round(pnl_percent, 2),
            })
        else:
            portfolio_with_pnl.append({**fund, "currentNav": None, "pnl": None})

    # 计算总资产
    total_asset = sum(
        (f["currentNav"] or f["buyNav"]) * f["shares"]
        for f in portfolio_with_pnl
    )
    total_cost = sum(f["buyNav"] * f["shares"] for f in portfolio_with_pnl)
    total_pnl = total_asset - total_cost

    # 记录今日收益
    today = datetime.now(CST).strftime("%Y-%m-%d")
    history = load_json("history.json")
    today_record = {
        "date": today,
        "totalAsset": round(total_asset, 2),
        "totalPnl": round(total_pnl, 2),
        "pnlPercent": round(total_pnl / total_cost * 100, 2) if total_cost > 0 else 0,
    }

    # 更新或添加今日记录
    history = [h for h in history if h["date"] != today]
    history.append(today_record)
    history.sort(key=lambda x: x["date"])
    history = history[-365:]  # 保留最近365天

    # 保存
    save_json("quotes.json", quotes)
    save_json("portfolio_data.json", portfolio_with_pnl)
    save_json("history.json", history)

    print(f"\n  📈 更新完成：成功 {success}，失败 {fail}")
    print(f"  💰 总资产：¥{total_asset:,.2f}，盈亏：¥{total_pnl:+,.2f}")


def update_history():
    """更新所有基金的历史净值（季报级别更新用）"""
    portfolio = load_json("portfolio.json")
    watchlist = load_json("watchlist.json")
    all_funds = portfolio + watchlist

    print(f"  📚 正在更新 {len(all_funds)} 只基金的历史净值...")

    for fund in all_funds:
        code = fund["code"]
        history = fetch_fund_history(code, days=90)
        if history:
            save_json(f"history_{code}.json", history)
            print(f"  ✅ {code}: 获取 {len(history)} 条历史数据")
        time.sleep(0.5)


def main():
    now = datetime.now(CST)
    hour = now.hour
    weekday = now.weekday()  # 0=Monday

    print(f"🕐 当前时间：{now.strftime('%Y-%m-%d %H:%M:%S')} CST")

    # 判断是否在交易时间
    is_trading_hour = (9 <= hour <= 15) and weekday < 5
    is_us_trading = (21 <= hour <= 23) or (0 <= hour <= 4)

    if is_trading_hour:
        print("📈 A股/港股交易时间，更新实时行情...")
        update_quotes()
    elif is_us_trading:
        print("🌙 美股交易时间，更新美股基金...")
        update_quotes()
    else:
        print("💤 非交易时间，更新收盘数据...")
        update_quotes()  # 仍然更新，获取最新净值

    # 每天更新一次历史数据
    history_file = DATA_DIR / "last_history_update.txt"
    last_update = ""
    if history_file.exists():
        last_update = history_file.read_text().strip()

    today = now.strftime("%Y-%m-%d")
    if last_update != today:
        print("\n📚 更新历史净值...")
        update_history()
        history_file.write_text(today)


if __name__ == "__main__":
    main()
