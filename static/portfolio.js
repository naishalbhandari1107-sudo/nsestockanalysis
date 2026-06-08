// Portfolio page JavaScript
let TradeStatus = {};

let allTrades = [];
let _sellState = {};

// ──  Modal helpers ──────────────────────────────────────────────

function setSellPreset(preset) {
    const bp = _sellState.buyPrice || 0;
    const targetPct = _sellState.targetPct || 5;
    let price = bp;
    if (preset === 'target') price = bp * (1 + targetPct / 100);
    else if (preset === 'plus2') price = bp * 1.02;
    else if (preset === 'plus5') price = bp * 1.05;
    document.getElementById('sm-sell-price').value = price.toFixed(2);
    updateSellCalc();
}

// Calculate sell modal P/L in real-time
function updateSellCalc() {
    const buyPrice = _sellState.buyPrice || 0;
    const qty = _sellState.quantity || 1;
    const sellPrice = parseFloat(document.getElementById('sm-sell-price').value) || 0;

    if (!buyPrice || !sellPrice) {
        document.getElementById('sm-pnl').textContent = '—';
        document.getElementById('sm-rupee').textContent = '—';
        return;
    }

    const pnlPct = (sellPrice - buyPrice) / buyPrice * 100;
    const pnlRupee = (sellPrice - buyPrice) * qty;
    const isProfit = pnlPct >= 0;

    document.getElementById('sm-pnl').textContent = (pnlPct >= 0 ? '+' : '') + pnlPct.toFixed(2) + '%';
    document.getElementById('sm-pnl').className = 'text-base font-black ' + (isProfit ? 'text-emerald-600' : 'text-rose-500');
    document.getElementById('sm-rupee').textContent = (pnlRupee >= 0 ? '+' : '') + '₹' + Math.abs(pnlRupee).toFixed(2);
    document.getElementById('sm-rupee').className = 'text-base font-black ' + (isProfit ? 'text-emerald-500' : 'text-rose-500');

    const card = document.getElementById('sm-pnl-card');
    card.className = 'rounded-xl p-3 border flex items-center justify-between ' +
        (isProfit ? 'bg-emerald-50 border-emerald-100' : 'bg-rose-50 border-rose-100');
}

// No-op placeholder
function toggleIndPopup() { }

async function loadPortfolio() {
    document.getElementById('portBody').innerHTML =
        '<tr><td colspan="13" class="port-loading py-16 text-center text-slate-300 font-black uppercase tracking-[0.2em] italic">Loading Assets...</td></tr>';
    try {
        if (Object.keys(TradeStatus).length === 0) {
            const statusResp = await fetch('/api/trade-statuses');
            TradeStatus = await statusResp.json();
        }

        const resp = await fetch('/api/portfolio');
        const data = await resp.json();
        allTrades = data.trades || [];
        updateCards(allTrades);
        renderTable();
    } catch (e) {
        document.getElementById('portBody').innerHTML =
            '<tr><td colspan="13" class="py-16 text-center text-slate-300 font-black uppercase tracking-[0.2em] italic">Failed to load: ' + e.message + '</td></tr>';
    }
}

