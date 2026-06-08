"""
api2.py — Best Picks & Top Picks endpoints
Fast path: bulk-loads signals into global cache in one query per table,
then uses vectorised numpy for analysis — no per-symbol DB calls.
"""
import numpy as np
from fastapi import APIRouter, Query, Body, HTTPException, Depends
from app.database import get_db, return_db
import psycopg2.extras
from app.auth import get_current_user
from app.status import TradeStatus
from collections import defaultdict
import threading
import time
import os
import random
import smtplib
import ssl
from typing import Optional, Dict, Any, List, Tuple
from datetime import datetime, timedelta
from pydantic import BaseModel
from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart

router = APIRouter()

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

def _ind_display(indicator: str) -> str:
    return f"{indicator}" if indicator in ("Short", "Long", "Standard") else indicator


def _normalize_symbol_for_db(symbol: str) -> str:
    if not symbol:
        return ''
    return symbol.strip().upper()


def _expand_db_symbols(symbols: list) -> list:
    db_symbols = []
    seen = set()
    for symbol in symbols or []:
        sym = _normalize_symbol_for_db(symbol)
        if not sym or sym in seen:
            continue
        seen.add(sym)
        db_symbols.append(sym)
        if not sym.startswith('NSE:') and not sym.startswith('NSE:'):
            prefixed = f'NSE:{sym}'
            if prefixed not in seen:
                seen.add(prefixed)
                db_symbols.append(prefixed)
    return db_symbols


def _bulk_load_signals_into_cache(cur, symbols: list, **kwargs):
    """
    Load ALL BUY signals for given symbols in ONE query per table.
    Stores results directly into the global signal cache so subsequent
    calls (and other pages) benefit too.
    """
    from app.api import _global_signal_cache, _global_signal_cache_lock
    signal_type = kwargs.get('signal_type', 'BUY')
    cache_prefix = f"{signal_type}_"

    if not symbols:
        return {}

    sym_list = list(symbols)
    placeholders = ','.join(['%s'] * len(sym_list))

    # Check which (symbol, indicator) pairs are already cached
    with _global_signal_cache_lock:
        cached_keys = set(_global_signal_cache.keys())

    # Collect all signals: {(symbol, indicator): [dates]}
    all_signals = defaultdict(list)
    indicator = kwargs.get('indicator', 'ALL')
    req_inds = None if indicator == 'ALL' else set(i.strip() for i in indicator.split(','))

    tables = [
        ('smatbl',   'indicator',   [i for i in ALL_INDICATORS if i.startswith('SMA')]),
        ('rsitbl',   'indicator',   [i for i in ALL_INDICATORS if i.startswith('RSI')]),
        ('bbtbl',    'indicator',   [i for i in ALL_INDICATORS if i.startswith('BB')]),
        ('macdtbl',  'indicator_set', ['Short','Long','Standard']),
        ('stochtbl', 'indicator',   [i for i in ALL_INDICATORS if i.startswith('STOCH')]),
    ]

    for table, ind_col, indicators in tables:
        if req_inds is not None:
            # Only process indicators that were requested
            indicators = [i for i in indicators if i in req_inds]
            if not indicators:
                continue

        # Check if any symbol-indicator pair for this table is missing from cache
        missing = False
        for sym in sym_list:
            for ind in indicators:
                cache_key = (signal_type, sym, ind)
                if cache_key not in cached_keys:
                    missing = True
                    break
            if missing:
                break

        if not missing:
            # All pairs for this table already cached — read from cache
            with _global_signal_cache_lock:
                for sym in sym_list:
                    for ind in indicators:
                        cache_key = (signal_type, sym, ind)
                        for d in _global_signal_cache.get(cache_key, []):
                            all_signals[(sym, ind)].append(d)
            continue

        # Bulk fetch only requested indicators if specified
        ind_filter = ""
        q_params = sym_list + [signal_type]
        if req_inds is not None:
            ind_placeholders = ','.join(['%s'] * len(indicators))
            ind_filter = f" AND {ind_col} IN ({ind_placeholders})"
            q_params += indicators

        cur.execute(f"""
            SELECT symbol, {ind_col}, trade_date
            FROM {table}
            WHERE symbol IN ({placeholders}) AND signal = %s {ind_filter}
            ORDER BY symbol, {ind_col}, trade_date
        """, q_params)

        rows = cur.fetchall()

        # Group by (symbol, indicator)
        fetched = defaultdict(list)
        for sym, ind, td in rows:
            fetched[(sym, ind)].append(td)

        # Store into global cache and collect results
        with _global_signal_cache_lock:
            for sym in sym_list:
                for ind in indicators:
                    pair = (sym, ind)
                    cache_key = (signal_type, sym, ind)
                    if cache_key not in _global_signal_cache:
                        _global_signal_cache[cache_key] = fetched.get(pair, [])
                    for d in _global_signal_cache.get(cache_key, []):
                        all_signals[pair].append(d)

    return all_signals  # {(symbol, indicator): [dates]}


def _compute_stats_vectorized(all_signals: dict, target: float, days: int,
                               price_cache: dict = None, price_lock: threading.Lock = None, 
                               cache_snapshot: dict = None, **kwargs) -> dict:
    """
    Vectorised execution-aware stats using pre-built numpy arrays from global price cache.
    Returns: {(symbol, indicator): [completed, successes, n, failed, sold_out, open_trades, not_traded, total_pl]}
    """
    is_sell = (kwargs.get('signal_type', 'BUY') == 'SELL')
    if is_sell:
        target_mult = 1.0 - target / 100.0
    else:
        target_mult = 1.0 + target / 100.0
    stats = {}

    if cache_snapshot is None:
        if price_lock is None or price_cache is None:
            return {}
        with price_lock:
            cache_snapshot = dict(price_cache)

    for (sym, indicator), sig_dates in all_signals.items():
        if not sig_dates:
            continue

        cache_data = cache_snapshot.get(sym)
        if not cache_data or cache_data[5] is None:
            continue

        # Unpack pre-built numpy arrays (same layout as api.py _batch_load_prices)
        price_dates, _, _, _, _, price_arr, high_arr, low_arr, open_arr, date_index = cache_data

        buy_dates = sorted(set(d for d in sig_dates if d in date_index))
        if not buy_dates:
            continue

        buy_idxs     = np.array([date_index[d] for d in buy_dates])
        entry_prices = price_arr[buy_idxs]
        target_prices = entry_prices * target_mult
        n_total = len(buy_idxs)

        exec_idxs  = buy_idxs + 1
        valid_exec = exec_idxs < len(low_arr)
        executed_mask = np.zeros(n_total, dtype=bool)
        if is_sell:
            # Short execution: High >= entry (can we sell?)
            executed_mask[valid_exec] = high_arr[exec_idxs[valid_exec]] >= entry_prices[valid_exec]
        else:
            # Long execution: Low <= entry <= High (entry price must be within day's range)
            executed_mask[valid_exec] = (
                (low_arr[exec_idxs[valid_exec]] <= entry_prices[valid_exec]) &
                (high_arr[exec_idxs[valid_exec]] >= entry_prices[valid_exec])
            )

        not_traded_mask = valid_exec & ~executed_mask
        not_traded = int(np.sum(not_traded_mask))
        
        not_reached_next_day_mask = ~valid_exec
        not_reached_next_day = int(np.sum(not_reached_next_day_mask))

        if not np.any(executed_mask):
            stats[(sym, indicator)] = [0, 0, n_total, 0, 0, not_reached_next_day, not_traded, 0.0]
            continue

        ex_idxs   = buy_idxs[executed_mask]
        ex_entry  = entry_prices[executed_mask]
        ex_target = target_prices[executed_mask]

        # Holding window: day+2 … day+days+1
        offsets      = np.arange(2, days + 2)
        idx_mat      = ex_idxs[:, None] + offsets
        valid_win    = idx_mat < len(high_arr)
        safe_idx_mat = np.where(valid_win, idx_mat, len(high_arr) - 1)
        
        h_mat = high_arr[safe_idx_mat]
        h_mat[~valid_win] = -1e9
        l_mat = low_arr[safe_idx_mat]
        l_mat[~valid_win] = 1e9

        if is_sell:
            # Success if Low drops to target
            hit_ever = np.any(l_mat <= ex_target[:, None], axis=1)
        else:
            # Success if High rises to target
            hit_ever = np.any(h_mat >= ex_target[:, None], axis=1)
            
        full_window  = (ex_idxs + days + 2) <= len(price_arr)
        
        is_succ = hit_ever
        is_so   = full_window & ~is_succ
        is_op   = ~full_window & ~is_succ

        completed_count = int(np.sum(is_succ | is_so))
        successes = int(np.sum(is_succ))
        sold_out = int(np.sum(is_so))
        # open_trades = trades that executed but window isn't complete yet + signals that had no next-day data at all
        open_trades = int(np.sum(is_op)) + not_reached_next_day
        failed = 0  # In this simplified model, we don't have a specific "FAIL" other than sold_out

        # Total P/L calculation
        total_pl = successes * target
        if np.any(is_so):
            so_idxs = ex_idxs[is_so]
            so_entry = ex_entry[is_so]
            exit_idxs = np.minimum(so_idxs + days + 2, len(price_arr) - 1)
            so_exit_price = open_arr[exit_idxs]
            if is_sell:
                so_pl = ((so_entry - so_exit_price) / so_entry) * 100
            else:
                so_pl = ((so_exit_price - so_entry) / so_entry) * 100
            total_pl += np.sum(so_pl)

        stats[(sym, indicator)] = [
            completed_count, successes, n_total, failed, sold_out, open_trades, not_traded, round(float(total_pl), 2)
        ]

    return stats


