"""
generate_picks_report.py
========================
Standalone script — replicates the exact logic of /api/best-picks (api2.py)
plus the standalone report logic directly against the DB.

Produces a .txt report with 3 sections:
  1. TOP PICKS        — best indicator per company, ranked by success rate
                        (same vectorised execution-aware logic as api2.py)
  2. BEST INDICATORS  — each indicator's aggregate stats + top companies
                        (historical aggregate statistics)
  3. STRATEGY GUIDE   — every qualifying company with verdict & price

Usage:
    python generate_picks_report.py
"""

import os, sys
import psycopg2
import numpy as np
from datetime import datetime
from collections import defaultdict
from dotenv import load_dotenv
import requests
from bs4 import BeautifulSoup
import time
import re

load_dotenv()

# ── Configuration ─────────────────────────────────────────────────────────────
TARGET      = 5.0   # Target profit %
DAYS        = 20    # Holding days
TOP_N       = 10    # Top N picks
MIN_RATE    = 50.0  # Min success %
MIN_SIGNALS = 10    # Min completed signals
FILTER_DATE = None  # Signal date (None = latest)
FETCH_NEWS  = True  # Always fetch live news

ALL_INDICATORS = [
    'SMA5','SMA10','SMA20','SMA50','SMA100','SMA200',
    'RSI7','RSI14','RSI21','RSI50','RSI80',
    'BB10_Upper','BB10_Middle','BB10_Lower',
    'BB20_Upper','BB20_Middle','BB20_Lower',
    'BB50_Upper','BB50_Middle','BB50_Lower',
    'BB100_Upper','BB100_Middle','BB100_Lower',
    'Short','Long','Standard',
    'STOCH5','STOCH9','STOCH14','STOCH21','STOCH50',
]

# ── Helpers ───────────────────────────────────────────────────────────────────
def get_conn():
    return psycopg2.connect(
        host=os.getenv("DB_HOST", "localhost"),
        port=int(os.getenv("DB_PORT", 5432)),
        database=os.getenv("DB_NAME", "NseStock"),
        user=os.getenv("DB_USER", "postgres"),
        password=os.getenv("DB_PASSWORD", "root"),
    )

def clean(sym):
    return sym.replace("NSE:", "").strip()

def disp(ind):
    return f"MACD_{ind}" if ind in ("Short", "Long", "Standard") else ind

def stars(n):
    if n >= 100: return "★★★★★"
    if n >= 50:  return "★★★★"
    if n >= 20:  return "★★★"
    if n >= 10:  return "★★"
    return "★"

def verdict(rate, n_inds):
    if rate >= 80 and n_inds >= 3: return "🟢 STRONG BUY"
    if rate >= 70 and n_inds >= 2: return "🟢 BUY"
    if rate >= 60:                  return "🟡 WATCH"
    if rate >= 50:                  return "🟡 CAUTIOUS"
    return "🔴 SKIP"

# ── Live News Fetcher ─────────────────────────────────────────────────────────
def fetch_live_news(symbol_clean, max_results=5):
    """
    Fetch live news for a company from Google News RSS feed.
    Returns list of dicts: [{"title": str, "link": str, "published": str, "source": str}]
    Falls back gracefully on errors.
    """
    try:
        # Google News RSS search for company name
        query = f"{symbol_clean} stock NSE India"
        url = f"https://news.google.com/rss/search?q={requests.utils.quote(query)}&hl=en-IN&gl=IN&ceid=IN:en"
        
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"
        }
        
        response = requests.get(url, headers=headers, timeout=10)
        if response.status_code != 200:
            return []
        
        soup = BeautifulSoup(response.content, "xml")
        items = soup.find_all("item", limit=max_results)
        
        news = []
        for item in items:
            title_tag = item.find("title")
            link_tag  = item.find("link")
            pub_tag   = item.find("pubDate")
            source_tag = item.find("source")
            
            if title_tag and link_tag:
                news.append({
                    "title":     title_tag.text.strip(),
                    "link":      link_tag.text.strip(),
                    "published": pub_tag.text.strip() if pub_tag else "N/A",
                    "source":    source_tag.text.strip() if source_tag else "Google News",
                })
        
        return news
    
    except Exception as e:
        # Fail silently — news is optional
        return []