function updateCards(trades) {
    const total = trades.length;
    const targetHit = trades.filter(t => t.status === 4).length;
    const open = trades.filter(t => t.status === 3).length;
    const pending = trades.filter(t => t.status === 1).length;
    const bought = trades.filter(t => t.status === 2).length;
    const notTraded = trades.filter(t => t.status === 6).length;
    const sold = trades.filter(t => t.status === 5).length;

    const realisedTrades = trades.filter(t => (t.status === 4 || t.status === 5) && t.pnl_pct !== null);
    const sumRealised = realisedTrades.reduce((s, t) => s + (t.pnl_pct || 0), 0);
    const avgRealised = realisedTrades.length ? (sumRealised / realisedTrades.length) : 0;

    const unrealisedTrades = trades.filter(t => t.status === 3 && t.pnl_pct !== null);
    const sumUnrealised = unrealisedTrades.reduce((s, t) => s + (t.pnl_pct || 0), 0);
    const avgUnrealised = unrealisedTrades.length ? (sumUnrealised / unrealisedTrades.length) : 0;

    const avgTotalPnl = avgRealised + avgUnrealised;

    // Cumulative Calculations
    const tradedTrades = trades.filter(t => t.status !== 1 && t.status !== 6);
    const cumTradesCount = tradedTrades.length;

    document.getElementById('c-total').textContent = total;
    document.getElementById('c-target').textContent = targetHit;
    document.getElementById('c-open').textContent = open;
    document.getElementById('c-pending').textContent = pending;
    document.getElementById('c-bought').textContent = bought;
    document.getElementById('c-nottraded').textContent = notTraded;
    document.getElementById('c-sold').textContent = sold;

    const setCard = (id, val, isPct = true) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (isPct) {
            el.textContent = (val >= 0 ? '+' : '') + val.toFixed(2) + '%';
            el.className = `text-sm font-black ${val >= 0 ? 'text-emerald-500' : 'text-rose-500'}`;
        } else {
            el.textContent = val;
        }
    };

    setCard('c-realised', avgRealised);
    setCard('c-unrealised', avgUnrealised);
    setCard('c-pnl', avgTotalPnl);

    const headerPnl = document.getElementById('c-pnl-header');
    if (headerPnl) {
        headerPnl.textContent = (avgTotalPnl >= 0 ? '+' : '') + avgTotalPnl.toFixed(2) + '%';
        headerPnl.className = `text-sm font-black ${avgTotalPnl >= 0 ? 'text-primary' : 'text-rose-400'}`;
    }

    // New Cumulative Cards
    document.getElementById('c-cum-trades').textContent = cumTradesCount;

    const setBigPctCard = (id, boxId, val) => {
        const el = document.getElementById(id);
        const box = document.getElementById(boxId);
        if (!el || !box) return;
        el.textContent = (val >= 0 ? '+' : '') + val.toFixed(2) + '%';
        el.className = `text-2xl font-black ${val >= 0 ? 'text-emerald-600' : 'text-rose-600'}`;
        box.className = `border p-4 rounded-2xl shadow-sm transition-all duration-300 ${val >= 0 ? 'bg-emerald-50/50 border-emerald-100' : 'bg-rose-50/50 border-rose-100'}`;
    };

    setBigPctCard('c-cum-realised', 'c-cum-realised-box', sumRealised);
    setBigPctCard('c-cum-unrealised', 'c-cum-unrealised-box', sumUnrealised);
}