# ── /api/best-picks ───────────────────────────────────────────────────────────
@router.get("/api/best-picks")
@router.post("/api/best-picks")
def best_picks(
    target: float = Query(5.0),
    days:   int   = Query(30),
    date:   str   = Query(None),
    symbols: str   = Query(None, description="Optional comma-separated symbols list"),
    body: Optional[Dict[str, Any]] = Body(None, description="Optional POST body with symbols or symbols_list"),
):
    from app.api import (
        _global_price_cache, _global_price_cache_lock,
        _global_signal_cache, _global_signal_cache_lock,
        _batch_load_prices,
    )

    conn = get_db()
    try:
        cur = conn.cursor()

        # 1. Resolve the target date
        if date:
            from datetime import datetime as _dt
            try:
                latest_date = _dt.strptime(date, '%Y-%m-%d').date()
            except ValueError:
                return {"error": "Invalid date format. Use YYYY-MM-DD", "results": []}
        else:
            cur.execute("SELECT MAX(trade_date) FROM daily_prices")
            row = cur.fetchone()
            if not row or not row[0]:
                return {"results": [], "latest_date": None, "total": 0}
            latest_date = row[0]

        symbols_list = None
        if body:
            body_symbols = body.get('symbols') if isinstance(body, dict) else None
            if body_symbols is None and isinstance(body, dict):
                body_symbols = body.get('symbols_list')
            if isinstance(body_symbols, list):
                symbols_list = [s.strip().upper() for s in body_symbols if s and str(s).strip()]
            elif isinstance(body_symbols, str):
                symbols_list = [s.strip().upper() for s in body_symbols.split(',') if s.strip()]
            if not symbols_list:
                symbols_list = None
        if symbols_list is None and symbols:
            symbols_list = [s.strip().upper() for s in symbols.split(',') if s.strip()]
            if not symbols_list:
                symbols_list = None

        symbols_list_db = _expand_db_symbols(symbols_list) if symbols_list is not None else None

        # 2. Resolve symbol universe
        #    - Default: every symbol in daily_prices (full-history best indicator)
        #    - date= filter: only symbols with BUY on that date (legacy behaviour)
        #    - symbols= subset: only compute for provided symbols
        with _global_signal_cache_lock:
            cache_snapshot = dict(_global_signal_cache)

        if date:
            symbols_from_cache = set()
            if cache_snapshot:
                for key, dates in cache_snapshot.items():
                    if isinstance(key, tuple) and len(key) == 3:
                        stype, sym, ind = key
                        if stype == 'BUY' and latest_date in dates:
                            symbols_from_cache.add(sym)

            if symbols_list is not None:
                symbols_list_set = set(symbols_list)
                symbols_from_cache = symbols_from_cache & symbols_list_set if symbols_from_cache else set()

            if symbols_from_cache:
                symbols_today = sorted(symbols_from_cache)
            else:
                if symbols_list_db is not None:
                    placeholders = ','.join(['%s'] * len(symbols_list_db))
                    q_params = symbols_list_db * 5 + [latest_date] * 5
                    cur.execute(f"""
                        SELECT DISTINCT symbol FROM (
                            SELECT symbol FROM smatbl  WHERE symbol IN ({placeholders}) AND signal='BUY' AND trade_date=%s
                            UNION
                            SELECT symbol FROM rsitbl  WHERE symbol IN ({placeholders}) AND signal='BUY' AND trade_date=%s
                            UNION
                            SELECT symbol FROM bbtbl   WHERE symbol IN ({placeholders}) AND signal='BUY' AND trade_date=%s
                            UNION
                            SELECT symbol FROM macdtbl WHERE symbol IN ({placeholders}) AND signal='BUY' AND trade_date=%s
                            UNION
                            SELECT symbol FROM stochtbl WHERE symbol IN ({placeholders}) AND signal='BUY' AND trade_date=%s
                        ) t ORDER BY symbol
                    """, q_params)
                else:
                    cur.execute("""
                        SELECT DISTINCT symbol FROM (
                            SELECT symbol FROM smatbl  WHERE signal='BUY' AND trade_date=%s
                            UNION
                            SELECT symbol FROM rsitbl  WHERE signal='BUY' AND trade_date=%s
                            UNION
                            SELECT symbol FROM bbtbl   WHERE signal='BUY' AND trade_date=%s
                            UNION
                            SELECT symbol FROM macdtbl WHERE signal='BUY' AND trade_date=%s
                            UNION
                            SELECT symbol FROM stochtbl WHERE signal='BUY' AND trade_date=%s
                        ) t ORDER BY symbol
                    """, [latest_date] * 5)
                symbols_today = [r[0] for r in cur.fetchall()]
        else:
            if symbols_list_db is not None:
                symbols_today = symbols_list_db
            else:
                cur.execute("SELECT DISTINCT symbol FROM daily_prices ORDER BY symbol")
                symbols_today = [r[0] for r in cur.fetchall()]

        if not symbols_today:
            return {"results": [], "latest_date": latest_date.isoformat(), "total": 0}

        # 3. Warm price cache (reuses existing entries — fast if already loaded)
        _batch_load_prices(cur, symbols_today)

        # 4. Load signals into global cache (reuses existing — fast on second call)
        all_signals = _bulk_load_signals_into_cache(cur, symbols_today)

        # 5. Latest price per symbol from global cache
        with _global_price_cache_lock:
            latest_prices = {}
            for sym in symbols_today:
                cd = _global_price_cache.get(sym)
                if cd and cd[1]:
                    latest_prices[sym] = float(cd[1][-1])

        # 6. When date filter is active: count BUY signals on that date per (symbol, indicator)
        raw_counts = defaultdict(int)
        if date:
            set_symbols_today = set(symbols_today)
            with _global_signal_cache_lock:
                for key, dates in _global_signal_cache.items():
                    if isinstance(key, tuple) and len(key) == 3:
                        stype, sym, ind = key
                        if stype == 'BUY' and sym in set_symbols_today and latest_date in dates:
                            raw_counts[(sym, ind)] += 1

            if not raw_counts:
                cur.execute("""
                    SELECT symbol, indicator FROM (
                        SELECT symbol, indicator       FROM smatbl  WHERE signal='BUY' AND trade_date=%s
                        UNION ALL
                        SELECT symbol, indicator       FROM rsitbl  WHERE signal='BUY' AND trade_date=%s
                        UNION ALL
                        SELECT symbol, indicator       FROM bbtbl   WHERE signal='BUY' AND trade_date=%s
                        UNION ALL
                        SELECT symbol, indicator_set   FROM macdtbl WHERE signal='BUY' AND trade_date=%s
                        UNION ALL
                        SELECT symbol, indicator       FROM stochtbl WHERE signal='BUY' AND trade_date=%s
                    ) t
                """, [latest_date] * 5)
                for sym, ind in cur.fetchall():
                    raw_counts[(sym, ind)] += 1

        # 7. Vectorised stats using global price cache
        with _global_price_cache_lock:
            price_snapshot = dict(_global_price_cache)

        stats = _compute_stats_vectorized(
            all_signals, target, days, cache_snapshot=price_snapshot
        )

        # 8. Best indicator per symbol (full history by default; date filter limits to that day)
        best_per_symbol = {}
        for (sym, ind), res in stats.items():
            if date and (sym, ind) not in raw_counts:
                continue

            comp, succ, n_total = res[0], res[1], res[2]
            if comp == 0:
                continue
            rate = succ / comp * 100
            prev = best_per_symbol.get(sym)
            if prev is None or rate > prev[1] or (rate == prev[1] and comp > prev[2]):
                best_per_symbol[sym] = (ind, rate, comp, succ, n_total)

        # 9. Build results
        # - Default (no date): all companies with a backtested best indicator
        # - Date filter: companies with BUY that day; best indicator must have fired then
        results = []
        for sym in symbols_today:
            if sym not in best_per_symbol:
                continue
            ind, rate, total, succ, n_total = best_per_symbol[sym]
            # When date filter is active: best indicator must have fired on that date
            if date:
                sig_dates = all_signals.get((sym, ind), [])
                if latest_date not in sig_dates:
                    continue
            results.append({
                "symbol":            sym,
                "indicator":         ind,
                "indicator_display": _ind_display(ind),
                "success_rate":      round(rate, 2),
                "total_signals":     n_total,
                "completed_signals": total,
                "successes":         succ,
                "price":             latest_prices.get(sym),
            })

        results.sort(key=lambda x: (-x['success_rate'], -x['successes']))
        return {
            "results":     results,
            "latest_date": latest_date.isoformat() if hasattr(latest_date, 'isoformat') else str(latest_date),
            "total":       len(results),
            "target":      target,
            "days":        days,
        }

    except Exception as e:
        import traceback; traceback.print_exc()
        return {"error": str(e), "results": []}
    finally:
        try:
            cur.close()
            return_db(conn)
        except:
            pass

# ── Top-level worker for sell-scan parallel execution ─────────────────────────
# Must be top-level (not nested) so it can be pickled by ProcessPoolExecutor.
def _sell_maps_worker(args):
    """
    Vectorized SELL signal date-map computation for one (symbol, indicator) pair.
    args = (sym, ind, sig_dates, price_snapshot, target, days, to_date_bound_str)
    Returns (sym, ind, datePlMap, dateResultMap)
    """
    sym, ind, sig_dates, price_snapshot, target, days, to_date_bound_str = args
    cd = price_snapshot.get(sym)
    if not cd or cd[5] is None:
        return (sym, ind, {}, {})

    _, _, _, _, _, price_arr, high_arr, low_arr, open_arr, date_index = cd
    if price_arr is None or len(price_arr) == 0:
        return (sym, ind, {}, {})

    target_mult = 1.0 - (target / 100.0)

    valid_dates = []
    for d in sorted(set(sig_dates)):
        if d not in date_index:
            continue
        d_str = d.strftime("%Y-%m-%d") if hasattr(d, "strftime") else str(d)
        if to_date_bound_str and d_str > to_date_bound_str:
            continue
        valid_dates.append((d, d_str, date_index[d]))

    if not valid_dates:
        return (sym, ind, {}, {})

    n = len(valid_dates)
    sig_idxs     = np.array([v[2] for v in valid_dates])
    entry_prices = price_arr[sig_idxs]
    target_prices = entry_prices * target_mult

    # Execution: next-day high >= entry (can short at entry price)
    exec_idxs      = sig_idxs + 1
    valid_exec     = exec_idxs < len(high_arr)
    exec_mask      = np.zeros(n, dtype=bool)
    exec_mask[valid_exec] = high_arr[exec_idxs[valid_exec]] >= entry_prices[valid_exec]
    not_traded_mask = valid_exec & ~exec_mask
    pending_mask    = ~valid_exec

    # Holding window: scan lows for drop to target
    offsets  = np.arange(2, days + 2)
    idx_mat  = sig_idxs[:, None] + offsets
    valid_win = idx_mat < len(low_arr)
    safe_idx  = np.where(valid_win, idx_mat, len(low_arr) - 1)
    l_mat     = low_arr[safe_idx]
    l_mat[~valid_win] = 1e9

    hit_ever    = np.any(l_mat <= target_prices[:, None], axis=1)
    full_window = (sig_idxs + days + 2) <= len(price_arr)
    is_succ     = exec_mask & hit_ever
    is_so       = exec_mask & ~hit_ever & full_window

    so_exit_idxs   = np.minimum(sig_idxs + days + 2, len(price_arr) - 1)
    so_exit_prices = open_arr[so_exit_idxs]
    so_pl_arr      = ((entry_prices - so_exit_prices) / entry_prices) * 100.0

    date_pl  = {}
    date_res = {}
    for i, (d, d_str, _) in enumerate(valid_dates):
        if pending_mask[i]:
            date_pl[d_str]  = 0.0;  date_res[d_str] = "OPEN"
        elif not_traded_mask[i]:
            date_pl[d_str]  = 0.0;  date_res[d_str] = "NOT_TRADED"
        elif is_succ[i]:
            date_pl[d_str]  = float(target);  date_res[d_str] = "SUCCESS"
        elif is_so[i]:
            date_pl[d_str]  = round(float(so_pl_arr[i]), 2);  date_res[d_str] = "SOLD_OUT"
        else:
            date_pl[d_str]  = 0.0;  date_res[d_str] = "OPEN"

    return (sym, ind, date_pl, date_res)


