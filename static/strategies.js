/**
 * static/strategies.js - Strategy Lab Frontend Logic
 */

let savedStrategies = [];
let currentStrategyId = null;
let _strategyParams = {};
let _strategyResultData = null;
let TradeStatus = {};

document.addEventListener('DOMContentLoaded', async () => {
    loadPresets();

    // Fetch trade statuses from backend API
    try {
        const statusResp = await fetch('/api/trade-statuses');
        TradeStatus = await statusResp.json();
    } catch (e) {
        console.error("Failed to load TradeStatus:", e);
    }

    document.getElementById('executeBtn').addEventListener('click', executeStrategy);
    document.getElementById('downloadResultsBtn')?.addEventListener('click', downloadStrategyResultsCsv);
    document.getElementById('saveStrategyBtn').addEventListener('click', savePreset);
    document.getElementById('newVariantBtn').addEventListener('click', clearForm);
    document.getElementById('loadPreset').addEventListener('change', (e) => {
        if (e.target.value) loadStrategyToForm(parseInt(e.target.value));
    });

    // Indicator Dropdown
    const toggle = document.getElementById('indicatorToggle');
    const menu = document.getElementById('indicatorMenu');
    if (toggle) {
        toggle.addEventListener('click', (e) => { e.stopPropagation(); menu.classList.toggle('hidden'); });
        document.addEventListener('click', (e) => {
            if (menu && !menu.contains(e.target) && !toggle.contains(e.target)) menu.classList.add('hidden');
        });
    }
    document.querySelectorAll('.ind-checkbox').forEach(cb => cb.addEventListener('change', updateIndicatorText));

});

// ─── Indicator helpers ────────────────────────────────────────────────────────
function updateIndicatorText() {
    const checked = Array.from(document.querySelectorAll('.ind-checkbox:checked')).map(cb => cb.value);
    const total = document.querySelectorAll('.ind-checkbox').length;
    const text = document.getElementById('selectedIndicatorsText');
    if (!text) return;
    if (checked.length === total) text.textContent = 'ALL SELECTED';
    else if (checked.length === 0) text.textContent = 'NONE SELECTED';
    else if (checked.length === 1) text.textContent = checked[0];
    else text.textContent = `${checked.length} SELECTED`;
}
function selectAllIndicators() { document.querySelectorAll('.ind-checkbox').forEach(cb => cb.checked = true); updateIndicatorText(); }
function clearAllIndicators() { document.querySelectorAll('.ind-checkbox').forEach(cb => cb.checked = false); updateIndicatorText(); }
function getSelectedIndicators() {
    const checked = Array.from(document.querySelectorAll('.ind-checkbox:checked')).map(cb => cb.value);
    if (checked.length === document.querySelectorAll('.ind-checkbox').length) return 'ALL';
    return checked.join(',');
}
function setSelectedIndicators(val) {
    if (!val || val === 'ALL') { selectAllIndicators(); return; }
    const list = val.split(',');
    document.querySelectorAll('.ind-checkbox').forEach(cb => { cb.checked = list.includes(cb.value); });
    updateIndicatorText();
}

function getStrategyFilterFields() {
    return {
        min_indicator_count: parseInt(document.getElementById('strategyMinIndicators')?.value || '0', 10) || 0,
        best_indicator_only: !!document.getElementById('strategyBestIndicatorOnly')?.checked,
        exclude_sell_signal: !!document.getElementById('strategySellSignalOnly')?.checked,
    };
}

function setStrategyFilterFields(s) {
    const mi = document.getElementById('strategyMinIndicators');
    const bi = document.getElementById('strategyBestIndicatorOnly');
    const ss = document.getElementById('strategySellSignalOnly');
    if (mi) mi.value = String(s.min_indicator_count ?? 0);
    if (bi) bi.checked = !!s.best_indicator_only;
    if (ss) ss.checked = !!s.exclude_sell_signal;
}

// ─── Presets ──────────────────────────────────────────────────────────────────
async function loadPresets() {
    try {
        const response = await fetch('/api/strategies');
        if (!response.ok) return;
        savedStrategies = await response.json();
        renderTabs();
        renderPresetDropdown();
    } catch (error) { console.error('Failed to load presets:', error); }
}