function renderTable() {
    const statusFilterRaw = document.getElementById('filterStatus').value;
    const statusFilter = statusFilterRaw ? parseInt(statusFilterRaw, 10) : null;
    const search = document.getElementById('filterSearch').value.toLowerCase().trim();
    const fromDate = document.getElementById('filterFromDate').value; // 'YYYY-MM-DD' or ''
    const toDate = document.getElementById('filterToDate').value;   // 'YYYY-MM-DD' or ''

    let filtered = allTrades.filter(t => {
        if (statusFilter && t.status !== statusFilter) return false;
        if (search && !t.symbol.toLowerCase().includes(search)) return false;
        if (fromDate && t.buy_date && t.buy_date < fromDate) return false;
        if (toDate && t.buy_date && t.buy_date > toDate) return false;
        return true;
    });

    // Update cards with filtered data
    updateCards(filtered);

    document.getElementById('portCount').textContent = `${filtered.length} of ${allTrades.length} Assets`;

    const body = document.getElementById('portBody');
    if (filtered.length === 0) {
        body.innerHTML = `<tr><td colspan="13" class="py-16 text-center text-slate-300 font-black uppercase tracking-[0.2em] italic">No matching Assets</td></tr>`;
        return;
    }

    body.innerHTML = filtered.map((t, i) => {
        const symClean = t.symbol.replace('NSE:', '');

        let pnl = t.status === 5 ? (t.actual_pnl_pct ?? t.pnl_pct) : t.pnl_pct;
        if (pnl === null && t.buy_price && t.current_price) pnl = ((t.current_price - t.buy_price) / t.buy_price) * 100;
        pnl = pnl || 0;

        const invested = (t.buy_price || 0) * (t.quantity || 1);
        const targetPrice = t.buy_price ? t.buy_price * (1 + (t.target_pct || 5) / 100) : 0;

        // Progress bar calculation
        let progressPct = 0;
        if (t.buy_price && t.current_price && t.target_pct) {
            const range = t.target_pct;
            const current = pnl;
            progressPct = Math.min(100, Math.max(0, (current / range) * 100));
        }

        const progressBarColor = pnl >= (t.target_pct || 5) ? 'bg-emerald-500' : pnl >= 0 ? 'bg-amber-400' : 'bg-rose-500';

        // P&L color
        let pnlColor = "text-rose-500";
        if (pnl >= (t.target_pct || 5)) pnlColor = "text-emerald-600 font-black";
        else if (pnl >= 0) pnlColor = "text-emerald-600";

        // Status color
        let statusColor = "bg-slate-100 text-slate-500";
        if (t.status === 3) statusColor = "bg-blue-50 text-blue-600 font-black border border-blue-100";
        else if (t.status === 4) statusColor = "bg-emerald-50 text-emerald-600 font-black border border-emerald-100";
        else if (t.status === 5) statusColor = "bg-purple-50 text-purple-600 font-black border border-purple-100";
        else if (t.status === 6) statusColor = "bg-amber-50 text-amber-600 font-black border border-amber-100";

        // Dynamic Display Names from Enum Class Keys
        const statusName = Object.keys(TradeStatus).find(k => TradeStatus[k] === t.status) || 'UNKNOWN';

        // Indicator badge for ⓘ button
        const indRaw = t.indicator || '';
        const indDisplay = indRaw.split(',').map(s => {
            s = s.trim();
            return (s === 'Short' || s === 'Long' || s === 'Standard') ? 'MACD_' + s : s;
        }).join(', ');

        return `<tr class="group hover:bg-slate-50/50 transition-colors">
            <td class="py-2 px-2 text-[9px] font-black text-slate-300 italic">#${i + 1}</td>
            <td class="py-2 px-2">
                <div class="flex items-center gap-1">
                    <span class="text-[11px] font-black text-slate-900 company-name" data-sym="${symClean}">${symClean}</span>
                    ${indDisplay ? `<div class="relative ind-info-wrap">
                        <button class="ind-info-btn w-3.5 h-3.5 rounded-full bg-slate-200 hover:bg-primary hover:text-white text-slate-500 text-[8px] font-black flex items-center justify-center transition-all leading-none flex-shrink-0" data-ind="${indDisplay}">ⓘ</button>
                        <div class="ind-info-popup absolute left-0 top-5 z-50 bg-slate-900 text-white text-[10px] font-bold px-2.5 py-1.5 rounded-lg shadow-xl whitespace-nowrap pointer-events-none opacity-0 transition-opacity duration-150 border border-slate-700">${indDisplay}</div>
                    </div>` : ''}
                </div>
            </td>
            <td class="py-2 px-2 text-[9px] font-bold text-slate-500">${t.buy_date || '—'}</td>
            <td class="py-2 px-2 text-right text-[11px] font-black text-slate-800 font-mono">₹${t.buy_price ? t.buy_price.toFixed(2) : '—'}</td>
            <td class="py-2 px-2 text-center text-[10px] font-bold text-slate-500">${t.quantity || 1}</td>
            <td class="py-2 px-2 text-right text-[11px] font-bold text-slate-700 font-mono">₹${invested.toFixed(2)}</td>
            <td class="py-2 px-2 text-center">
                <div class="flex flex-col items-center leading-tight">
                    <span class="text-[10px] font-bold text-primary">${t.target_pct || 5}%</span>
                    <span class="text-[9px] font-bold text-slate-400 font-mono">₹${targetPrice.toFixed(2)}</span>
                </div>
            </td>
            <td class="py-2 px-2 text-center text-[10px] font-bold text-slate-500">${t.holding_days || 20}</td>
            <td class="py-2 px-2 text-right">
                ${t.current_price ? `
                <div class="flex flex-col items-end leading-tight">
                    <span class="text-[11px] font-black text-slate-800 font-mono">₹${t.current_price.toFixed(2)}</span>
                    <div class="flex flex-col items-end">
                        ${(t.latest_high || t.latest_low) ? `
                        <span class="text-[8px] font-bold text-slate-400 font-mono whitespace-nowrap">
                            ${t.latest_high ? `<span class="${(t.latest_pnl_high || 0) >= 0 ? 'text-emerald-500' : 'text-rose-500'}">H: ₹${t.latest_high.toFixed(2)} (${(t.latest_pnl_high || 0).toFixed(1)}%)</span>` : ''}
                            ${(t.latest_high && t.latest_low) ? ' - ' : ''}
                            ${t.latest_low ? `<span class="${(t.latest_pnl_low || 0) >= 0 ? 'text-emerald-500' : 'text-rose-500'}">L: ₹${t.latest_low.toFixed(2)} (${(t.latest_pnl_low || 0).toFixed(1)}%)</span>` : ''}
                        </span>` : ''}
                        ${(t.current_high || t.current_low) ? `
                        <span class="text-[8px] font-bold text-slate-300 font-mono whitespace-nowrap">
                            ${t.current_high ? `<span class="${(t.duration_pnl_high || 0) >= 0 ? 'text-emerald-500/70' : 'text-rose-500/70'}">H: ₹${t.current_high.toFixed(2)} (${(t.duration_pnl_high || 0).toFixed(1)}%)</span>` : ''}
                            ${(t.current_high && t.current_low) ? ' - ' : ''}
                            ${t.current_low ? `<span class="${(t.duration_pnl_low || 0) >= 0 ? 'text-emerald-500/70' : 'text-rose-500/70'}">L: ₹${t.current_low.toFixed(2)} (${(t.duration_pnl_low || 0).toFixed(1)}%)</span>` : ''}
                        </span>` : ''}
                    </div>
                </div>` : '<span class="text-[11px] font-bold text-slate-400">—</span>'}
            </td>
            <td class="py-2 px-2 text-right text-[10px] font-bold ${pnlColor}">${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}%</td>
            <td class="py-2 px-2">
                <div class="flex items-center gap-1.5">
                    <div class="flex-1 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                        <div class="h-full ${progressBarColor} rounded-full transition-all" style="width: ${progressPct}%"></div>
                    </div>
                    <span class="text-[8px] font-bold text-slate-400">₹${targetPrice.toFixed(2)}</span>
                </div>
            </td>
            <td class="py-2 px-2 text-center">
                <div class="flex flex-col items-center gap-0.5">
                    <span class="px-2 py-0.5 rounded text-[8px] uppercase font-black tracking-widest ${statusColor}">
                        ${statusName}
                    </span>
                    ${(() => {
                const d = t.days_to_hit;
                const hd = t.holding_days || 20;
                if (t.status === 2) return `<span class="text-[8px] font-bold text-slate-400">Day 0</span>`;
                if (t.status === 3 && d != null) return `<span class="text-[8px] font-bold text-blue-400">Day ${d} / ${hd}d</span>`;
                if (t.status === 4 && d != null) return `<span class="text-[8px] font-bold text-emerald-500">Day ${d}</span>`;
                if (t.status === 5 && d != null) return `<span class="text-[8px] font-bold text-purple-400">Day ${d}</span>`;
                return '';
            })()}
                </div>
            </td>
            <td class="py-2 px-2 text-center">
                ${actionButtons(t)}
            </td>
        </tr>`;
    }).join('');
}

