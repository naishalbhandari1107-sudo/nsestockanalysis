const urlParams = new URLSearchParams(window.location.search);
const TYPE_FILTER = urlParams.get('type'); // 'BUY' or 'SELL'

// TradeStatus enum — loaded dynamically from /api/trade-statuses (mirrors status.py)
let TradeStatus = {};

async function fetchDetail() {
    const loading = document.getElementById('loadingOverlay');
    loading.style.display = 'flex';

    try {
        // Load TradeStatus if not yet loaded
        if (Object.keys(TradeStatus).length === 0) {
            try {
                const statusResp = await fetch('/api/trade-statuses');
                TradeStatus = await statusResp.json();
            } catch (e) {
                console.error('Failed to load TradeStatus:', e);
            }
        }

        const res = await fetch(`/api/common-signals?symbol=${encodeURIComponent(SYMBOL)}&target=5&days=20`);
        const data = await res.json();
        
        if (data.results && data.results.length > 0) {
            const stockData = data.results[0];
            updateHeader(stockData);
            
            const side = TYPE_FILTER === 'SELL' ? 'sell' : 'buy';
            const indicators = side === 'buy' ? stockData.buy_indicators : stockData.sell_indicators;
            const details = side === 'buy' ? stockData.buy_details : stockData.sell_details;
            
            renderContent(side, indicators, details);
        }
    } catch (e) {
        console.error(e);
    } finally {
        loading.style.display = 'none';
    }
}

function updateHeader(data) {
    const price = data.price || '—';
    document.getElementById('currentPrice').textContent = isNaN(price) ? price : `₹${parseFloat(price).toFixed(2)}`;
}

function renderContent(side, indicators, details) {
    const pillsEl = document.getElementById('indicatorPills');
    const tbody = document.getElementById('tableBody');
    const badge = document.getElementById('typeBadge');
    const title = document.getElementById('tableTitle');
    
    // Card elements
    const cardTotal = document.getElementById('cardTotal');
    const cardHits = document.getElementById('cardHits');
    const cardSoldOut = document.getElementById('cardSoldOut');
    const cardOpen = document.getElementById('cardOpen');
    const cardNotTraded = document.getElementById('cardNotTraded');
    const cardSuccessRate = document.getElementById('cardSuccessRate');
    const cardPL = document.getElementById('cardPL');

    // Update UI elements for side
    badge.textContent = side === 'buy' ? 'PICK MODE' : 'SELL MODE';
    badge.className = `px-2 py-0.5 text-white text-[8px] font-black rounded-md uppercase tracking-widest ${side === 'buy' ? 'bg-emerald-500' : 'bg-rose-500'}`;
    title.textContent = `TRADE LOGS`;

    pillsEl.innerHTML = '';
    let totalComp = 0, totalHits = 0;

    indicators.forEach(ind => {
        const pill = document.createElement('span');
        pill.className = `indicator-pill pill-${side}`;
        const rate = Number(ind.success_rate || 0);
        pill.textContent = `${ind.display} ${rate.toFixed(1)}%`;
        pillsEl.appendChild(pill);
        
        totalComp += ind.total;
        totalHits += ind.hits;
    });

    const trades = groupCommonTradeRows(details || [], indicators || []);
    let hits = 0, soldOut = 0, openTrades = 0, notTraded = 0, totalNetPL = 0, completedCount = 0;

    trades.forEach(t => {
        const s = t.status !== undefined ? t.status : null;
        const isSuccess = s !== null ? s === 4    : t.result === 'SUCCESS';   // DONE = 4
        const isSoldOut = s !== null ? s === 9 : t.result === 'SOLD_OUT';  // LEFTOUT = 9
        const isOpen    = s !== null ? (s === 3 || s === 2 || s === 1) : t.result === 'OPEN';  // IN_PROCESS=3, PICKED=2, PENDING=1
        const isNT      = s !== null ? s === 6       : t.result === 'NOT_TRADED';  // NA = 6

        if (isSuccess) hits++;
        else if (isSoldOut) soldOut++;
        else if (isOpen) openTrades++;
        else if (isNT) notTraded++;
        
        if (isSuccess || isSoldOut) {
            totalNetPL += (parseFloat(t.profitLoss) || 0);
            completedCount++;
        }
    });
    
    // User wants Total Signals = Hits + Sold + Open + NT
    const totalFromTrades = hits + soldOut + openTrades + notTraded;
    const avgPL = completedCount > 0 ? (totalNetPL / completedCount) : 0;
    const realRate = (hits + soldOut) > 0 ? (hits / (hits + soldOut) * 100).toFixed(1) : '0.0';

    // Populate Cards
    cardTotal.textContent = totalFromTrades;
    cardHits.textContent = hits;
    cardSoldOut.textContent = soldOut;
    cardOpen.textContent = openTrades;
    cardNotTraded.textContent = notTraded;
    cardSuccessRate.textContent = `${realRate}%`;
    cardPL.textContent = (avgPL >= 0 ? '+' : '') + avgPL.toFixed(2) + '%';
    cardPL.className = `text-sm font-black ${avgPL >= 0 ? 'text-emerald-600' : 'text-rose-600'}`;

    // Table
    tbody.innerHTML = '';
    if (trades.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center py-10 text-slate-300">No signals found in history</td></tr>';
    } else {
        trades.sort((a,b) => new Date(b.buyDate) - new Date(a.buyDate)).forEach(trade => {
            const tr = document.createElement('tr');
            const s = trade.status !== undefined ? trade.status : null;
            const isSuccess = s !== null ? s === 4    : trade.result === 'SUCCESS';   // DONE = 4
            const isOpen    = s !== null ? (s === 3 || s === 2 || s === 1) : trade.result === 'OPEN';  // IN_PROCESS=3, PICKED=2, PENDING=1
            const resClass = isSuccess ? 'bg-hit' : (isOpen ? 'bg-amber-100' : 'bg-miss');
            const resultLabel = s !== null
                ? (Object.keys(TradeStatus).find(k => TradeStatus[k] === s)?.replace(/_/g, ' ') || trade.result)
                : trade.result;
            const pl = parseFloat(trade.profitLoss) || 0;
            
            const firstDayPrice = (trade.firstDayLow && trade.firstDayHigh) ? 
                `₹${trade.firstDayLow.toFixed(2)} - ₹${trade.firstDayHigh.toFixed(2)}` : '—';
            
            const isNT = s !== null ? s === 6 : trade.result === 'NOT_TRADED';  // NA = 6
            const execution = !isNT ? 
                '<span class="text-emerald-600 font-bold">✓ EXECUTED</span>' : '—';

            tr.innerHTML = `
                <td class="whitespace-nowrap">${formatDate(trade.buyDate)}</td>
                <td><span class="text-[10px] opacity-70">${trade.indicator}</span></td>
                <td class="text-right">₹${trade.buyPrice ? trade.buyPrice.toFixed(2) : '—'}</td>
                <td class="text-center text-[10px] text-slate-400">${firstDayPrice}</td>
                <td class="text-center">${execution}</td>
                <td class="text-right text-rose-600">₹${trade.targetPrice ? trade.targetPrice.toFixed(2) : '—'}</td>
                <td class="text-right text-emerald-600">₹${trade.minPriceReached ? trade.minPriceReached.toFixed(2) : '—'}</td>
                <td class="text-right text-emerald-600">₹${trade.maxPriceReached ? trade.maxPriceReached.toFixed(2) : '—'}</td>
                <td class="text-right">₹${trade.exitPrice ? trade.exitPrice.toFixed(2) : '—'}</td>
                <td class="text-center">${trade.daysChecked || 0}</td>
                <td class="text-center"><span class="badge-result ${resClass}">${resultLabel}</span></td>
                <td class="text-right font-black ${pl >= 0 ? 'text-emerald-600' : 'text-rose-600'}">${pl >= 0 ? '+' : ''}${pl.toFixed(2)}%</td>
            `;
            tbody.appendChild(tr);
        });
    }
}