function renderTabs() {
    const container = document.getElementById('strategyTabs');
    container.innerHTML = '';
    savedStrategies.forEach(s => {
        const tab = document.createElement('button');
        tab.className = `strategy-tab ${s.strategy_id === currentStrategyId ? 'strategy-tab-active' : 'strategy-tab-inactive'}`;
        tab.innerHTML = `<span>${s.name}</span><span class="hover:text-rose-500 cursor-pointer" onclick="deleteStrategy(event,${s.strategy_id})">✕</span>`;
        tab.onclick = () => loadStrategyToForm(s.strategy_id);
        container.appendChild(tab);
    });
}

function renderPresetDropdown() {
    const select = document.getElementById('loadPreset');
    select.innerHTML = '<option value="">— Pick to load —</option>';
    savedStrategies.forEach(s => {
        const opt = document.createElement('option');
        opt.value = s.strategy_id; opt.textContent = s.name;
        select.appendChild(opt);
    });
}

function loadStrategyToForm(id) {
    const s = savedStrategies.find(x => x.strategy_id === id);
    if (!s) return;
    currentStrategyId = id;
    document.getElementById('strategyName').value = s.name;
    document.getElementById('strategyTarget').value = s.target_pct;
    document.getElementById('strategyDays').value = s.holding_days;
    setSelectedIndicators(s.indicator_filter);
    document.getElementById('strategySortHits').value = s.sort_hits;
    document.getElementById('strategyMinSuccess').value = s.min_success_pct;
    document.getElementById('strategyFromDate').value = s.from_date || '';
    document.getElementById('strategyToDate').value = s.to_date || '';
    document.getElementById('strategyPriceMin').value = s.price_min || '';
    document.getElementById('strategyPriceMax').value = s.price_max || '';
    document.getElementById('strategyMinVolume').value = s.min_volume ?? 5000;
    document.getElementById('strategyBudget').value = s.budget || '';
    document.getElementById('strategyDailyPerCompany').value = s.daily_per_company || '';
    setStrategyFilterFields(s);
    renderTabs();
}

function clearForm() {
    currentStrategyId = null;
    document.getElementById('strategyName').value = '';
    document.getElementById('strategyTarget').value = 5;
    document.getElementById('strategyDays').value = 20;
    setSelectedIndicators('ALL');
    document.getElementById('strategyMinSuccess').value = 80;
    document.getElementById('strategyMinVolume').value = 5000;
    document.getElementById('strategyBudget').value = '';
    setStrategyFilterFields({ min_indicator_count: 0, best_indicator_only: false, exclude_sell_signal: false });
    renderTabs();
}