function actionButtons(t) {
    if (t.status === 3) {
        const lsp = t.limit_sell_price || 'null';
        const tp = t.target_pct || 5;
        return `<button onclick="openSellModal(${t.trade_id}, ${t.buy_price}, ${t.quantity || 1}, ${lsp}, ${tp})"
            class="h-7 px-2.5 text-[8px] font-black uppercase tracking-widest rounded-lg transition-all bg-slate-900 text-white hover:bg-primary">
            Left Out
        </button>`;
    }
    if (t.status === 4 || t.status === 5) {
        let actualPnl = t.status === 5 ? (t.actual_pnl_pct ?? 0) : (t.target_pct || 0);
        actualPnl = actualPnl * (t.quantity || 1);
        const pnlAmount = (t.buy_price * actualPnl / 100).toFixed(2);
        const sign = actualPnl >= 0 ? '+' : '';
        const badgeColor = actualPnl >= 0 ? 'bg-emerald-50 text-emerald-600 border-emerald-100' : 'bg-rose-50 text-rose-600 border-rose-100';
        return `<span class="px-2 py-0.5 text-[8px] font-black rounded-md border ${badgeColor}">${sign}₹${pnlAmount}</span>`;
    }
    return `<button onclick="removeTrade(${t.trade_id}, this)" class="p-1 text-slate-300 hover:text-rose-500 transition-colors"><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg></button>`;
}