def fetch_news_batch(symbols_clean, max_per_symbol=3, delay=1.0):
    """
    Fetch news for multiple symbols with rate limiting.
    Returns {symbol: [news_items]}
    """
    news_map = {}
    total = len(symbols_clean)
    
    for i, sym in enumerate(symbols_clean, 1):
        print(f"   → Fetching news for {sym} ({i}/{total})...", end="\r")
        news_map[sym] = fetch_live_news(sym, max_results=max_per_symbol)
        if i < total:
            time.sleep(delay)  # Rate limit to avoid blocking
    
    print()  # Clear progress line
    return news_map

# ── Step 1: Resolve signal date & get today's symbols ────────────────────────
def get_signal_date_and_symbols(cur):
    if FILTER_DATE:
        from datetime import datetime as _dt
        latest_date = _dt.strptime(FILTER_DATE, "%Y-%m-%d").date()
    else:
        cur.execute("SELECT MAX(trade_date) FROM daily_prices")
        latest_date = cur.fetchone()[0]

    # Symbols with BUY signal on that date
    cur.execute("""
        SELECT DISTINCT symbol FROM (
            SELECT symbol FROM smatbl   WHERE signal='BUY' AND trade_date=%s
            UNION
            SELECT symbol FROM rsitbl   WHERE signal='BUY' AND trade_date=%s
            UNION
            SELECT symbol FROM bbtbl    WHERE signal='BUY' AND trade_date=%s
            UNION
            SELECT symbol FROM macdtbl  WHERE signal='BUY' AND trade_date=%s
            UNION
            SELECT symbol FROM stochtbl WHERE signal='BUY' AND trade_date=%s
        ) t ORDER BY symbol
    """, [latest_date] * 5)
    symbols = [r[0] for r in cur.fetchall()]
    return latest_date, symbols

# ── Step 2: Load price history for symbols ───────────────────────────────────
def load_prices(cur, symbols):
    if not symbols:
        return {}
    cur.execute("""
        SELECT symbol, trade_date, close_price, high_price, low_price, open_price
        FROM daily_prices
        WHERE symbol = ANY(%s)
        ORDER BY symbol, trade_date
    """, (symbols,))

    raw = defaultdict(lambda: {"dates":[], "close":[], "high":[], "low":[], "open":[]})
    for sym, td, c, h, l, o in cur.fetchall():
        raw[sym]["dates"].append(td)
        raw[sym]["close"].append(float(c))
        raw[sym]["high"].append(float(h))
        raw[sym]["low"].append(float(l))
        raw[sym]["open"].append(float(o))

    cache = {}
    for sym, d in raw.items():
        dates = d["dates"]
        cache[sym] = (
            dates,
            np.array(d["close"], dtype=np.float64),
            np.array(d["high"],  dtype=np.float64),
            np.array(d["low"],   dtype=np.float64),
            np.array(d["open"],  dtype=np.float64),
            {dt: i for i, dt in enumerate(dates)},
        )
    return cache

# ── Step 3: Load ALL historical BUY signal dates (same as api2._bulk_load) ───
def load_all_signals(cur, symbols):
    """Returns {(symbol, indicator): [date, ...]} — full history, all indicators"""
    if not symbols:
        return {}
    placeholders = ",".join(["%s"] * len(symbols))
    all_signals = defaultdict(list)

    tables = [
        ("smatbl",   "indicator",   [i for i in ALL_INDICATORS if i.startswith("SMA")]),
        ("rsitbl",   "indicator",   [i for i in ALL_INDICATORS if i.startswith("RSI")]),
        ("bbtbl",    "indicator",   [i for i in ALL_INDICATORS if i.startswith("BB")]),
        ("stochtbl", "indicator",   [i for i in ALL_INDICATORS if i.startswith("STOCH")]),
        ("macdtbl",  "indicator_set", ["Short", "Long", "Standard"]),
    ]
    for table, ind_col, _ in tables:
        cur.execute(f"""
            SELECT symbol, {ind_col}, trade_date
            FROM {table}
            WHERE symbol IN ({placeholders}) AND signal='BUY'
            ORDER BY symbol, {ind_col}, trade_date
        """, symbols)
        for sym, ind, td in cur.fetchall():
            all_signals[(sym, ind)].append(td)

    return all_signals