function commonIndicatorName(ind) {
    const raw = (ind && typeof ind === 'object') ? (ind.display || ind.indicator || ind.name) : ind;
    return normalizeCommonIndicator(raw);
}

function normalizeCommonIndicator(ind) {
    return String(ind || '').trim().replace(/^MACD_/i, '');
}

function groupCommonTradeRows(details, activeIndicators) {
    const resultRank = { SUCCESS: 4, SOLD_OUT: 3, OPEN: 2, NOT_TRADED: 1 };
    const byDate = new Map();
    const requiredIndicators = (activeIndicators || [])
        .map(commonIndicatorName)
        .filter(Boolean);
    const requiredSet = new Set(requiredIndicators);
    const requiredDisplayByKey = new Map();

    (activeIndicators || []).forEach(ind => {
        const key = commonIndicatorName(ind);
        const display = (ind && typeof ind === 'object') ? (ind.display || ind.indicator || ind.name) : ind;
        if (key && !requiredDisplayByKey.has(key)) {
            requiredDisplayByKey.set(key, String(display || key).trim());
        }
    });

    (details || []).forEach(trade => {
        const key = trade.buyDate || '';
        if (!byDate.has(key)) {
            byDate.set(key, { rows: [], indicators: new Set(), indicatorKeys: new Set() });
        }
        const group = byDate.get(key);
        group.rows.push(trade);
        if (trade.indicator) {
            String(trade.indicator).split(',').forEach(ind => {
                const s = ind.trim();
                const normalized = normalizeCommonIndicator(s);
                if (s) group.indicators.add(s);
                if (normalized) group.indicatorKeys.add(normalized);
            });
        }
    });

    return Array.from(byDate.entries()).map(([buyDate, group]) => {
        if (requiredSet.size > 0) {
            const hasEveryRequiredIndicator = Array.from(requiredSet).every(ind => group.indicatorKeys.has(ind));
            if (!hasEveryRequiredIndicator) return null;
        }

        const best = group.rows.slice().sort((a, b) => {
            const ar = resultRank[a.result] || 0;
            const br = resultRank[b.result] || 0;
            if (ar !== br) return br - ar;
            return (parseFloat(b.profitLoss) || 0) - (parseFloat(a.profitLoss) || 0);
        })[0] || {};
        const displayIndicators = requiredSet.size > 0
            ? requiredIndicators.map(ind => requiredDisplayByKey.get(ind) || ind)
            : Array.from(group.indicators);

        return {
            ...best,
            buyDate,
            indicator: displayIndicators.join(',')
        };
    }).filter(Boolean);
}

function formatDate(ds) {
    if (!ds) return '-';
    const d = new Date(ds);
    return `${d.getDate().toString().padStart(2, '0')}-${(d.getMonth()+1).toString().padStart(2, '0')}-${d.getFullYear()}`;
}

document.addEventListener('DOMContentLoaded', fetchDetail);