function openSellModal(tradeId, buyPrice, quantity, existingLimit, targetPct) {
    _sellState = { tradeId, buyPrice, quantity, targetPct: targetPct || 5 };

    document.getElementById('sm-buy-price').textContent = '₹' + parseFloat(buyPrice).toLocaleString('en-IN', { minimumFractionDigits: 2 });
    document.getElementById('sm-qty').textContent = quantity + ' Units';

    // Default to existing  price or calculated target price
    const defaultPrice = (existingLimit && existingLimit !== 'null')
        ? parseFloat(existingLimit)
        : parseFloat(buyPrice) * (1 + (targetPct || 5) / 100);

    const sellInput = document.getElementById('sm-sell-price');
    sellInput.value = defaultPrice.toFixed(2);



    updateSellCalc();

    const confirmBtn = document.getElementById('sm-confirm');
    confirmBtn.disabled = false;
    confirmBtn.textContent = 'Left Out Now';

    const modal = document.getElementById('sellModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    sellInput.focus(); sellInput.select();
}

function closeSellModal() {
    const modal = document.getElementById('sellModal');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    _sellState = {};
}

async function confirmSell() {
    const { tradeId } = _sellState;
    const sellPrice = parseFloat(document.getElementById('sm-sell-price').value);

    if (!sellPrice || sellPrice <= 0) {
        document.getElementById('sm-sell-price').classList.add('border-rose-400');
        return;
    }
    document.getElementById('sm-sell-price').classList.remove('border-rose-400');

    const confirmBtn = document.getElementById('sm-confirm');
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Left Out...';

    try {
        const resp = await fetch(`/api/portfolio/${tradeId}/sell`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sell_price: sellPrice })
        });
        const data = await resp.json();
        if (data.success) {
            closeSellModal();
            showNotif(`Asset leave @ ₹${sellPrice.toFixed(2)}`, 'done');
            loadPortfolio();
        } else {
            showNotif('Error: ' + (data.error || 'Unknown'), 'error');
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Left Out Now';
        }
    } catch (e) {
        showNotif('Error: ' + e.message, 'error');
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Set Left Out Order';
    }
}

function showNotif(msg, type) {
    if (window.showNotification) {
        window.showNotification(msg, type);
    } else {
        const el = document.createElement('div');
        el.style.cssText = `position:fixed;top:1rem;right:1rem;z-index:99999;padding:.7rem 1.2rem;border-radius:8px;font-size:.85rem;font-weight:600;color:#fff;background:${type === 'success' ? '#10b981' : type === 'warning' ? '#f59e0b' : '#ef4444'};box-shadow:0 4px 12px rgba(0,0,0,.15);`;
        el.textContent = msg;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 3500);
    }
}

async function removeTrade(tradeId, btnEl) {
    if (!confirm('Remove this Asset from portfolio?')) return;
    try {
        const resp = await fetch(`/api/portfolio/${tradeId}`, { method: 'DELETE' });
        const data = await resp.json();
        if (data.success) {
            showNotif('Asset removed', 'success');
            loadPortfolio();
        } else {
            showNotif('Error: ' + (data.error || 'Unknown'), 'error');
        }
    } catch (e) {
        showNotif('Error: ' + e.message, 'error');
    }
}

async function closeTrade(tradeId) {
    if (!confirm('Close this Asset?')) return;
    try {
        const resp = await fetch(`/api/portfolio/${tradeId}/close`, { method: 'POST' });
        const data = await resp.json();
        if (data.success) {
            showNotif('Asset closed', 'success');
            loadPortfolio();
        } else {
            showNotif('Error: ' + (data.error || 'Unknown'), 'error');
        }
    } catch (e) {
        showNotif('Error: ' + e.message, 'error');
    }
}

async function archiveTrade(tradeId) {
    if (!confirm('Archive this trade?')) return;
    try {
        const resp = await fetch(`/api/portfolio/${tradeId}/archive`, { method: 'POST' });
        const data = await resp.json();
        if (data.success) {
            showNotif('Trade archived', 'success');
            loadPortfolio();
        } else {
            showNotif('Error: ' + (data.error || 'Unknown'), 'error');
        }
    } catch (e) {
        showNotif('Error: ' + e.message, 'error');
    }
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
    loadPortfolio();

    // Indicator ⓘ button — hover only (no click)
    document.addEventListener('mouseover', (e) => {
        const btn = e.target.closest('.ind-info-btn');
        if (!btn) return;
        const popup = btn.nextElementSibling;
        if (popup) popup.classList.add('show');
    });
    document.addEventListener('mouseout', (e) => {
        const btn = e.target.closest('.ind-info-btn');
        if (!btn) return;
        const popup = btn.nextElementSibling;
        if (popup) popup.classList.remove('show');
    });

    // Close sell modal on backdrop click
    document.getElementById('sellModal').addEventListener('click', function (e) {
        if (e.target === this) closeSellModal();
    });
});

// Export functions to window for inline event handlers
window.renderTable = renderTable;
window.toggleIndPopup = toggleIndPopup;
window.openSellModal = openSellModal;
window.closeSellModal = closeSellModal;
window.confirmSell = confirmSell;
window.updateSellCalc = updateSellCalc;
window.setSellPreset = setSellPreset;
window.removeTrade = removeTrade;
window.closeTrade = closeTrade;
window.archiveTrade = archiveTrade;