# ── Step 4: Vectorised backtest — exact copy of api2._compute_stats_vectorized
def compute_stats(all_signals, price_cache, target, days):
    """
    Returns {(symbol, indicator): (completed, successes, total_signals)}
    Execution-aware: next-day low <= entry price check (same as api2.py)
    """
    target_mult = 1.0 + target / 100.0
    stats = {}

    for (sym, ind), sig_dates in all_signals.items():
        if not sig_dates:
            continue
        pc = price_cache.get(sym)
        if not pc:
            continue
        dates, price_arr, high_arr, low_arr, open_arr, date_index = pc

        buy_dates = sorted(set(d for d in sig_dates if d in date_index))
        if not buy_dates:
            continue

        buy_idxs      = np.array([date_index[d] for d in buy_dates])
        entry_prices  = price_arr[buy_idxs]
        target_prices = entry_prices * target_mult
        n             = len(buy_idxs)

        # Execution check: next-day low <= entry price
        exec_idxs  = buy_idxs + 1
        valid_exec = exec_idxs < len(low_arr)
        executed   = np.zeros(n, dtype=bool)
        executed[valid_exec] = low_arr[exec_idxs[valid_exec]] <= entry_prices[valid_exec]

        if not np.any(executed):
            continue

        ex_idxs   = buy_idxs[executed]
        ex_entry  = entry_prices[executed]
        ex_target = target_prices[executed]

        # Holding window: day+2 … day+days+1
        offsets      = np.arange(2, days + 2)
        idx_mat      = ex_idxs[:, None] + offsets
        valid_win    = idx_mat < len(high_arr)
        safe_idx_mat = np.where(valid_win, idx_mat, len(high_arr) - 1)
        h_mat        = high_arr[safe_idx_mat]
        h_mat[~valid_win] = -1e9

        hit_ever       = np.any(h_mat >= ex_target[:, None], axis=1)
        full_window    = (ex_idxs + days + 2) <= len(price_arr)
        completed_mask = hit_ever | full_window

        completed = int(np.sum(completed_mask))
        successes = int(np.sum(hit_ever & completed_mask))

        if completed > 0:
            stats[(sym, ind)] = (completed, successes, n)

    return stats

# ── Step 5: Get today's signals per symbol (which indicators fired today) ─────
def get_todays_signals(cur, latest_date, symbols):
    """Returns {symbol: [indicator, ...]} for signals on latest_date"""
    placeholders = ",".join(["%s"] * len(symbols))
    today_map = defaultdict(list)

    tables = [
        ("smatbl",   "indicator"),
        ("rsitbl",   "indicator"),
        ("bbtbl",    "indicator"),
        ("stochtbl", "indicator"),
        ("macdtbl",  "indicator_set"),
    ]
    for table, ind_col in tables:
        cur.execute(f"""
            SELECT symbol, {ind_col}
            FROM {table}
            WHERE symbol IN ({placeholders}) AND signal='BUY' AND trade_date=%s
        """, symbols + [latest_date])
        for sym, ind in cur.fetchall():
            if ind not in today_map[sym]:
                today_map[sym].append(ind)

    return today_map