# ── /api/sell-scan ───────────────────────────────────────────────────────────
@router.get("/api/sell-scan")
@router.post("/api/sell-scan")
def sell_scan(
    target: float = Query(5.0),
    days:   int   = Query(30),
    indicator: str = Query("ALL"),
    from_date: str = Query(None),
    to_date: str = Query(None),
    symbols: str = Query(None, description="Optional comma-separated symbols list"),
    body: Optional[Dict[str, Any]] = Body(None, description="Optional POST body with symbols or symbols_list"),
    mode: str = Query("event", description="company|event; company dedupes by symbol, event shows symbol+date rows"),
):
    """
    Optimized Sell Scanner: Analyzes latest SELL signals for performance.
    Direction: Shorting (Profit if price drops by target%).
    """
    from app.api import (
        _global_price_cache, _global_price_cache_lock,
        _batch_load_prices,
    )

    conn = get_db()
    try:
        cur = conn.cursor()

        # 0. Cache Check
        import hashlib
        # Get latest date first for cache invalidation
        cur.execute("SELECT MAX(trade_date) FROM daily_prices")
        latest_date_val = cur.fetchone()[0]
        latest_date_str = latest_date_val.isoformat() if latest_date_val else "no_data"
        
        mode_norm = (mode or "company").strip().lower()
        if mode_norm not in ("company", "event"):
            mode_norm = "company"

        symbols_list = None
        if body:
            body_symbols = body.get('symbols') if isinstance(body, dict) else None
            if body_symbols is None and isinstance(body, dict):
                body_symbols = body.get('symbols_list')
            if isinstance(body_symbols, list):
                symbols_list = [s.strip().upper() for s in body_symbols if s and str(s).strip()]
            elif isinstance(body_symbols, str):
                symbols_list = [s.strip().upper() for s in body_symbols.split(',') if s.strip()]
            if not symbols_list:
                symbols_list = None
        if symbols_list is None and symbols:
            symbols_list = [s.strip().upper() for s in symbols.split(',') if s.strip()]
            if not symbols_list:
                symbols_list = None

        symbols_list_db = _expand_db_symbols(symbols_list) if symbols_list is not None else None
        symbols_key = ",".join(sorted(symbols_list)) if symbols_list is not None else ''
        cache_params = f"sell_v6_{mode_norm}_{target}_{days}_{indicator}_{from_date}_{to_date}_{symbols_key}_{latest_date_str}"
        cache_key = hashlib.md5(cache_params.encode()).hexdigest()
        
        cur.execute("""
            CREATE TABLE IF NOT EXISTS sell_scan_cache (
                cache_key TEXT PRIMARY KEY,
                results JSONB,
                total INTEGER,
                cached_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
        cur.execute("SELECT results, total FROM sell_scan_cache WHERE cache_key = %s", (cache_key,))
        cached = cur.fetchone()
        if cached:
            return {"results": cached[0], "total": cached[1], "cached": True, "latest_date": latest_date_str}

        # Determine date range (window)
        date_cond = ""
        is_latest_only = False
        latest_date = latest_date_val

        if from_date and to_date:
            date_cond = "trade_date >= %s AND trade_date <= %s"
            base_params = [from_date, to_date]
        else:
            if not latest_date:
                return {"results": [], "total": 0}
            date_cond = "trade_date = %s"
            base_params = [latest_date]
            is_latest_only = True

        # 2. Get symbols with SELL signal — Intelligent Routing (window symbols)
        tables = [
            ('smatbl',   'indicator',     [i for i in ALL_INDICATORS if i.startswith('SMA')]),
            ('rsitbl',   'indicator',     [i for i in ALL_INDICATORS if i.startswith('RSI')]),
            ('bbtbl',    'indicator',     [i for i in ALL_INDICATORS if i.startswith('BB')]),
            ('macdtbl',  'indicator_set', ['Short','Long','Standard']),
            ('stochtbl', 'indicator',     [i for i in ALL_INDICATORS if i.startswith('STOCH')]),
        ]
        
        active_queries = []
        query_params = []
        
        if indicator == "ALL":
            for table, col, _ in tables:
                q = f"SELECT symbol FROM {table} WHERE signal='SELL' AND {date_cond}"
                if symbols_list_db is not None:
                    placeholders = ','.join(['%s'] * len(symbols_list_db))
                    q += f" AND symbol IN ({placeholders})"
                    active_queries.append(q)
                    query_params.extend(base_params + symbols_list_db)
                else:
                    active_queries.append(q)
                    query_params.extend(base_params)
        else:
            indicator_list = [i.strip() for i in indicator.split(',')]
            placeholders = ','.join(['%s'] * len(indicator_list))
            for table, col, inds in tables:
                if any(i in indicator_list for i in inds):
                    q = f"SELECT symbol FROM {table} WHERE signal='SELL' AND {date_cond} AND {col} IN ({placeholders})"
                    if symbols_list_db is not None:
                        symbol_placeholders = ','.join(['%s'] * len(symbols_list_db))
                        q += f" AND symbol IN ({symbol_placeholders})"
                        active_queries.append(q)
                        query_params.extend(base_params + indicator_list + symbols_list_db)
                    else:
                        active_queries.append(q)
                        query_params.extend(base_params + indicator_list)
        
        if not active_queries:
            return {"results": [], "total": 0}

        cur.execute(f"SELECT DISTINCT symbol FROM ({ ' UNION ALL '.join(active_queries) }) t ORDER BY symbol", query_params)
        
        symbols_today = [r[0] for r in cur.fetchall()]
        if not symbols_today:
            return {"results": [], "latest_date": latest_date.isoformat() if latest_date else None, "total": 0}

        # 3. Batch load prices (full history up to to_date if provided)
        _batch_load_prices(cur, symbols_today, from_date=None, to_date=to_date)

        # 4. Bulk load SELL signals (full history up to to_date is handled by downstream date checks)
        all_signals = _bulk_load_signals_into_cache(cur, symbols_today, signal_type='SELL', indicator=indicator)

        # 5. Latest price
        with _global_price_cache_lock:
            latest_prices = {}
            for sym in symbols_today:
                cd = _global_price_cache.get(sym)
                if cd and cd[1]:
                    latest_prices[sym] = float(cd[1][-1])

        # 6. Compute stats with shorting logic
        # Optimize: Take price cache snapshot ONCE
        with _global_price_cache_lock:
            price_snapshot = dict(_global_price_cache)

        # Free cursor before parallel computation (same as performance-scan)
        cur.close()
        cur = None

        # If user wants event rows (symbol + window_date), we mimic Performance Matrix logic
        # using VECTORIZED numpy operations — same approach as performance-scan.
        if mode_norm == "event":
            from app.api import executor
            import multiprocessing

            COMPLETED = {"SUCCESS", "SOLD_OUT"}

            # Parse window bounds once
            to_date_bound_str   = to_date   if to_date   else None
            from_date_bound_str = from_date if from_date else None
            latest_date_str_val = latest_date.strftime("%Y-%m-%d") if hasattr(latest_date, "strftime") else str(latest_date)

            # ── Parallel computation across all (sym, ind) pairs ─────────────────
            work_items = [
                (sym, ind, sig_dates, price_snapshot, target, days, to_date_bound_str)
                for (sym, ind), sig_dates in all_signals.items()
                if sym in set(symbols_today) and sig_dates
            ]

            chunk_size = max(1, len(work_items) // (multiprocessing.cpu_count() * 2))
            pair_results = list(executor.map(_sell_maps_worker, work_items, chunksize=chunk_size))

            # ── Build window_signals from parallel results ────────────────────────
            window_signals = {}
            for sym, ind, date_pl, date_res in pair_results:
                if not date_pl:
                    continue
                for d_str in date_pl:
                    if is_latest_only:
                        if d_str != latest_date_str_val:
                            continue
                    else:
                        if from_date_bound_str and d_str < from_date_bound_str:
                            continue
                        if to_date_bound_str and d_str > to_date_bound_str:
                            continue
                    key = (sym, d_str)
                    if key not in window_signals:
                        window_signals[key] = {}
                    window_signals[key][ind] = {"datePlMap": date_pl, "dateResultMap": date_res}

            # ── Aggregate per (sym, window_date) ─────────────────────────────────
            results = []
            for (sym, window_date), ind_map in window_signals.items():
                indicators_on_date = sorted(ind_map.keys())
                common_d = None
                for maps in ind_map.values():
                    dates = set(maps["datePlMap"].keys())
                    common_d = dates if common_d is None else (common_d & dates)
                if not common_d:
                    continue

                merged_pl  = {}
                merged_res = {}
                for maps in ind_map.values():
                    p_map = maps["datePlMap"]
                    r_map = maps["dateResultMap"]
                    for d in common_d:
                        if d not in p_map:
                            continue
                        pl = p_map[d]
                        res = r_map.get(d, "OPEN")
                        if d not in merged_pl:
                            merged_pl[d]  = pl
                            merged_res[d] = res
                        else:
                            ex_pl, ex_res = merged_pl[d], merged_res[d]
                            if res in COMPLETED and ex_res not in COMPLETED:
                                merged_pl[d] = pl;  merged_res[d] = res
                            elif res in COMPLETED and ex_res in COMPLETED and pl > ex_pl:
                                merged_pl[d] = pl;  merged_res[d] = res
                            elif res == "OPEN" and ex_res == "NOT_TRADED":
                                merged_pl[d] = pl;  merged_res[d] = res

                succ   = sum(1 for r in merged_res.values() if r == "SUCCESS")
                sold   = sum(1 for r in merged_res.values() if r == "SOLD_OUT")
                open_t = sum(1 for r in merged_res.values() if r == "OPEN")
                nt     = sum(1 for r in merged_res.values() if r == "NOT_TRADED")
                total  = len(merged_res)

                completed_for_rate = succ + sold
                rate   = (succ / completed_for_rate * 100.0) if completed_for_rate > 0 else 0.0
                pl_sum = sum(pl for d, pl in merged_pl.items() if merged_res.get(d) in COMPLETED)

                entry_price = None
                price_info = price_snapshot.get(sym)
                if price_info and price_info[5] is not None:
                    try:
                        signal_date_obj = datetime.strptime(window_date, "%Y-%m-%d").date()
                        date_index = price_info[9]
                        price_arr = price_info[5]
                        if signal_date_obj in date_index:
                            entry_price = round(float(price_arr[date_index[signal_date_obj]]), 2)
                    except Exception:
                        entry_price = None

                results.append({
                    "symbol":            sym,
                    "signal_date":       window_date,
                    "price":             entry_price if entry_price is not None else latest_prices.get(sym),
                    "entry_price":       entry_price,
                    "total_signals":     total,
                    "completed_trades":  total - (open_t + nt),
                    "profit_signals":    succ,
                    "failed_trades":     0,
                    "sold_out_trades":   sold,
                    "open_trades":       open_t,
                    "not_traded_signals": nt,
                    "success_rate":      round(rate, 2),
                    "total_pl":          round(float(pl_sum), 2),
                    "indicators":        [{"indicator": i, "display": _ind_display(i)} for i in indicators_on_date],
                })

            results.sort(key=lambda x: x["success_rate"], reverse=True)
            results.sort(key=lambda x: x["signal_date"], reverse=True)
            results.sort(key=lambda x: x["symbol"])

            # Save to cache and return
            try:
                import json as _json
                cur.execute("""
                    INSERT INTO sell_scan_cache (cache_key, results, total) 
                    VALUES (%s, %s, %s) 
                    ON CONFLICT (cache_key) 
                    DO UPDATE SET results=EXCLUDED.results, total=EXCLUDED.total, cached_at=CURRENT_TIMESTAMP
                """, (cache_key, _json.dumps(results), len(results)))
                conn.commit()
            except Exception:
                pass

            return {
                "results": results,
                "total": len(results),
                "latest_date": latest_date_str,
                "target": target,
                "days": days,
                "criteria": {"target": target, "days": days, "indicator": indicator, "mode": mode_norm}
            }

        # Default: company mode (dedupe by symbol)
        stats = _compute_stats_vectorized(
            all_signals, target, days, cache_snapshot=price_snapshot, signal_type='SELL'
        )

        # 7. Format results
        results = []
        # Group stats by symbol
        sym_to_inds = defaultdict(list)
        for (sym, ind), (comp, succ, n_total, failed, so, op, nt, pl) in stats.items():
            if sym not in set(symbols_today): continue
            
            # If latest only, include only if indicator fired on latest date
            if is_latest_only and latest_date not in all_signals.get((sym, ind), []): continue
            
            # If date range, include only if indicator fired within the range
            if not is_latest_only:
                fired_in_range = False
                for sig_d in all_signals.get((sym, ind), []):
                    sig_d_str = sig_d.strftime('%Y-%m-%d') if hasattr(sig_d, 'strftime') else str(sig_d)
                    if from_date <= sig_d_str <= to_date:
                        fired_in_range = True
                        break
                if not fired_in_range: continue
            
            rate = (succ / comp * 100) if comp > 0 else 0
            sym_to_inds[sym].append({
                "indicator": ind,
                "display": _ind_display(ind),
                "success_rate": round(rate, 2),
                "total": n_total,
                "comp": comp,
                "succ": succ,
                "failed": failed,
                "sold_out": so,
                "open": op,
                "not_traded": nt,
                "total_pl": pl
            })

        # 8. Batch Aggregate Stats for all symbols
        all_aggregate_signals = {}
        for sym in symbols_today:
            inds = sym_to_inds.get(sym, [])
            if not inds: continue
            
            all_sig_dates = set()
            for ind_data in inds:
                ind_dates = all_signals.get((sym, ind_data['indicator']), [])
                for d in ind_dates:
                    all_sig_dates.add(d)
            
            if all_sig_dates:
                all_aggregate_signals[(sym, 'ALL')] = sorted(list(all_sig_dates))

        # Single vectorized call for all aggregate stats
        agg_stats_batch = _compute_stats_vectorized(
            all_aggregate_signals, target, days, cache_snapshot=price_snapshot, signal_type='SELL'
        )

        for sym in symbols_today:
            res = agg_stats_batch.get((sym, 'ALL'))
            if not res: continue
            
            comp, succ, n_total, failed, so, op, nt, pl = res
            agg_rate = (succ / comp * 100) if comp > 0 else 0
            
            results.append({
                "symbol": sym,
                "price": latest_prices.get(sym),
                "indicator": "ALL",
                "indicator_display": "MULTIPLE",
                "success_rate": round(agg_rate, 2),
                "total_signals": n_total,
                "completed_trades": comp,
                "profit_signals": succ,
                "failed_trades": failed,
                "sold_out_trades": so,
                "open_trades": op,
                "not_traded_signals": nt,
                "total_pl": pl,
                "indicators": sym_to_inds.get(sym, [])
            })

        results.sort(key=lambda x: (-x['success_rate'], -x['profit_signals']))

        # 9. Save to Cache
        try:
            import json as _json
            cur.execute("""
                INSERT INTO sell_scan_cache (cache_key, results, total) 
                VALUES (%s, %s, %s) 
                ON CONFLICT (cache_key) 
                DO UPDATE SET results=EXCLUDED.results, total=EXCLUDED.total, cached_at=CURRENT_TIMESTAMP
            """, (cache_key, _json.dumps(results), len(results)))
            conn.commit()
        except:
            pass
        
        return {
            "results": results,
            "total": len(results),
            "latest_date": latest_date_str,
            "target": target,
            "days": days,
            "criteria": {"target": target, "days": days, "indicator": indicator}
        }

    except Exception as e:
        import traceback; traceback.print_exc()
        return {"error": str(e), "results": []}
    finally:
        try:
            if cur is not None:
                cur.close()
            return_db(conn)
        except:
            pass

# ── Sell Signal Detail View ──────────────────────────────────────────────────

def _analyze_sell_indicator_optimized(
    cur, 
    symbol: str, 
    indicator: str, 
    target: float, 
    days: int,
    request_cache: Optional[Dict[str, Any]] = None,
    from_date: Optional[str] = None,
    to_date: Optional[str] = None,
    **kwargs
) -> dict:
    """
    Tailored version of api.py engine for SELL signals (shorting logic).
    """
    from app.api import _batch_load_prices, _batch_load_signals
    
    # 1. Fetch Prices
    if request_cache is not None and symbol in request_cache:
        cache_data = request_cache[symbol]
    else:
        if cur is None: return {"error": f"No price cache for {symbol}"}
        prices_data = _batch_load_prices(cur, [symbol])
        cache_data = prices_data.get(symbol, ([], [], [], [], [], None, None, None, None, {}))

    price_dates, _, _, _, _, price_array, high_array, low_array, open_array, date_index = cache_data
    if price_array is None or len(price_array) == 0:
        return {"error": "No price data"}

    # 2. Fetch Signals
    if request_cache is not None and '__batch_signals__' in request_cache:
        raw_dates = request_cache['__batch_signals__'].get((symbol, indicator), [])
    else:
        if cur is None: return {"error": "No signal cache"}
        signal_data = _batch_load_signals(cur, [(symbol, indicator)], from_date=from_date, to_date=to_date, signal_type='SELL')
        raw_dates = signal_data.get((symbol, indicator), [])
    
    sig_dates = sorted(list(set(raw_dates)))
    if not sig_dates:
        return {"totalSignals": 0, "details": []}

    target_multiplier = 1.0 - (target / 100.0)
    details = []

    for trade_date in sig_dates:
        if trade_date not in date_index: continue
        entry_idx = date_index[trade_date]
        entry_price = price_array[entry_idx]
        target_price = entry_price * target_multiplier
        
        # Execution Check (Sell at entry_price if high >= entry_price next day)
        exec_idx = entry_idx + 1
        if exec_idx >= len(high_array):
            details.append({
                "buyDate": trade_date.isoformat(), "result": "OPEN", "profitLoss": 0.0,
                "buyPrice": round(float(entry_price), 2), "targetPrice": round(float(target_price), 2),
                "maxPriceReached": None, "minPriceReached": None, "daysChecked": 0,
                "firstDayHigh": None, "firstDayLow": None, "exitPrice": None,
                "status": TradeStatus(1)
            })
            continue
        
        if high_array[exec_idx] < entry_price:
            # Could not execute the sell (price never reached entry point)
            details.append({
                "buyDate": trade_date.isoformat(), "result": "NOT_TRADED", "profitLoss": 0.0,
                "buyPrice": round(float(entry_price), 2), "targetPrice": round(float(target_price), 2),
                "maxPriceReached": round(float(high_array[exec_idx]), 2), "minPriceReached": round(float(low_array[exec_idx]), 2), "daysChecked": 1,
                "firstDayHigh": round(float(high_array[exec_idx]), 2), "firstDayLow": round(float(low_array[exec_idx]), 2), "exitPrice": None,
                "status": TradeStatus(6)
            })
            continue

        # Holding Period Analysis
        end_idx = min(entry_idx + days + 2, len(price_array))
        f_highs = high_array[entry_idx + 2 : end_idx]
        f_lows = low_array[entry_idx + 2 : end_idx]
        
        if len(f_highs) == 0:
            details.append({
                "buyDate": trade_date.isoformat(), "result": "OPEN", "profitLoss": 0.0,
                "buyPrice": round(float(entry_price), 2), "targetPrice": round(float(target_price), 2),
                "maxPriceReached": round(float(high_array[exec_idx]), 2), "minPriceReached": round(float(low_array[exec_idx]), 2), "daysChecked": 1,
                "firstDayHigh": round(float(high_array[exec_idx]), 2), "firstDayLow": round(float(low_array[exec_idx]), 2), "exitPrice": None,
                "status": TradeStatus(3)
            })
            continue

        # For Shorting: Success if Low <= Target Price
        hit_idx_target = np.where(f_lows <= target_price)[0]
        first_hit_target = int(hit_idx_target[0]) if len(hit_idx_target) > 0 else 999
        
        max_p = float(np.max(f_highs))
        min_p = float(np.min(f_lows))

        if first_hit_target < 999:
            max_p_hit = float(np.max(f_highs[:first_hit_target + 1]))
            min_p_hit = float(np.min(f_lows[:first_hit_target + 1]))
            details.append({
                "buyDate": trade_date.isoformat(), "result": "SUCCESS", "profitLoss": target,
                "buyPrice": round(float(entry_price), 2), "targetPrice": round(float(target_price), 2),
                "maxPriceReached": round(max_p_hit, 2), "minPriceReached": round(min_p_hit, 2), "daysChecked": first_hit_target + 1,
                "firstDayHigh": round(float(high_array[exec_idx]), 2), "firstDayLow": round(float(low_array[exec_idx]), 2),
                "exitPrice": round(float(target_price), 2),
                "status": TradeStatus(4)
            })
        elif (entry_idx + days + 2) <= len(price_array):
            exit_idx_so = min(entry_idx + days + 2, len(price_array) - 1)
            exit_price_so = round(float(open_array[exit_idx_so]), 2)
            # Short P/L: (Entry - Exit) / Entry
            so_pl = round(((entry_price - open_array[exit_idx_so]) / entry_price) * 100, 2)
            details.append({
                "buyDate": trade_date.isoformat(), "result": "SOLD_OUT", "profitLoss": so_pl,
                "buyPrice": round(float(entry_price), 2), "targetPrice": round(float(target_price), 2),
                "maxPriceReached": round(max_p, 2), "minPriceReached": round(min_p, 2), "daysChecked": days,
                "firstDayHigh": round(float(high_array[exec_idx]), 2), "firstDayLow": round(float(low_array[exec_idx]), 2),
                "exitPrice": exit_price_so,
                "status": TradeStatus(9)
            })
        else:
            details.append({
                "buyDate": trade_date.isoformat(), "result": "OPEN", "profitLoss": 0.0,
                "buyPrice": round(float(entry_price), 2), "targetPrice": round(float(target_price), 2),
                "maxPriceReached": round(max_p, 2), "minPriceReached": round(min_p, 2), "daysChecked": len(f_highs),
                "firstDayHigh": round(float(high_array[exec_idx]), 2), "firstDayLow": round(float(low_array[exec_idx]), 2),
                "exitPrice": None,
                "status": TradeStatus(3)
            })

    return {"details": details, "totalSignals": len(details)}

@router.get("/api/sell-performance/analyze")
def analyze_sell_performance(
    symbol: str = Query(...),
    indicator: str = Query(...),
    target: float = Query(...),
    days: int = Query(...),
    from_date: str = Query(None),
    to_date: str = Query(None),
):
    """
    Detailed performance analysis for SELL signals.
    """
    conn = get_db()
    try:
        cur = conn.cursor()
        
        if indicator.upper() == "ALL":
            cur.execute("""
                SELECT DISTINCT indicator FROM (
                    SELECT indicator FROM smatbl  WHERE symbol=%s
                    UNION SELECT indicator FROM rsitbl  WHERE symbol=%s
                    UNION SELECT indicator FROM bbtbl   WHERE symbol=%s
                    UNION SELECT indicator_set as indicator FROM macdtbl WHERE symbol=%s
                    UNION SELECT indicator FROM stochtbl WHERE symbol=%s
                ) t
            """, [symbol] * 5)
            indicator_names = [r[0] for r in cur.fetchall()]
        else:
            indicator_names = [i.strip() for i in indicator.split(',')]
            
        all_details = []
        for ind_name in indicator_names:
            result = _analyze_sell_indicator_optimized(
                cur, symbol, ind_name, target, days, from_date=from_date, to_date=to_date
            )
            if "details" in result:
                for row in result["details"]:
                    row["indicator"] = ind_name
                    all_details.append(row)

        return {"symbol": symbol, "details": all_details}
    finally:
        cur.close()
        return_db(conn)

@router.get("/api/sell-signals/indicators")
def get_sell_indicators(symbol: str = Query(...)):
    """Get all indicators that have ever fired a SELL signal for this symbol"""
    conn = get_db()
    try:
        cur = conn.cursor()
        tables = [
            ('smatbl', 'indicator'), ('rsitbl', 'indicator'), ('bbtbl', 'indicator'),
            ('macdtbl', 'indicator_set'), ('stochtbl', 'indicator')
        ]
        results = []
        for table, col in tables:
            cur.execute(f"SELECT DISTINCT {col} FROM {table} WHERE symbol=%s AND signal='SELL'", (symbol,))
            for row in cur.fetchall():
                results.append({"indicator": row[0], "signal": "SELL"})
        return results
    finally:
        cur.close()
        return_db(conn)


OTP_FILE = "otp.txt"

def _send_email_otp(to_email: str, otp: str):
    """Send OTP via SMTP"""
    smtp_server = (os.getenv("SMTP_SERVER") or "").strip()
    smtp_port   = int(os.getenv("SMTP_PORT", 587))
    smtp_user   = (os.getenv("SMTP_USER") or "").strip()
    smtp_pass   = (os.getenv("SMTP_PASSWORD") or "").strip()
    from_name   = (os.getenv("SMTP_FROM_NAME") or "SMT").strip()
    from_email  = (os.getenv("SMTP_FROM_EMAIL") or smtp_user).strip()

    # Gmail app passwords are usually 16 chars without spaces. 
    # If user provides them with spaces, remove them.
    if "gmail.com" in smtp_server.lower() and " " in smtp_pass:
        smtp_pass = smtp_pass.replace(" ", "")

    if not all([smtp_server, smtp_user, smtp_pass]):
        return False

    message = MIMEMultipart("alternative")
    message["Subject"] = f"{otp} is your SMT password reset code"
    message["From"]    = f"{from_name} <{from_email}>"
    message["To"]      = to_email

    text = f"Your password reset code is: {otp}\nThis code will expire in 1 minutes."
    html = f"""
    <html>
      <body>
        <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
          <h2 style="color: #0f172a;">Password Reset Request</h2>
          <p>You requested to reset your password. Use the following code to proceed:</p>
          <div style="background: #f8fafc; padding: 20px; text-align: center; border-radius: 8px; margin: 20px 0;">
            <span style="font-size: 32px; font-weight: 900; letter-spacing: 5px; color: #00D09C;">{otp}</span>
          </div>
          <p style="color: #64748b; font-size: 14px;">This code will expire in 1 minutes. If you did not request this, you can safely ignore this email.</p>
        </div>
      </body>
    </html>
    """
    message.attach(MIMEText(text, "plain"))
    message.attach(MIMEText(html, "html"))

    try:
        context = ssl.create_default_context()
        with smtplib.SMTP(smtp_server, smtp_port, timeout=10) as server:
            server.starttls(context=context)
            server.login(smtp_user, smtp_pass)
            server.sendmail(from_email, to_email, message.as_string())
        return True
    except Exception as e:
        print(f"❌ [SMTP] Failed to send email to {to_email}: {str(e)}")
        return False

def _write_otp(email: str, otp: str):
    """Write email|otp|timestamp to otp.txt, removing old entries for this email"""
    new_line = f"{email}|{otp}|{datetime.now().isoformat()}\n"
    lines = []
    if os.path.exists(OTP_FILE):
        with open(OTP_FILE, "r") as f:
            for line in f:
                if not line.startswith(f"{email}|"):
                    lines.append(line)
    lines.append(new_line)
    with open(OTP_FILE, "w") as f:
        f.writelines(lines)

def _verify_otp_logic(email: str, otp: str, consume: bool = True):
    """Verify OTP from otp.txt and check expiry. If consume is True, removes it from file."""
    if not os.path.exists(OTP_FILE):
        return False, "No OTP found"
    
    found = False
    valid = False
    error = "Invalid or expired OTP"
    
    remaining_lines = []
    with open(OTP_FILE, "r") as f:
        for line in f:
            parts = line.strip().split("|")
            if len(parts) == 3:
                p_email, p_otp, p_time_str = parts
                p_time = datetime.fromisoformat(p_time_str)
                
                # Check if this is the one we are looking for
                if p_email == email:
                    found = True
                    if p_otp == otp:
                        if datetime.now() - p_time < timedelta(minutes=1):
                            valid = True
                        else:
                            error = "OTP expired"
                    
                    if not consume:
                        remaining_lines.append(line)
                    continue
                
                # Remove expired entries anyway
                if datetime.now() - p_time >= timedelta(minutes=1):
                    continue
                
                remaining_lines.append(line)
    
    # Save back the file only if we are consuming or if we cleaned up expired ones
    with open(OTP_FILE, "w") as f:
        f.writelines(remaining_lines)
    
    if not found:
        return False, "No OTP found for this email"
    return valid, error

@router.post("/api/auth/send-otp")
def send_otp(data: dict = Body(...)):
    email = data.get("email", "").strip()
    if not email:
        raise HTTPException(status_code=400, detail="Email is required")
    
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT user_id FROM users WHERE email=%s", (email,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="Email not found")
        
        otp = str(random.randint(100000, 999999))
        _write_otp(email, otp)
        
        if _send_email_otp(email, otp):
            return {"success": True, "message": "OTP sent successfully"}
        else:
            raise HTTPException(status_code=500, detail="Failed to send email. Check SMTP config.")
    finally:
        cur.close()
        return_db(conn)

@router.post("/api/auth/verify-otp")
def verify_otp(data: dict = Body(...)):
    email = data.get("email", "").strip()
    otp   = data.get("otp", "").strip()
    if not email or not otp:
        raise HTTPException(status_code=400, detail="Email and OTP are required")
    
    # DO NOT consume here, just verify
    valid, error = _verify_otp_logic(email, otp, consume=False)
    if valid:
        return {"success": True, "message": "OTP verified"}
    else:
        raise HTTPException(status_code=400, detail=error)

@router.post("/api/auth/reset-password-final")
def reset_password_final(data: dict = Body(...)):
    email    = data.get("email", "").strip()
    otp      = data.get("otp", "").strip()
    password = data.get("password", "").strip()
    
    if not all([email, otp, password]):
        raise HTTPException(status_code=400, detail="All fields are required")
    
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters")
    
    # Verify the OTP first (don't consume yet, wait for DB success)
    valid, error = _verify_otp_logic(email, otp, consume=False)
    if not valid:
        raise HTTPException(status_code=400, detail=error)
    
    conn = get_db()
    try:
        cur = conn.cursor()
        from app.auth import get_password_hash
        cur.execute("UPDATE users SET password_hash=%s WHERE email=%s", 
                    (get_password_hash(password), email))
        conn.commit()
        
        # Remove OTP after success
        lines = []
        if os.path.exists(OTP_FILE):
            with open(OTP_FILE, "r") as f:
                for line in f:
                    if not line.startswith(f"{email}|"):
                        lines.append(line)
        with open(OTP_FILE, "w") as f:
            f.writelines(lines)
            
        return {"success": True, "message": "Password updated successfully"}
    finally:
        cur.close()
        return_db(conn)

# ── /api/common-signals ───────────────────────────────────────────────────────
@router.get("/api/common-signals")
def common_signals(target: float = 5.0, days: int = 20, symbol: str = None):
    from app.api import _batch_load_prices, _global_price_cache, _global_price_cache_lock
    
    conn = get_db()
    try:
        cur = conn.cursor()
        
        # 1. Resolve latest date
        if symbol:
            cur.execute("""
                SELECT MAX(trade_date) FROM (
                    SELECT MAX(trade_date) as trade_date FROM smatbl  WHERE symbol=%s
                    UNION ALL
                    SELECT MAX(trade_date) FROM rsitbl  WHERE symbol=%s
                    UNION ALL
                    SELECT MAX(trade_date) FROM bbtbl   WHERE symbol=%s
                    UNION ALL
                    SELECT MAX(trade_date) FROM macdtbl WHERE symbol=%s
                    UNION ALL
                    SELECT MAX(trade_date) FROM stochtbl WHERE symbol=%s
                ) t
            """, [symbol]*5)
            latest_date = cur.fetchone()[0]
            if not latest_date:
                # Fallback to global max if no signals found for this symbol
                cur.execute("SELECT MAX(trade_date) FROM daily_prices")
                latest_date = cur.fetchone()[0]
        else:
            cur.execute("SELECT MAX(trade_date) FROM daily_prices")
            latest_date = cur.fetchone()[0]
            
        if not latest_date:
            return {"results": [], "total": 0}

        if symbol:
            common_symbols = [symbol]
        else:
            # 2. Find BUY symbols today
            cur.execute("""
                SELECT DISTINCT symbol FROM (
                    SELECT symbol FROM smatbl  WHERE signal='BUY' AND trade_date=%s
                    UNION ALL
                    SELECT symbol FROM rsitbl  WHERE signal='BUY' AND trade_date=%s
                    UNION ALL
                    SELECT symbol FROM bbtbl   WHERE signal='BUY' AND trade_date=%s
                    UNION ALL
                    SELECT symbol FROM macdtbl WHERE signal='BUY' AND trade_date=%s
                    UNION ALL
                    SELECT symbol FROM stochtbl WHERE signal='BUY' AND trade_date=%s
                ) t
            """, [latest_date]*5)
            buy_symbols = {r[0] for r in cur.fetchall()}

            # 3. Find SELL symbols today
            cur.execute("""
                SELECT DISTINCT symbol FROM (
                    SELECT symbol FROM smatbl  WHERE signal='SELL' AND trade_date=%s
                    UNION ALL
                    SELECT symbol FROM rsitbl  WHERE signal='SELL' AND trade_date=%s
                    UNION ALL
                    SELECT symbol FROM bbtbl   WHERE signal='SELL' AND trade_date=%s
                    UNION ALL
                    SELECT symbol FROM macdtbl WHERE signal='SELL' AND trade_date=%s
                    UNION ALL
                    SELECT symbol FROM stochtbl WHERE signal='SELL' AND trade_date=%s
                ) t
            """, [latest_date]*5)
            sell_symbols = {r[0] for r in cur.fetchall()}

            # 4. Common symbols
            common_symbols = sorted(list(buy_symbols.intersection(sell_symbols)))
            if not common_symbols:
                return {"results": [], "latest_date": latest_date.isoformat(), "total": 0}

        # 5. Load data for these symbols
        _batch_load_prices(cur, common_symbols)
        
        # Load signals for both directions
        buy_signals = _bulk_load_signals_into_cache(cur, common_symbols, signal_type='BUY')
        sell_signals = _bulk_load_signals_into_cache(cur, common_symbols, signal_type='SELL')
        
        with _global_price_cache_lock:
            price_snapshot = dict(_global_price_cache)
            
        # Compute stats (historical performance of these signals)
        buy_stats = _compute_stats_vectorized(buy_signals, target, days, cache_snapshot=price_snapshot, signal_type='BUY')
        sell_stats = _compute_stats_vectorized(sell_signals, target, days, cache_snapshot=price_snapshot, signal_type='SELL')
        
        # Latest prices
        latest_prices = {}
        for sym in common_symbols:
            cd = price_snapshot.get(sym)
            if cd and cd[1]:
                latest_prices[sym] = float(cd[1][-1])

        # 6. Format results
        results = []
        for sym in common_symbols:
            # BUY indicators that fired TODAY
            b_inds = []
            for (s, ind), res in buy_stats.items():
                if s == sym and latest_date in buy_signals.get((s, ind), []):
                    comp, succ, n_total = res[0], res[1], res[2]
                    b_inds.append({
                        "indicator": ind,
                        "display": _ind_display(ind),
                        "success_rate": round(succ / comp * 100, 2) if comp > 0 else 0,
                        "hits": succ,
                        "total": comp
                    })
            
            # SELL indicators that fired TODAY
            s_inds = []
            for (s, ind), res in sell_stats.items():
                if s == sym and latest_date in sell_signals.get((s, ind), []):
                    comp, succ, n_total = res[0], res[1], res[2]
                    s_inds.append({
                        "indicator": ind,
                        "display": _ind_display(ind),
                        "success_rate": round(succ / comp * 100, 2) if comp > 0 else 0,
                        "hits": succ,
                        "total": comp
                    })
            
            # Sort indicators by success rate
            b_inds.sort(key=lambda x: x['success_rate'], reverse=True)
            s_inds.sort(key=lambda x: x['success_rate'], reverse=True)

            results.append({
                "symbol": sym,
                "price": latest_prices.get(sym),
                "buy_indicators": b_inds,
                "sell_indicators": s_inds,
                "total_buy_inds": len(b_inds),
                "total_sell_inds": len(s_inds)
            })

        # Sort results by number of indicators
        results.sort(key=lambda x: (x['total_buy_inds'] + x['total_sell_inds']), reverse=True)

        if symbol and results:
            from app.api import _analyze_single_indicator_optimized
            
            # Ensure latest_date is a string for comparison with trade details
            ld_str = latest_date.isoformat() if hasattr(latest_date, 'isoformat') else str(latest_date)
            
            # Add details for BUY indicators
            buy_details = []
            for ind_info in results[0].get("buy_indicators", []):
                res = _analyze_single_indicator_optimized(
                    cur, symbol, ind_info["indicator"], target, days,
                    include_details=True, signal_type='BUY'
                )
                if res and "details" in res:
                    for d in res["details"]:
                        d["indicator"] = ind_info["indicator"]
                        buy_details.append(d)
            results[0]["buy_details"] = buy_details

            # Add details for SELL indicators
            sell_details = []
            for ind_info in results[0].get("sell_indicators", []):
                res = _analyze_sell_indicator_optimized(
                    cur, symbol, ind_info["indicator"], target, days,
                    to_date=ld_str
                )
                if res and "details" in res:
                    for d in res["details"]:
                        d["indicator"] = ind_info["indicator"]
                        sell_details.append(d)
            results[0]["sell_details"] = sell_details

        return {
            "results": results,
            "latest_date": latest_date.isoformat() if hasattr(latest_date, 'isoformat') else str(latest_date),
            "total": len(results)
        }
    except Exception as e:
        import traceback
        traceback.print_exc()
        return {"error": str(e), "results": []}
    finally:
        cur.close()
        return_db(conn)

# ── Strategy Lab Endpoints ──────────────────────────────────────────────────

class StrategySchema(BaseModel):
    strategy_id: Optional[int] = None
    name: str
    target_pct: float
    holding_days: int
    must_have_indicator: Optional[str] = 'Any'
    indicator_filter: str
    sort_hits: str
    min_success_pct: float
    from_date: Optional[str] = None
    to_date: Optional[str] = None
    price_min: Optional[float] = None
    price_max: Optional[float] = None
    min_volume: Optional[float] = 5000
    price_range: Optional[str] = 'all'
    min_indicator_count: Optional[int] = 0  # 0=all, 2/3/5 = minimum indicators firing together
    best_indicator_only: Optional[bool] = False
    exclude_sell_signal: Optional[bool] = False
    budget: Optional[float] = None  # user-entered, no default
    daily_per_company: Optional[float] = None  # fixed amount to invest per company per signal day



def _strategy_candidate_has_best_indicator(sym: str, inds: list, best_map: dict) -> bool:
    best = best_map.get(sym)
    if not best:
        return False
    best_disp = _ind_display(best) if best in ('Short', 'Long', 'Standard') else best
    for ind in inds:
        disp = _ind_display(ind) if ind in ('Short', 'Long', 'Standard') else ind
        if disp == best_disp or ind == best:
            return True
    return False


def _strategy_load_sell_symbols(cur, from_date, to_date, indicator_filter: str) -> set:
    """Symbols with executable SELL signals in window.
    Calls the same sell-scan logic as the Performance Matrix JS uses,
    so the filter matches exactly what the SELL SIGNAL checkbox does."""
    import requests as _req
    try:
        params = {
            "target": 5,
            "days": 20,
            "indicator": indicator_filter if indicator_filter != "ALL" else "ALL",
            "mode": "event",
        }
        if from_date:
            params["from_date"] = from_date
        if to_date:
            params["to_date"] = to_date
        # Call the local sell-scan endpoint
        resp = _req.get("http://127.0.0.1:8001/api/sell-scan", params=params, timeout=60)
        data = resp.json()
        results = data.get("results", [])
        return {r["symbol"].replace("NSE:", "").strip() if not r["symbol"].startswith("NSE:") else r["symbol"]
                for r in results}
    except Exception:
        # Fallback: raw signal table query (original behaviour)
        date_cond = ""
        base_params: list = []
        if from_date and to_date:
            date_cond = "trade_date >= %s AND trade_date <= %s"
            base_params = [from_date, to_date]
        elif to_date:
            date_cond = "trade_date <= %s"
            base_params = [to_date]
        else:
            cur.execute("SELECT MAX(trade_date) FROM daily_prices")
            row = cur.fetchone()
            if not row or not row[0]:
                return set()
            date_cond = "trade_date = %s"
            base_params = [row[0]]
        tables = [
            ('smatbl', 'indicator'), ('rsitbl', 'indicator'), ('bbtbl', 'indicator'),
            ('macdtbl', 'indicator_set'), ('stochtbl', 'indicator'),
        ]
        active_queries = []
        query_params: list = []
        for table, col in tables:
            active_queries.append(f"SELECT symbol FROM {table} WHERE signal='SELL' AND {date_cond}")
            query_params.extend(base_params)
        if not active_queries:
            return set()
        cur.execute(f"SELECT DISTINCT symbol FROM ({' UNION ALL '.join(active_queries)}) t", query_params)
        return {r[0] for r in cur.fetchall()}


def _strategy_load_best_indicator_map(cur, symbols: list, target: float, holding_days: int, to_date: str) -> dict:
    """Best historical indicator per symbol — uses FULL price history (no to_date cap),
    identical to /api/best-picks so the green badge logic matches exactly."""
    from app.api import _batch_load_prices, _global_price_cache, _global_price_cache_lock
    if not symbols:
        return {}
    # Load prices with NO to_date cap — same as /api/best-picks
    _batch_load_prices(cur, symbols, from_date=None, to_date=None)
    all_signals = _bulk_load_signals_into_cache(cur, symbols)
    with _global_price_cache_lock:
        price_snapshot = dict(_global_price_cache)
    stats = _compute_stats_vectorized(all_signals, target, holding_days, cache_snapshot=price_snapshot)
    best_per_symbol = {}
    for (sym, ind), res in stats.items():
        if sym not in symbols:
            continue
        comp, succ, n_total = res[0], res[1], res[2]
        if comp == 0:
            continue
        rate = succ / comp * 100
        prev = best_per_symbol.get(sym)
        if prev is None or rate > prev[1] or (rate == prev[1] and comp > prev[2]):
            best_per_symbol[sym] = (ind, rate, comp, succ, n_total)
    return {sym: ind for sym, (ind, *_) in best_per_symbol.items()}

@router.get("/api/strategies")
def get_strategies(user: dict = Depends(get_current_user)):
    conn = get_db()
    try:
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        cur.execute("SELECT * FROM user_strategies WHERE user_id = %s ORDER BY strategy_id DESC", (user['user_id'],))
        results = cur.fetchall()
        return results
    finally:
        cur.close(); return_db(conn)


@router.post("/api/strategies")
def save_strategy(strategy: StrategySchema, user: dict = Depends(get_current_user)):
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT strategy_id FROM user_strategies WHERE user_id = %s AND name = %s",
                    (user['user_id'], strategy.name))
        row = cur.fetchone()

        for col, typ in [
            ('price_range', "TEXT DEFAULT 'all'"),
            ('min_indicator_count', 'INTEGER DEFAULT 0'),
            ('best_indicator_only', 'BOOLEAN DEFAULT FALSE'),
            ('exclude_sell_signal', 'BOOLEAN DEFAULT FALSE'),
            ('min_volume', 'NUMERIC DEFAULT 5000'),
        ]:
            try:
                cur.execute(f"ALTER TABLE user_strategies ADD COLUMN IF NOT EXISTS {col} {typ}")
                conn.commit()
            except Exception:
                conn.rollback()

        params = (
            user['user_id'], strategy.name, strategy.target_pct, strategy.holding_days,
            strategy.indicator_filter, strategy.sort_hits,
            strategy.min_success_pct, strategy.from_date, strategy.to_date,
            strategy.price_min, strategy.price_max,
            max(float(strategy.min_volume or 0), 0),
            strategy.price_range or 'all',
            int(strategy.min_indicator_count or 0),
            bool(strategy.best_indicator_only),
            bool(strategy.exclude_sell_signal),
            strategy.budget,
            strategy.daily_per_company,
        )

        if row:
            cur.execute("""
                UPDATE user_strategies SET
                    target_pct=%s, holding_days=%s, indicator_filter=%s,
                    sort_hits=%s, min_success_pct=%s,
                    from_date=%s, to_date=%s, price_min=%s, price_max=%s,
                    min_volume=%s, price_range=%s, min_indicator_count=%s,
                    best_indicator_only=%s, exclude_sell_signal=%s,
                    budget=%s, daily_per_company=%s, updated_at=CURRENT_TIMESTAMP
                WHERE strategy_id = %s
            """, params[2:] + (row[0],))
            sid = row[0]
        else:
            cur.execute("""
                INSERT INTO user_strategies (
                    user_id, name, target_pct, holding_days, indicator_filter,
                    sort_hits, min_success_pct, from_date, to_date, price_min, price_max,
                    min_volume, price_range, min_indicator_count, best_indicator_only, exclude_sell_signal,
                    budget, daily_per_company
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING strategy_id
            """, params)
            sid = cur.fetchone()[0]

        conn.commit()
        return {"status": "success", "strategy_id": sid}
    finally:
        cur.close(); return_db(conn)


@router.delete("/api/strategies/{strategy_id}")
def delete_strategy(strategy_id: int, user: dict = Depends(get_current_user)):
    conn = get_db()
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM user_strategies WHERE strategy_id = %s AND user_id = %s",
                    (strategy_id, user['user_id']))
        conn.commit()
        return {"status": "success"}
    finally:
        cur.close(); return_db(conn)


@router.post("/api/strategies/execute")
async def execute_strategy(strategy: StrategySchema):
    """
    FAST single-pass strategy execution.

    Old approach: called performance_scan() once per trading date (N full scans).
    New approach:
      1. Load ALL (symbol, indicator, signal_date) rows in [from_date, to_date] — 5 queries.
      2. Batch-load ALL prices + signals into global in-memory cache — 2 queries.
      3. Run _analyze_single_indicator_optimized in parallel for every (symbol, indicator) pair — 0 DB queries.
      4. Group results by signal_date, apply min_success_pct filter, pick top-2 per day.
      5. Simulate budget allocation chronologically.

    Result: ~2-5 seconds for any date range instead of 5+ minutes.
    """
    import numpy as np
    from collections import defaultdict as _dd
    from datetime import datetime as _dt
    from app.api import (
        get_db, return_db,
        _batch_load_prices, _batch_load_signals,
        _analyze_single_indicator_optimized,
        executor,
    )

    def _fmt_date(d_str):
        if not d_str: return None
        parts = d_str.split('-')
        if len(parts[0]) == 4: return d_str
        return f"{parts[2]}-{parts[1]}-{parts[0]}"

    from_date        = _fmt_date(strategy.from_date)
    to_date          = _fmt_date(strategy.to_date)
    target           = float(strategy.target_pct)
    holding_days     = int(strategy.holding_days)
    min_pct          = float(strategy.min_success_pct) - 0.01
    indicator_filter = strategy.indicator_filter or "ALL"
    sort_hits        = strategy.sort_hits or "High -> Low"
    price_min        = strategy.price_min
    price_max        = strategy.price_max
    min_volume       = max(float(strategy.min_volume or 0), 0)
    budget           = strategy.budget
    daily_per_company = strategy.daily_per_company

    if not strategy.budget or strategy.budget <= 0:
        return {'error': 'Please enter a Total Investment amount',
                'results': [], 'total': 0, 'latest_date': None}

    # ── Step 1: single DB connection — load everything we need ──────────────
    conn = get_db()
    try:
        cur = conn.cursor()

        cur.execute("SELECT MAX(trade_date) FROM daily_prices")
        row = cur.fetchone()
        latest_date_str = row[0].strftime('%Y-%m-%d') if row and row[0] else 'no_data'

        date_filter = ""
        date_params = []
        if from_date:
            date_filter += " AND trade_date >= %s"
            date_params.append(from_date)
        if to_date:
            date_filter += " AND trade_date <= %s"
            date_params.append(to_date)

        # Build indicator filter SQL
        ind_filter_sma  = ""
        ind_filter_rsi  = ""
        ind_filter_bb   = ""
        ind_filter_macd = ""
        ind_filter_stoch = ""
        ind_params: list = []
        macd_params: list = []

        if indicator_filter != "ALL":
            ind_list = [i.strip() for i in indicator_filter.split(',') if i.strip()]
            if ind_list:
                ph = ','.join(['%s'] * len(ind_list))
                macd_ind_list = [i.replace('MACD_', '') if i.startswith('MACD_') else i for i in ind_list]
                
                ind_filter_sma   = f" AND indicator IN ({ph})"
                ind_filter_rsi   = f" AND indicator IN ({ph})"
                ind_filter_bb    = f" AND indicator IN ({ph})"
                ind_filter_macd  = f" AND indicator_set IN ({ph})"
                ind_filter_stoch = f" AND indicator IN ({ph})"
                ind_params = ind_list
                macd_params = macd_ind_list

        # Fetch ALL (symbol, indicator, signal_date) triples in the window
        all_signal_rows = []
        for tbl, col, ind_f, prms in [
            ('smatbl',   'indicator',     ind_filter_sma, ind_params),
            ('rsitbl',   'indicator',     ind_filter_rsi, ind_params),
            ('bbtbl',    'indicator',     ind_filter_bb, ind_params),
            ('macdtbl',  'indicator_set', ind_filter_macd, macd_params),
            ('stochtbl', 'indicator',     ind_filter_stoch, ind_params),
        ]:
            q = f"SELECT symbol, {col}, trade_date FROM {tbl} WHERE signal='BUY' {date_filter} {ind_f}"
            cur.execute(q, tuple(date_params + prms))
            for sym, ind_val, tdate in cur.fetchall():
                # Keep MACD indicators in their raw DB form (Short/Long/Standard)
                # _ind_display() is applied only at display time
                all_signal_rows.append((sym, ind_val, tdate))

        if not all_signal_rows:
            return {'results': [], 'total': 0, 'latest_date': latest_date_str}

        if min_volume > 0:
            volume_symbols = sorted(set(sym for sym, _, _ in all_signal_rows))
            symbol_placeholders = ','.join(['%s'] * len(volume_symbols))
            volume_date_filter = ""
            volume_params = list(volume_symbols)
            if from_date:
                volume_date_filter += " AND trade_date >= %s"
                volume_params.append(from_date)
            if to_date:
                volume_date_filter += " AND trade_date <= %s"
                volume_params.append(to_date)
            volume_params.append(min_volume)
            cur.execute(f"""
                SELECT symbol, trade_date
                FROM daily_prices
                WHERE symbol IN ({symbol_placeholders})
                  {volume_date_filter}
                  AND COALESCE(volume, 0) >= %s
            """, tuple(volume_params))
            volume_ok_dates = {
                (
                    sym,
                    td.strftime('%Y-%m-%d') if hasattr(td, 'strftime') else str(td)
                )
                for sym, td in cur.fetchall()
            }
            all_signal_rows = [
                (sym, ind, tdate)
                for sym, ind, tdate in all_signal_rows
                if (
                    sym,
                    tdate.strftime('%Y-%m-%d') if hasattr(tdate, 'strftime') else str(tdate)
                ) in volume_ok_dates
            ]
            if not all_signal_rows:
                return {'results': [], 'total': 0, 'latest_date': latest_date_str}

        # Build: date_str → set of (symbol, indicator) pairs that fired on that date
        date_to_pairs = _dd(set)
        all_pairs_set = set()
        for sym, ind, tdate in all_signal_rows:
            d_str = tdate.strftime('%Y-%m-%d') if hasattr(tdate, 'strftime') else str(tdate)
            date_to_pairs[d_str].add((sym, ind))
            all_pairs_set.add((sym, ind))

        unique_symbols = list(set(s for s, _ in all_pairs_set))
        all_pairs_list = list(all_pairs_set)

        # Strategy SELL filter: hide a BUY candidate only when the same symbol
        # has a SELL signal on that same signal date.
        sell_by_date = {}
        if strategy.exclude_sell_signal:
            tables_sell = [
                ('smatbl','indicator'), ('rsitbl','indicator'), ('bbtbl','indicator'),
                ('macdtbl','indicator_set'), ('stochtbl','indicator'),
            ]
            sell_rows_all = []
            sell_date_filter = ""
            sell_date_params = []
            if from_date:
                sell_date_filter += " AND trade_date >= %s"
                sell_date_params.append(from_date)
            if to_date:
                sell_date_filter += " AND trade_date <= %s"
                sell_date_params.append(to_date)

            sell_ind_list = []
            if indicator_filter != "ALL":
                sell_ind_list = [i.strip() for i in indicator_filter.split(',') if i.strip()]

            for tbl, col in tables_sell:
                sell_ind_filter = ""
                sell_params = list(sell_date_params)
                if sell_ind_list:
                    table_inds = [i.replace("MACD_", "") if col == "indicator_set" and i.startswith("MACD_") else i
                                  for i in sell_ind_list]
                    ph = ",".join(["%s"] * len(table_inds))
                    sell_ind_filter = f" AND {col} IN ({ph})"
                    sell_params.extend(table_inds)
                cur.execute(f"""
                    SELECT DISTINCT symbol, trade_date FROM {tbl}
                    WHERE signal='SELL' {sell_date_filter} {sell_ind_filter}
                """, tuple(sell_params))
                sell_rows_all.extend(cur.fetchall())
            for sym, td in sell_rows_all:
                d_str = td.strftime('%Y-%m-%d') if hasattr(td, 'strftime') else str(td)
                if d_str not in sell_by_date:
                    sell_by_date[d_str] = set()
                sell_by_date[d_str].add(sym)
        best_indicator_map = _strategy_load_best_indicator_map(
            cur, unique_symbols, target, holding_days, to_date
        )

        min_indicator_count = int(strategy.min_indicator_count or 0)

        # ── Step 2: batch-load prices (full history, no from_date cap) ──────────
        # Prices need full history so trade outcomes can be evaluated.
        # Signals are loaded per signal_date below (one batch per date).
        prices_data = _batch_load_prices(cur, unique_symbols, from_date=None, to_date=to_date)

        # ── Step 2b: per signal_date, load signals with to_date=signal_date ──
        # This mirrors exactly what performance_scan does: for each date D,
        # it runs analysis with to_date=D so that trade outcomes are evaluated
        # only with price data available up to D. This ensures profit counts
        # match what Performance Matrix shows for that date.
        signal_dates = sorted(date_to_pairs.keys())
        # Build per-date pair lists
        date_pairs_map = {}  # date_str -> list of (sym, ind)
        for d_str in signal_dates:
            date_pairs_map[d_str] = list(date_to_pairs[d_str])

    finally:
        cur.close()
        return_db(conn)

    # ── Step 3: per-date parallel analysis ───────────────────────────────────
    # For each signal_date, run analysis with to_date=signal_date.
    # This is the key fix: Performance Matrix computes stats with to_date=signal_date,
    # so profit counts reflect only trades that could be evaluated by that date.
    def _worker(args):
        sym, ind, tgt, days, pd, rc, fd, td, sm = args
        return _analyze_single_indicator_optimized(
            None, sym, ind, tgt, days, rc,
            include_details=False, from_date=fd, to_date=td, simple_mode=sm
        )

    # pair_result_by_date[(date_str)][(sym, ind)] = result
    pair_result_by_date = {}
    for date_str in signal_dates:
        pairs_for_date = date_pairs_map[date_str]
        if not pairs_for_date:
            continue
        # Load signals capped at this signal_date (same as performance_scan to_date=signal_date)
        conn2 = get_db()
        try:
            cur2 = conn2.cursor()
            batch_signals_date = _batch_load_signals(
                cur2, pairs_for_date, from_date=None, to_date=date_str
            )
        finally:
            cur2.close()
            return_db(conn2)

        # Build a per-date cache that shares prices but has date-scoped signals
        cache_for_date = dict(prices_data)
        cache_for_date['__batch_signals__'] = batch_signals_date

        work_items = [
            (sym, ind, target, holding_days, cache_for_date, cache_for_date, None, date_str, False)
            for sym, ind in pairs_for_date
        ]
        chunk_size = max(1, len(work_items) // 20)
        results_for_date = list(executor.map(_worker, work_items, chunksize=chunk_size))

        pair_result_by_date[date_str] = {}
        for (sym, ind), res in zip(pairs_for_date, results_for_date):
            if res:
                pair_result_by_date[date_str][(sym, ind)] = res

    # ── Step 4: mirror Performance Matrix exactly ────────────────────────────
    # For each signal_date, build window_signals from that date's results,
    # compute stats, apply filters, sort, pick first 2.
    COMPLETED = {"SUCCESS", "FAIL", "SOLD_OUT"}

    # Build window_signals[(sym, date)] = {ind: result_dict}
    # using per-date results (to_date=signal_date scoped)
    window_signals = {}
    for date_str, pr in pair_result_by_date.items():
        for (sym, ind), res in pr.items():
            if not res or not res.get('datePlMap'):
                continue
            p_map = res.get('datePlMap', {})
            # Only include this (sym, date) if the signal fired on this date
            if date_str not in p_map:
                continue
            key = (sym, date_str)
            if key not in window_signals:
                window_signals[key] = {}
            window_signals[key][ind] = res

    # Pre-compute entry prices once
    from datetime import datetime as _dt_inner

    per_date = {}
    is_low_high = (sort_hits == "Low -> High")

    # Group all (sym, date) rows by date for per-date processing
    date_to_rows = _dd(list)
    for (sym, date_str) in window_signals:
        date_to_rows[date_str].append(sym)

    for date_str in sorted(date_to_rows.keys()):
        candidates = []

        for sym in date_to_rows[date_str]:
            ind_result_map = window_signals[(sym, date_str)]
            indicators_on_date = list(ind_result_map.keys())

            # ── Compute stats (same as performance_scan Step B) ──────────────
            # Intersection of dates where ALL indicators that fired on this date
            # also fired historically together
            common_dates = None
            for r in ind_result_map.values():
                s = set(r.get('datePlMap', {}).keys())
                common_dates = s if common_dates is None else common_dates & s
            if not common_dates:
                continue

            merged_pl  = {}
            merged_res = {}
            for r in ind_result_map.values():
                p_map = r.get('datePlMap', {})
                r_map = r.get('dateResultMap', {})
                for d in common_dates:
                    if d not in p_map:
                        continue
                    pl  = p_map[d]
                    res = r_map.get(d, 'OPEN')
                    if d not in merged_pl:
                        merged_pl[d] = pl; merged_res[d] = res
                    else:
                        ex_pl, ex_res = merged_pl[d], merged_res[d]
                        if res in COMPLETED and ex_res not in COMPLETED:
                            merged_pl[d] = pl; merged_res[d] = res
                        elif res in COMPLETED and ex_res in COMPLETED and pl > ex_pl:
                            merged_pl[d] = pl; merged_res[d] = res
                        elif res == 'OPEN' and ex_res == 'NOT_TRADED':
                            merged_pl[d] = pl; merged_res[d] = res


            # Stats match Performance Matrix columns for the same to_date-bounded scan.
            profit_all = sum(1 for r in merged_res.values() if r == 'SUCCESS')
            sold_all   = sum(1 for r in merged_res.values() if r == 'SOLD_OUT')
            total_all  = len(merged_res)
            comp_all   = profit_all + sold_all
            rate_all   = (profit_all / comp_all * 100) if comp_all > 0 else 0.0

            profit_disp = profit_all
            sold_disp   = sold_all
            total_disp  = total_all

            # ── Apply filters (same order as Performance Matrix JS) ───────────

            # 1. Min success % — use all-time rate, same as Performance Matrix successRate filter
            if rate_all < min_pct - 0.01:
                continue

            # 2. Min indicator count
            if min_indicator_count > 0 and len(indicators_on_date) < min_indicator_count:
                continue

            # 3. Best indicator — at least one indicator on this date must be
            #    the symbol's historical best (same as groupHasBestIndicator in JS)
            if strategy.best_indicator_only and not _strategy_candidate_has_best_indicator(
                    sym, indicators_on_date, best_indicator_map):
                continue

            # 4. Exclude sell signal — same symbol on this exact signal date only
            if strategy.exclude_sell_signal and sym in sell_by_date.get(date_str, set()):
                continue

            # 5. Price filter: use the signal-date entry price, not today's latest price.
            p_info = prices_data.get(sym)
            if not p_info or p_info[5] is None:
                continue

            try:
                d_obj = _dt_inner.strptime(date_str, '%Y-%m-%d').date()
            except Exception:
                continue
            dates_list, closes_list = p_info[0], p_info[1]
            d_idx = p_info[9]
            if d_obj not in d_idx:
                continue
            entry_price = float(closes_list[d_idx[d_obj]])

            if price_min is not None and entry_price < price_min:
                continue
            if price_max is not None and entry_price > price_max:
                continue

            display_inds = [_ind_display(i) for i in indicators_on_date]
            candidates.append({
                'symbol':           sym,
                'indicators':       display_inds,
                'indicator':        display_inds[0] if len(display_inds) == 1 else ','.join(display_inds),
                'profit_signals':   profit_disp,   # hits within scanned window (same as Performance Matrix column)
                'sold_out_signals': sold_disp,
                'total_signals':    total_disp,
                '_rate':            rate_all,       # success rate (for filter + sort)
                'best_indicator':   _ind_display(best_indicator_map[sym]) if sym in best_indicator_map else None,
            })

        if candidates:
            # Sort exactly like Performance Matrix per-date rows:
            # 1. profit_signals (hits within window) — direction per user choice
            # 2. success rate descending
            # 3. symbol alphabetical (tie-breaker)
            # Then take the first 2 that passed all filters — same as Performance Matrix
            # showing the top rows for that date. No cross-date global ranking.
            candidates.sort(key=lambda x: (
                x['profit_signals'] if is_low_high else -x['profit_signals'],
                -x['_rate'],
                x['symbol']
            ))
            per_date[date_str] = candidates[:2]

    if not per_date:
        return {'results': [], 'total': 0, 'latest_date': latest_date_str}

    # ── Step 5: build raw_trades with price data ──────────────────────────────
    raw_trades = []

    for date_key in sorted(per_date.keys()):
        for r in per_date[date_key]:
            sym      = r['symbol']
            pd_entry = prices_data.get(sym) or prices_data.get(sym.replace('NSE:', '').strip())
            if not pd_entry or pd_entry[5] is None:
                continue
            price_dates, _, _, _, _, price_arr, high_arr, low_arr, open_arr, date_index = pd_entry

            try:
                sig_d = _dt.strptime(date_key, '%Y-%m-%d').date()
            except Exception:
                continue

            if sig_d not in date_index:
                continue

            entry_idx    = date_index[sig_d]
            entry_price  = round(float(price_arr[entry_idx]), 2)
            target_price = round(entry_price * (1 + target / 100), 2)

            inds           = r['indicators']
            sym_best       = best_indicator_map.get(sym)
            all_indicators = []
            for i in inds:
                is_best = False
                if sym_best:
                    best_disp = _ind_display(sym_best) if sym_best in ('Short', 'Long', 'Standard') else sym_best
                    is_best = i == best_disp or i == sym_best
                all_indicators.append({"ind": i, "is_best": is_best})

            base = {
                "symbol":         sym,
                "signal_date":    date_key,
                "price":          entry_price,
                "indicator":      inds[0] if inds else '',
                "display":        ",".join(inds),
                "all_indicators": all_indicators,
                "success_rate":   round(r['_rate'], 2),
                "hits":           r['profit_signals'],
                "total_signals":  r['total_signals'],
            }

            exec_idx = entry_idx + 1
            if exec_idx >= len(low_arr):
                raw_trades.append({**base,
                    'entry_price': entry_price, 'target_price': target_price,
                    'shares': 0, 'invested': 0,
                    'exit_price': target_price, 'return_amt': None, 'pl_amt': None,
                    'exit_date': None, 'exit_date_obj': None, 'days_held': None,
                    'status': TradeStatus(1)})
                continue

            if float(low_arr[exec_idx]) > entry_price or float(high_arr[exec_idx]) < entry_price:
                raw_trades.append({**base,
                    'entry_price': entry_price, 'target_price': target_price,
                    'shares': 0, 'invested': 0,
                    'exit_price': None, 'return_amt': 0, 'pl_amt': 0,
                    'exit_date': None, 'exit_date_obj': None, 'days_held': 0,
                    'status': TradeStatus(6)})
                continue

            # Vectorised target-hit scan
            start_idx = entry_idx + 2
            end_idx   = min(entry_idx + holding_days + 2, len(high_arr))
            hit_day   = None
            if start_idx < end_idx:
                window_highs = high_arr[start_idx:end_idx]
                hits_mask    = window_highs >= target_price
                if hits_mask.any():
                    hit_day = int(start_idx + np.argmax(hits_mask))

            if hit_day is not None:
                exit_d        = price_dates[hit_day] if hit_day < len(price_dates) else None
                exit_date_str = exit_d.strftime('%Y-%m-%d') if hasattr(exit_d, 'strftime') else str(exit_d) if exit_d else None
                raw_trades.append({**base,
                    'entry_price': entry_price, 'target_price': target_price,
                    'shares': 0, 'invested': 0,
                    'exit_price': target_price,
                    'exit_date': exit_date_str, 'exit_date_obj': exit_d,
                    'days_held': hit_day - entry_idx - 1,
                    'status': TradeStatus(4)})
            else:
                so_idx = entry_idx + holding_days + 2
                if so_idx < len(open_arr):
                    exit_price_val = round(float(open_arr[so_idx]), 2)
                    exit_d         = price_dates[so_idx] if so_idx < len(price_dates) else None
                    exit_date_str  = exit_d.strftime('%Y-%m-%d') if hasattr(exit_d, 'strftime') else str(exit_d) if exit_d else None
                    raw_trades.append({**base,
                        'entry_price': entry_price, 'target_price': target_price,
                        'shares': 0, 'invested': 0,
                        'exit_price': exit_price_val,
                        'exit_date': exit_date_str, 'exit_date_obj': exit_d,
                        'days_held': holding_days,
                        'status': TradeStatus(9)})
                else:
                    latest_price = round(float(price_arr[-1]), 2)
                    days_held_val = len(price_arr) - 1 - exec_idx
                    status_val = TradeStatus(2) if days_held_val == 0 else TradeStatus(3)
                    raw_trades.append({**base,
                        'entry_price': entry_price, 'target_price': target_price,
                        'shares': 0, 'invested': 0,
                        'exit_price': target_price,
                        'exit_date': None, 'exit_date_obj': None,
                        'days_held': days_held_val,
                        'status': status_val,
                        '_latest_price': latest_price})

    # ── Step 6: chronological balance simulation (Next-Day Capital Recycling) ──
    from collections import defaultdict as _dd2

    total_fund    = float(budget)
    balance       = total_fund
    realised_pl   = 0.0
    unrealised_pl = 0.0
    
    # money freed by exits, available from the NEXT signal day onwards
    pending_return = 0.0
    pending_pl     = 0.0

    by_signal   = _dd2(list)
    exit_events = _dd2(list)
    for t in raw_trades:
        by_signal[t['signal_date']].append(t)
        if t.get('exit_date') and t['status'] in (TradeStatus(4), TradeStatus(9)):
            exit_events[t['exit_date']].append(t)

    all_dates = sorted(set(list(by_signal.keys()) + list(exit_events.keys())))

    for d in all_dates:
        # 1. Apply returns from PREVIOUS exits before processing today's signals
        if by_signal.get(d):
            balance        += pending_return
            realised_pl    += pending_pl
            pending_return  = 0.0
            pending_pl      = 0.0

        # 2. Collect exits on THIS date — money goes into pending (available next time)
        for t in exit_events.get(d, []):
            if t.get('invested', 0) > 0:
                ret             = round(t['shares'] * t['exit_price'], 2)
                t['return_amt'] = ret
                t['pl_amt']     = round(ret - t['invested'], 2)
                pending_return += ret
                pending_pl     += t['pl_amt']

        # 3. Invest in new signals using balance available RIGHT NOW
        entries = by_signal.get(d, [])
        if not entries:
            continue

        n    = len(entries)
        slot = daily_per_company if daily_per_company is not None else round(balance / n, 2) if n > 0 else 0

        for t in entries:
            if daily_per_company is not None:
                alloc  = min(slot, max(0.0, balance))
                shares = int(alloc / t['entry_price']) if t['entry_price'] > 0 else 0
            else:
                shares = int(slot / t['entry_price']) if t['entry_price'] > 0 else 0

            if shares == 0:
                t['status']        = TradeStatus(8)
                t['shares']        = 0
                t['invested']      = 0
                t['return_amt']    = 0
                t['pl_amt']        = 0
                t['exit_price']    = None
                t['exit_date']     = None
                t['exit_date_obj'] = None
                t['days_held']     = 0
                t['balance_after'] = round(balance, 2)
                t['slot_budget']   = slot
                continue

            if t['status'] in (TradeStatus(1), TradeStatus(6)):
                t['shares']        = 0
                t['invested']      = 0
                t['return_amt']    = None if t['status'] == TradeStatus(1) else 0
                t['pl_amt']        = None if t['status'] == TradeStatus(1) else 0
                t['balance_after'] = round(balance, 2)
                t['slot_budget']   = slot
                continue

            invested      = round(shares * t['entry_price'], 2)
            t['shares']   = shares
            t['invested'] = invested
            balance      -= invested

            if t['status'] in (TradeStatus(3), TradeStatus(2)):
                lp              = t.get('_latest_price', t['entry_price'])
                t['return_amt'] = round(shares * lp, 2)
                t['pl_amt']     = round(t['return_amt'] - invested, 2)
                unrealised_pl  += t['pl_amt']
            elif t['status'] in (TradeStatus(4), TradeStatus(9)):
                # Preliminary P/L calculation (will be finalized on exit date)
                t['return_amt'] = round(shares * t['exit_price'], 2)
                t['pl_amt']     = round(t['return_amt'] - invested, 2)
            else:
                t['return_amt'] = 0
                t['pl_amt']     = 0

            t['balance_after'] = round(balance, 2)
            t['slot_budget']   = slot

    # 4. Final sweep to ensure balance and P/L are correctly aggregated
    balance     += pending_return
    realised_pl += pending_pl
    
    # Calculate deployed capital (sum of 'invested' for still OPEN trades)
    deployed = 0.0
    for t in raw_trades:
        if t['status'] in (TradeStatus(3), TradeStatus(2)):
            deployed += t.get('invested', 0)

    for t in raw_trades:
        t.pop('_latest_price', None)
        t.pop('exit_date_obj', None)
        t.pop('_rate', None)

    return {
        "results":       raw_trades,
        "total":         len(raw_trades),
        "latest_date":   latest_date_str,
        "budget":        total_fund,
        "final_balance": round(balance, 2),
        "deployed":      round(deployed, 2),
        "realised_pl":   round(realised_pl, 2),
        "unrealised_pl": round(unrealised_pl, 2),
        "total_pl":      round(realised_pl + unrealised_pl, 2),
    }