async function savePreset() {
    const name = document.getElementById('strategyName').value;
    if (!name) { alert('Please enter a preset name'); return; }
    const strategy = {
        name, target_pct: parseFloat(document.getElementById('strategyTarget').value),
        holding_days: parseInt(document.getElementById('strategyDays').value),
        must_have_indicator: 'Any', indicator_filter: getSelectedIndicators(),
        sort_hits: document.getElementById('strategySortHits').value,
        min_success_pct: parseFloat(document.getElementById('strategyMinSuccess').value),
        from_date: document.getElementById('strategyFromDate').value || null,
        to_date: document.getElementById('strategyToDate').value || null,
        price_min: parseFloat(document.getElementById('strategyPriceMin').value) || null,
        price_max: parseFloat(document.getElementById('strategyPriceMax').value) || null,
        min_volume: Math.max(0, parseFloat(document.getElementById('strategyMinVolume')?.value || '0') || 0),
        budget: parseFloat(document.getElementById('strategyBudget').value) || null,
        daily_per_company: parseFloat(document.getElementById('strategyDailyPerCompany').value) || null,
        ...getStrategyFilterFields()
    };
    try {
        const response = await fetch('/api/strategies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(strategy) });
        if (response.ok) { const res = await response.json(); currentStrategyId = res.strategy_id; await loadPresets(); alert('Strategy saved successfully'); }
    } catch (error) { console.error('Failed to save strategy:', error); }
}

async function deleteStrategy(e, id) {
    e.stopPropagation();
    if (!confirm('Are you sure you want to delete this strategy?')) return;
    try {
        const response = await fetch(`/api/strategies/${id}`, { method: 'DELETE' });
        if (response.ok) { if (currentStrategyId === id) clearForm(); await loadPresets(); }
    } catch (error) { console.error('Failed to delete strategy:', error); }
}

// ─── Execute ──────────────────────────────────────────────────────────────────
async function executeStrategy() {
    if (Object.keys(TradeStatus).length === 0) {
        try {
            const statusResp = await fetch('/api/trade-statuses');
            TradeStatus = await statusResp.json();
        } catch (e) {
            console.error("Failed to load TradeStatus:", e);
        }
    }

    const btn = document.getElementById('executeBtn');
    const icon = document.getElementById('executeIcon');
    const text = document.getElementById('executeText');

    // Validation
    const target = parseFloat(document.getElementById('strategyTarget').value);
    const days = parseInt(document.getElementById('strategyDays').value);
    const budget = parseFloat(document.getElementById('strategyBudget').value);
    const fromDate = document.getElementById('strategyFromDate').value;
    const toDate = document.getElementById('strategyToDate').value;
    const minSuccess = parseFloat(document.getElementById('strategyMinSuccess').value);

    if (!target || target <= 0) { alert('Please enter a valid Target %'); return; }
    if (!days || days <= 0) { alert('Please enter valid Hold Days'); return; }
    if (!minSuccess || minSuccess < 0) { alert('Please enter a valid Min Success %'); return; }
    if (!fromDate) { alert('Please select a From Date'); return; }
    if (!toDate) { alert('Please select a To Date'); return; }
    if (!budget || budget <= 0) { alert('Please enter Total Investment ₹ amount'); document.getElementById('strategyBudget').focus(); return; }

    btn.disabled = true; icon.innerHTML = '⌛'; text.textContent = 'Executing...';

    // Hide old results immediately so the user isn't confused while waiting
    const container = document.getElementById('resultsContainer');
    if (container) container.classList.add('hidden');

    const strategy = {
        strategy_id: currentStrategyId || null,  // pass saved strategy id for execution tracking
        name: document.getElementById('strategyName').value || 'Temporary',
        target_pct: parseFloat(document.getElementById('strategyTarget').value),
        holding_days: parseInt(document.getElementById('strategyDays').value),
        must_have_indicator: 'Any', indicator_filter: getSelectedIndicators(),
        sort_hits: document.getElementById('strategySortHits').value,
        min_success_pct: parseFloat(document.getElementById('strategyMinSuccess').value),
        from_date: document.getElementById('strategyFromDate').value || null,
        to_date: document.getElementById('strategyToDate').value || null,
        price_min: parseFloat(document.getElementById('strategyPriceMin').value) || null,
        price_max: parseFloat(document.getElementById('strategyPriceMax').value) || null,
        min_volume: Math.max(0, parseFloat(document.getElementById('strategyMinVolume')?.value || '0') || 0),
        budget: parseFloat(document.getElementById('strategyBudget').value) || null,
        daily_per_company: parseFloat(document.getElementById('strategyDailyPerCompany').value) || null,
        ...getStrategyFilterFields()
    };

    try {
        const response = await fetch('/api/strategies/execute', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(strategy)
        });

        const res = await response.json();
        if (response.ok) renderResults(res, strategy);
        else alert('Execution failed: ' + (res.error || 'Unknown error'));
    } catch (error) {
        if (error.name === 'AbortError') {
            alert('Request timed out. The date range may be too large. Try a shorter range or wait for the cache to warm up.');
        } else {
            console.error('Execution error:', error);
            alert('Network error: ' + error.message);
        }
    } finally {
        btn.disabled = false; icon.innerHTML = '⚡'; text.textContent = 'Execute Strategy';
    }
}