# ── Step 6: Build best-picks results (mirrors api2.best_picks exactly) ────────
def build_best_picks(stats, today_map, price_cache, symbols_today, news_map=None):
    """
    For each symbol: find best indicator among ONLY those that fired TODAY
    (highest success rate, tie-break by completed count).
    This matches api2.py exactly — best_per_symbol is only built from
    indicators present in today's signals, not all historical indicators.
    """
    best_per_symbol = {}
    for (sym, ind), (completed, successes, n_total) in stats.items():
        if completed == 0:
            continue
        # ── KEY FIX: only consider indicators that fired today ──
        today_inds = today_map.get(sym, [])
        if ind not in today_inds:
            continue
        rate = successes / completed * 100
        prev = best_per_symbol.get(sym)
        if prev is None or rate > prev[1] or (rate == prev[1] and completed > prev[2]):
            best_per_symbol[sym] = (ind, rate, completed, successes, n_total)

    results = []
    sym_set = set(symbols_today)
    for sym in symbols_today:
        if sym not in best_per_symbol:
            continue
        ind, rate, completed, successes, n_total = best_per_symbol[sym]

        # Latest price
        pc = price_cache.get(sym)
        price = float(pc[1][-1]) if pc and len(pc[1]) > 0 else None

        # All indicators that fired today for this symbol
        today_inds = today_map.get(sym, [])

        # All indicator stats for this symbol (for breakdown)
        all_ind_stats = {}
        for (s, i), (comp, succ, ntot) in stats.items():
            if s == sym and comp >= MIN_SIGNALS:
                r = succ / comp * 100
                all_ind_stats[i] = {"rate": round(r, 2), "completed": comp,
                                    "successes": succ, "total": ntot}

        # News (if available)
        sym_clean = clean(sym)
        news = news_map.get(sym_clean, []) if news_map else []

        results.append({
            "symbol":       sym,
            "clean_symbol": sym_clean,
            "indicator":    ind,
            "ind_display":  disp(ind),
            "success_rate": round(rate, 2),
            "completed":    completed,
            "successes":    successes,
            "total_signals": n_total,
            "price":        price,
            "today_inds":   today_inds,
            "n_today":      len(today_inds),
            "all_ind_stats": all_ind_stats,
            "news":         news,
        })

    results.sort(key=lambda x: (-x["success_rate"], -x["successes"]))
    return results

# ── Step 7: Build indicator-level summary (mirrors /api/indicator-analytics) ──
def build_indicator_summary(stats, today_map, symbols_today):
    """
    Aggregate stats per indicator across all symbols.
    """
    ind_agg = defaultdict(lambda: {
        "total": 0, "success": 0, "completed": 0, "companies": []
    })

    sym_set = set(symbols_today)
    for (sym, ind), (completed, successes, n_total) in stats.items():
        if sym not in sym_set:
            continue
        e = ind_agg[ind]
        e["total"]     += n_total
        e["success"]   += successes
        e["completed"] += completed
        rate = round(successes / completed * 100, 2) if completed > 0 else 0.0
        if completed >= MIN_SIGNALS and rate >= MIN_RATE:
            e["companies"].append({
                "symbol":   clean(sym),
                "rate":     rate,
                "success":  successes,
                "completed": completed,
            })

    result = []
    for ind, d in ind_agg.items():
        rate = round(d["success"] / d["completed"] * 100, 2) if d["completed"] > 0 else 0.0
        top_cos = sorted(d["companies"], key=lambda x: (-x["rate"], -x["completed"]))[:10]
        result.append({
            "indicator":   ind,
            "display":     disp(ind),
            "total":       d["total"],
            "success":     d["success"],
            "completed":   d["completed"],
            "rate":        rate,
            "n_companies": len(d["companies"]),
            "top_cos":     top_cos,
        })

    result.sort(key=lambda x: (-x["rate"], x["display"]))
    return result

# ── Report writer ─────────────────────────────────────────────────────────────
SEP  = "=" * 76
SEP2 = "-" * 76
BOLD = "━" * 76