// ─── Render Results ───────────────────────────────────────────────────────────
function renderResults(data, strategy) {
    const container = document.getElementById('resultsContainer');
    const body = document.getElementById('resultsBody');
    const dateLabel = document.getElementById('resultsDate');
    const badge = document.getElementById('totalHitsBadge');
    const downloadBtn = document.getElementById('downloadResultsBtn');

    container.classList.remove('hidden');
    body.innerHTML = '';
    dateLabel.textContent = `Signal Date: ${data.latest_date || '—'}`;
    badge.textContent = `${data.total} Results Found`;
    _strategyParams = strategy;
    _strategyResultData = data;
    if (downloadBtn) downloadBtn.classList.toggle('hidden', !data.results || data.results.length === 0);

    if (!data.results || data.results.length === 0) {
        body.innerHTML = '<tr><td colspan="14" class="text-center py-8 text-slate-400 font-bold uppercase tracking-widest text-xs">No signals found matching your criteria</td></tr>';
        return;
    }

    const fmt = (n) => n != null
        ? '₹' + parseFloat(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : '—';
    const fmtPl = (n) => {
        if (n == null) return '<span class="text-slate-400">—</span>';
        const v = parseFloat(n);
        const cls = v > 0 ? 'text-emerald-600' : v < 0 ? 'text-rose-500' : 'text-slate-500';
        return `<span class="${cls} font-black">${v >= 0 ? '+' : ''}${fmt(v)}</span>`;
    };
    const statusBadge = (s) => {
        // s is always an integer (from API). Convert to string key for lookup.
        const key = String(s);
        const map = {
            '1': 'bg-violet-50 text-violet-600 border-violet-100',
            '2': 'bg-cyan-50 text-cyan-600 border-cyan-100',
            '3': 'bg-blue-50 text-blue-600 border-blue-100',
            '4': 'bg-emerald-50 text-emerald-600 border-emerald-100',
            '5': 'bg-purple-50 text-purple-600 border-purple-100',
            '6': 'bg-slate-50 text-slate-500 border-slate-200',
            '7': 'bg-gray-50 text-gray-400 border-gray-200',
            '8': 'bg-gray-50 text-gray-500 border-gray-200',
            '9': 'bg-amber-50 text-amber-600 border-amber-100',
        };
        const cls = map[key] || 'bg-slate-50 text-slate-400 border-slate-100';
        const displayName = Object.keys(TradeStatus).find(k => TradeStatus[k] === s)?.replace(/_/g, ' ') || '—';
        return `<span class="px-1.5 py-0.5 rounded text-[8px] font-black uppercase border ${cls}">${displayName}</span>`;
    };

    const totalFund = data.budget || strategy.budget || 0;
    const finalBalance = data.final_balance != null ? data.final_balance : totalFund;
    const realisedPl = data.realised_pl != null ? data.realised_pl : 0;
    const unrealisedPl = data.unrealised_pl != null ? data.unrealised_pl : 0;
    const totalPl = data.total_pl != null ? data.total_pl : (realisedPl + unrealisedPl);
    const deployed = data.deployed != null ? data.deployed : (totalFund - finalBalance);

    const summaryRow = document.createElement('tr');
    summaryRow.style.cssText = 'background:#0f172a !important;';
    summaryRow.innerHTML = `
        <td colspan="14" style="padding:10px 16px; background:#0f172a;">
            <div style="display:flex;flex-wrap:wrap;gap:20px;font-size:10px;font-weight:900;text-transform:uppercase;letter-spacing:0.08em;color:#94a3b8;">
                <span>Total Fund: <span style="color:#00d09c;">${fmt(totalFund)}</span></span>
                <span>Available: <span style="color:#f8fafc;">${fmt(finalBalance)}</span></span>
                <span>Deployed: <span style="color:#f59e0b;">${fmt(deployed > 0 ? deployed : 0)}</span></span>
                <span style="border-left:1px solid #334155;padding-left:20px;">
                    Realised Average: <span style="color:${realisedPl >= 0 ? '#10b981' : '#ef4444'};">${realisedPl >= 0 ? '+' : ''}${fmt(realisedPl)}</span>
                </span>
                <span>
                    Unrealised Average: <span style="color:${unrealisedPl >= 0 ? '#10b981' : '#ef4444'};">${unrealisedPl >= 0 ? '+' : ''}${fmt(unrealisedPl)}</span>
                </span>
                <span style="border-left:1px solid #334155;padding-left:20px;">
                    Total Average: <span style="color:${totalPl >= 0 ? '#10b981' : '#ef4444'};font-size:11px;">${totalPl >= 0 ? '+' : ''}${fmt(totalPl)}</span>
                </span>
            </div>
        </td>`;
    body.appendChild(summaryRow);

    let prevDate = null;
    data.results.forEach((r, i) => {
        const isNewDate = r.signal_date !== prevDate;
        prevDate = r.signal_date;

        if (isNewDate && i > 0) {
            const sep = document.createElement('tr');
            sep.innerHTML = '<td colspan="14" class="py-0.5 bg-slate-50 border-t border-slate-100"></td>';
            body.appendChild(sep);
        }

        const tr = document.createElement('tr');
        tr.className = 'group transition-colors';
        tr.style.cssText = 'background:#ffffff;';

        const displayIndicator = (ind) => {
            const s = String(ind || '').trim();
            return (s === 'Short' || s === 'Long' || s === 'Standard') ? `MACD_${s}` : s;
        };

        const indBadges = (r.all_indicators || [{ ind: r.display, is_best: false }])
            .map(m => {
                const cls = m.is_best
                    ? 'px-1.5 py-0.5 bg-emerald-500 rounded text-[9px] font-bold text-white border border-emerald-600'
                    : 'px-1.5 py-0.5 bg-slate-100 rounded text-[9px] font-bold text-slate-600 border border-slate-200';
                return `<span class="${cls}">${displayIndicator(m.ind)}</span>`;
            })
            .join('');

        const dateCell = isNewDate
            ? `<td class="font-bold text-slate-700 text-[10px] whitespace-nowrap">${r.signal_date || '—'}</td>`
            : `<td class="text-slate-300 text-[10px] text-center">↳</td>`;

        tr.innerHTML = `
            <td class="font-black text-slate-400 text-[10px]">#${i + 1}</td>
            ${dateCell}
            <td>
                <div class="flex flex-col leading-tight">
                    <span class="font-black text-slate-900 text-[11px]">${r.symbol.replace('NSE:', '')}</span>
                    <span class="text-[9px] text-slate-400">${r.hits}/${r.total_signals} hits</span>
                </div>
            </td>
            <td><div class="flex flex-wrap gap-1">${indBadges}</div></td>
            <td class="text-right font-black text-slate-800 text-[11px] font-mono">${fmt(r.entry_price)}</td>
            <td class="text-center font-black text-emerald-700 text-[11px]">${r.shares || 0}</td>
            <td class="text-right font-bold text-slate-700 text-[11px] font-mono">${fmt(r.invested)}</td>
            <td class="text-right font-bold text-slate-500 text-[11px] font-mono">${fmt(r.exit_price)}</td>
            <td class="text-right text-[11px] font-mono">${fmtPl(r.return_amt)}</td>
            <td class="text-right text-[11px] font-mono">${fmtPl(r.pl_amt)}</td>
            <td class="text-center text-[10px] text-slate-500 whitespace-nowrap">${r.exit_date || '—'}</td>
            <td class="text-center text-[10px] font-bold text-slate-500">${r.days_held != null ? r.days_held : '—'}</td>
            <td class="text-right font-black text-slate-800 text-[11px] font-mono">${fmt(r.balance_after)}</td>
            <td class="text-right">
                <div class="flex items-center justify-end gap-1">
                    ${statusBadge(r.status)}
                    <a href="/performance-detail?symbol=${encodeURIComponent(r.symbol)}&indicator=${encodeURIComponent(r.display)}&target=${strategy.target_pct}&days=${strategy.holding_days}&to_date=${strategy.to_date || ''}"                    
                       target="_blank"
                       class="inline-flex items-center justify-center w-6 h-6 bg-slate-100 text-slate-500 rounded hover:bg-primary hover:text-white transition-all">
                        <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                    </a>
                </div>
            </td>`;
        body.appendChild(tr);
    });
}

function csvCell(value) {
    if (value === null || value === undefined) return '';
    const text = String(value).replace(/\r?\n/g, ' ');
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function strategyDisplayIndicator(ind) {
    const s = String(ind || '').trim();
    return (s === 'Short' || s === 'Long' || s === 'Standard') ? `MACD_${s}` : s;
}

function yesNo(value) {
    return value ? 'Yes' : 'No';
}

function downloadStrategyResultsCsv() {
    const data = _strategyResultData;
    const strategy = _strategyParams || {};
    const rows = data?.results || [];
    if (!rows.length) return;

    const headers = [
        'No', 'Signal Date', 'Asset', 'Indicators', 'Status',
        'Entry Price', 'Shares', 'Invested', 'Exit Price', 'Return Rs',
        'Average Rs', 'Exit Date', 'Days Held', 'Balance After',
        'Hits', 'Total Signals', 'Success Rate %'
    ];

    const totalFund = data.budget ?? strategy.budget ?? '';
    const finalBalance = data.final_balance ?? '';
    const realisedPl = data.realised_pl ?? 0;
    const unrealisedPl = data.unrealised_pl ?? 0;
    const totalPl = data.total_pl ?? (parseFloat(realisedPl || 0) + parseFloat(unrealisedPl || 0));
    const deployed = data.deployed ?? (totalFund !== '' && finalBalance !== '' ? parseFloat(totalFund) - parseFloat(finalBalance) : '');

    const csvRows = [
        ['Strategy Settings'],
        ['Preset Name', strategy.name || 'Temporary'],
        ['Min Success %', strategy.min_success_pct ?? ''],
        ['Target %', strategy.target_pct ?? ''],
        ['Hold Days', strategy.holding_days ?? ''],
        ['Indicator Strategy', strategy.indicator_filter || 'ALL'],
        ['Sort Hits', strategy.sort_hits || ''],
        ['From Date', strategy.from_date || ''],
        ['To Date', strategy.to_date || ''],
        ['Min Indicators', strategy.min_indicator_count ?? 0],
        ['Best Indicator Only', yesNo(strategy.best_indicator_only)],
        ['Signal Filter', yesNo(strategy.exclude_sell_signal)],
        ['Price Min', strategy.price_min ?? ''],
        ['Price Max', strategy.price_max ?? ''],
        ['Min Volume', strategy.min_volume ?? 5000],
        ['Total Investment', strategy.budget ?? ''],
        ['Daily Per Company', strategy.daily_per_company ?? ''],
        [],
        ['Execution Summary'],
        ['Signal Date', data.latest_date || ''],
        ['Results Found', data.total ?? rows.length],
        ['Total Fund', totalFund],
        ['Available Balance', finalBalance],
        ['Deployed', deployed],
        ['Realised Average', realisedPl],
        ['Unrealised Average', unrealisedPl],
        ['Total Average', totalPl],
        [],
        ['Execution Rows'],
        headers
    ];

    rows.forEach((r, index) => {
        const indicators = (r.all_indicators || [])
            .map(m => strategyDisplayIndicator(m.ind))
            .filter(Boolean)
            .join(' | ') || r.display || r.indicator || '';

        csvRows.push([
            index + 1,
            r.signal_date || '',
            (r.symbol || '').replace(/^NSE:/i, ''),
            indicators,
            r.status || '',
            r.entry_price ?? '',
            r.shares ?? '',
            r.invested ?? '',
            r.exit_price ?? '',
            r.return_amt ?? '',
            r.pl_amt ?? '',
            r.exit_date || '',
            r.days_held ?? '',
            r.balance_after ?? '',
            r.hits ?? '',
            r.total_signals ?? '',
            r.success_rate ?? ''
        ]);
    });

    const csv = '\ufeff' + csvRows.map(row => row.map(csvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const from = strategy.from_date || 'from';
    const to = strategy.to_date || 'to';
    a.href = url;
    a.download = `strategy-results-${from}-${to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}