def write_report(picks, indicators, latest_date, out_path):
    now      = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    date_str = latest_date.strftime("%d %B %Y (%A)") if latest_date else "N/A"
    qual     = [p for p in picks if p["success_rate"] >= MIN_RATE and p["completed"] >= MIN_SIGNALS]

    with open(out_path, "w", encoding="utf-8") as f:

        # ── Header ────────────────────────────────────────────────────────────
        f.write(f"{SEP}\n")
        f.write(f"  NSE STOCK ANALYSIS — DAILY PICKS & STRATEGY REPORT\n")
        f.write(f"  Signal Date  : {date_str}\n")
        f.write(f"  Criteria     : {TARGET}% target within {DAYS} trading days\n")
        f.write(f"  Generated    : {now}\n")
        f.write(f"  Min Success  : {MIN_RATE}%  |  Min Completed Signals : {MIN_SIGNALS}\n")
        f.write(f"  Logic        : Execution-aware vectorised backtest (same as /api/best-picks)\n")
        f.write(f"{SEP}\n\n")

        # ══════════════════════════════════════════════════════════════════════
        # SECTION 1 — TOP PICKS  (mirrors /api/best-picks)
        # ══════════════════════════════════════════════════════════════════════
        f.write(f"{BOLD}\n")
        f.write(f"  SECTION 1 — TOP {TOP_N} PICKS\n")
        f.write(f"  Source: /api/best-picks logic (api2.py) — best indicator per company\n")
        f.write(f"{BOLD}\n\n")

        top = qual[:TOP_N]
        if not top:
            f.write("  No qualifying picks today.\n\n")
        else:
            # Summary table
            f.write(f"  {'#':<4} {'COMPANY':<16} {'BEST INDICATOR':<20} "
                    f"{'RATE':>6}  {'COMP':>5}  {'SUCC':>5}  "
                    f"{'TODAY':>5}  {'PRICE':>10}  VERDICT\n")
            f.write(f"  {SEP2}\n")
            for i, p in enumerate(top, 1):
                price_s = f"₹{p['price']:,.2f}" if p["price"] else "N/A"
                vd = verdict(p["success_rate"], p["n_today"])
                f.write(f"  {i:<4} {p['clean_symbol']:<16} {p['ind_display']:<20} "
                        f"{p['success_rate']:>5.1f}%  {p['completed']:>5}  "
                        f"{p['successes']:>5}  {p['n_today']:>5}  "
                        f"{price_s:>10}  {vd}\n")
            f.write(f"\n")

            # Detailed breakdown
            f.write(f"\n  {'─'*72}\n")
            f.write(f"  DETAILED BREAKDOWN\n")
            f.write(f"  {'─'*72}\n\n")

            for i, p in enumerate(top, 1):
                price_s = f"₹{p['price']:,.2f}" if p["price"] else "N/A"
                vd = verdict(p["success_rate"], p["n_today"])
                
                f.write(f"  #{i}  {p['clean_symbol']}  {stars(p['completed'])}  "
                        f"[{vd}]  Price: {price_s}\n")
                f.write(f"      Best Indicator : {p['ind_display']}  →  "
                        f"{p['success_rate']:.1f}% success  "
                        f"({p['successes']}/{p['completed']} completed signals)\n")
                f.write(f"      Today's Signals: {p['n_today']} — "
                        f"{', '.join(disp(x) for x in p['today_inds'])}\n")

                # ── Live News (if fetched) ────────────────────────────────────
                news = p.get("news", [])
                if news:
                    f.write(f"\n      Latest News ({len(news)} articles):\n")
                    for j, article in enumerate(news, 1):
                        title = article.get("title", "N/A")
                        source = article.get("source", "N/A")
                        pub = article.get("published", "N/A")
                        link = article.get("link", "")
                        # Truncate title if too long
                        if len(title) > 80:
                            title = title[:77] + "..."
                        f.write(f"        {j}. {title}\n")
                        f.write(f"           Source: {source}  |  {pub}\n")
                        if link:
                            f.write(f"           {link}\n")

                # All indicator breakdown for this company
                if p["all_ind_stats"]:
                    f.write(f"\n      All Indicators (historical performance):\n")
                    f.write(f"      {'INDICATOR':<22} {'RATE':>6}  "
                            f"{'SUCC':>5}  {'COMP':>5}  {'TOTAL':>6}  CONF  TODAY?\n")
                    f.write(f"      {'─'*60}\n")
                    sorted_inds = sorted(p["all_ind_stats"].items(),
                                         key=lambda x: -x[1]["rate"])
                    for ind, s in sorted_inds:
                        today_mark = "  ✓" if ind in p["today_inds"] else ""
                        f.write(f"      {disp(ind):<22} {s['rate']:>5.1f}%  "
                                f"{s['successes']:>5}  {s['completed']:>5}  "
                                f"{s['total']:>6}  {stars(s['completed'])}{today_mark}\n")
                f.write(f"\n")

        # ══════════════════════════════════════════════════════════════════════
        # SECTION 2 — BEST INDICATORS  (mirrors /api/indicator-analytics)
        # ══════════════════════════════════════════════════════════════════════
        f.write(f"\n{BOLD}\n")
        f.write(f"  SECTION 2 — BEST INDICATORS\n")
        f.write(f"  Source: Historical aggregate analysis logic per indicator\n")
        f.write(f"{BOLD}\n\n")

        if not indicators:
            f.write("  No indicator data.\n\n")
        else:
            f.write(f"  {'INDICATOR':<22} {'RATE':>6}  {'SUCC':>6}  "
                    f"{'COMP':>6}  {'TOTAL':>6}  {'COS':>4}\n")
            f.write(f"  {SEP2}\n")
            for ind in indicators:
                f.write(f"  {ind['display']:<22} {ind['rate']:>5.1f}%  "
                        f"{ind['success']:>6}  {ind['completed']:>6}  "
                        f"{ind['total']:>6}  {ind['n_companies']:>4}\n")

            f.write(f"\n  RATE = success / completed  |  "
                    f"COS = companies with >={MIN_RATE}% rate & >={MIN_SIGNALS} signals\n\n")

            # Top companies per indicator
            f.write(f"\n  TOP COMPANIES PER INDICATOR:\n\n")
            for ind in indicators:
                if not ind["top_cos"]:
                    continue
                f.write(f"  ▶  {ind['display']:<22}  overall {ind['rate']:.1f}%\n")
                for j, co in enumerate(ind["top_cos"], 1):
                    f.write(f"       {j:>2}. {co['symbol']:<16} "
                            f"{co['rate']:>5.1f}%  "
                            f"({co['success']}/{co['completed']} signals)\n")
                f.write(f"\n")

        # ══════════════════════════════════════════════════════════════════════
        # SECTION 3 — FULL COMPANY STRATEGY GUIDE
        # ══════════════════════════════════════════════════════════════════════
        f.write(f"\n{BOLD}\n")
        f.write(f"  SECTION 3 — COMPANY STRATEGY GUIDE  "
                f"({len(qual)} qualifying companies)\n")
        f.write(f"{BOLD}\n\n")

        if not qual:
            f.write("  No qualifying companies.\n\n")
        else:
            for p in qual:
                price_s = f"₹{p['price']:,.2f}" if p["price"] else "N/A"
                vd = verdict(p["success_rate"], p["n_today"])
                
                f.write(f"  {p['clean_symbol']:<16}  {vd:<16}  "
                        f"Price: {price_s:<12}  "
                        f"Best: {p['ind_display']} @ {p['success_rate']:.1f}%  "
                        f"{stars(p['completed'])}\n")
                f.write(f"    Today ({p['n_today']}): "
                        f"{', '.join(disp(x) for x in p['today_inds'])}\n\n")

        # ── Footer ────────────────────────────────────────────────────────────
        f.write(f"{SEP}\n")
        f.write(f"  HOW TO READ THIS REPORT\n")
        f.write(f"  {SEP2}\n")
        f.write(f"  RATE    = successes / completed trades (execution-aware)\n")
        f.write(f"  COMP    = completed trades (target hit OR full window expired)\n")
        f.write(f"  SUCC    = trades where target was hit within {DAYS} days\n")
        f.write(f"  TODAY   = number of indicators firing today for this company\n")
        f.write(f"  CONF    = confidence stars based on completed signal count\n")
        f.write(f"            ★=<10  ★★=10+  ★★★=20+  ★★★★=50+  ★★★★★=100+\n\n")
        f.write(f"  VERDICT GUIDE\n")
        f.write(f"  {SEP2}\n")
        f.write(f"  🟢 STRONG BUY  Rate>=80% + 3+ indicators today\n")
        f.write(f"  🟢 BUY         Rate>=70% + 2+ indicators today\n")
        f.write(f"  🟡 WATCH       Rate>=60%\n")
        f.write(f"  🟡 CAUTIOUS    Rate>=50%\n")
        f.write(f"  🔴 SKIP        Rate<50%\n\n")
        f.write(f"  STRATEGY TIPS\n")
        f.write(f"  {SEP2}\n")
        f.write(f"  • STRONG BUY with multiple indicators = highest confidence\n")
        f.write(f"  • Higher completed signal count (more stars) = more reliable stats\n")
        f.write(f"  • Check news for recent developments before entering\n")
        f.write(f"  • Always use proper risk management and position sizing\n\n")
        f.write(f"  DISCLAIMER\n")
        f.write(f"  {SEP2}\n")
        f.write(f"  Past performance does not guarantee future results.\n")
        f.write(f"  This is a data-driven shortlist, not financial advice.\n")
        f.write(f"  Always do your own research and risk management.\n")
        f.write(f"{SEP}\n")


# ── Main ──────────────────────────────────────────────────────────────────────
def main():
    print("=" * 60)
    print("  NSE Picks & Strategy Report Generator")
    print("=" * 60)
    print(f"  Target   : {TARGET}%  |  Days    : {DAYS}")
    print(f"  Min Rate : {MIN_RATE}%  |  Min Sigs: {MIN_SIGNALS}")
    print(f"  Top N    : {TOP_N}  |  News    : Enabled")
    print("-" * 60)

    print("🔌 Connecting to database...")
    try:
        conn = get_conn()
        cur  = conn.cursor()
    except Exception as e:
        print(f"❌ DB connection failed: {e}")
        sys.exit(1)

    print("📅 Resolving signal date & loading today's symbols...")
    latest_date, symbols_today = get_signal_date_and_symbols(cur)
    if not symbols_today:
        print("❌ No BUY signals found.")
        sys.exit(0)
    print(f"   → {len(symbols_today)} companies with BUY signals on {latest_date}")

    print("📈 Loading price history...")
    price_cache = load_prices(cur, symbols_today)
    print(f"   → Prices loaded for {len(price_cache)} symbols")

    print("📊 Loading all historical BUY signal dates...")
    all_signals = load_all_signals(cur, symbols_today)
    print(f"   → {len(all_signals)} symbol×indicator pairs loaded")

    print("📌 Loading today's indicator signals per company...")
    today_map = get_todays_signals(cur, latest_date, symbols_today)

    cur.close()
    conn.close()

    print(f"⚙️  Running vectorised backtest (target={TARGET}%, days={DAYS})...")
    stats = compute_stats(all_signals, price_cache, TARGET, DAYS)
    print(f"   → {len(stats)} symbol×indicator pairs with completed trades")

    print("🏆 Building best-picks rankings (api2.py logic)...")
    
    # Fetch news if requested (only for top candidates to save time)
    news_map = None
    if FETCH_NEWS:
        print("📰 Fetching live news for top companies...")
        # Pre-filter to get top candidates
        temp_picks = build_best_picks(stats, today_map, price_cache, symbols_today, news_map=None)
        top_symbols = [p["clean_symbol"] for p in temp_picks[:TOP_N * 2]]  # Fetch for 2x top picks
        news_map = fetch_news_batch(top_symbols, max_per_symbol=3, delay=0.5)
        print(f"   → Fetched news for {len([s for s in news_map.values() if s])} companies")
    
    picks = build_best_picks(stats, today_map, price_cache, symbols_today, news_map=news_map)
    qual  = [p for p in picks if p["success_rate"] >= MIN_RATE
             and p["completed"] >= MIN_SIGNALS]
    print(f"   → {len(qual)} qualifying companies (rate>={MIN_RATE}%, sigs>={MIN_SIGNALS})")

    print("📐 Building indicator summary (best-indicator page logic)...")
    indicators = build_indicator_summary(stats, today_map, symbols_today)
    print(f"   → {len(indicators)} indicators analyzed")

    # Output file
    date_tag = latest_date.strftime("%Y-%m-%d") if latest_date else \
               datetime.now().strftime("%Y-%m-%d")
    out_path = f"picks_{date_tag}.txt"

    print(f"💾 Writing report → {out_path} ...")
    write_report(picks, indicators, latest_date, out_path)

    print()
    print("=" * 60)
    print(f"  ✅ Report saved: {out_path}")
    print()
    print(f"  TOP 10 PICKS TODAY:")
    print(f"  {'#':<4} {'COMPANY':<16} {'INDICATOR':<20} {'RATE':>6}  VERDICT")
    print(f"  {'-'*60}")
    for i, p in enumerate(qual[:10], 1):
        print(f"  {i:<4} {p['clean_symbol']:<16} {p['ind_display']:<20} "
              f"{p['success_rate']:>5.1f}%  {verdict(p['success_rate'], p['n_today'])}")
    print("=" * 60)


if __name__ == "__main__":
    main()
