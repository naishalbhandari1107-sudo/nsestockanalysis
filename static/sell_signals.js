// SELL SCANNER - Optimized for Drop Probability Analysis
let allScanResults = [];
let currentScanPage = 1;
let SCAN_ITEMS_PER_PAGE = 50;
let currentSearchTerm = '';
let minSuccessFilter = 0;
let currentSortBy = 'success';
let currentSortDir = 'desc';
let minSignalCount = 0;
let priceRangeFilter = 'all';
let scanTimerInterval = null;
let scanTimerStartMs = null;

function startScanTimer() {
    const timerEl = document.getElementById('scanProgressTimer');
    if (!timerEl) return;
    stopScanTimer();
    scanTimerStartMs = performance.now();
    timerEl.textContent = 'Elapsed: 00:00';
    scanTimerInterval = setInterval(() => {
        const elapsedMs = performance.now() - scanTimerStartMs;
        const totalSec = Math.floor(elapsedMs / 1000);
        const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
        const ss = String(totalSec % 60).padStart(2, '0');
        timerEl.textContent = `Elapsed: ${mm}:${ss}`;
    }, 250);
}

function stopScanTimer() {
    if (scanTimerInterval) {
        clearInterval(scanTimerInterval);
        scanTimerInterval = null;
    }
    scanTimerStartMs = null;
}

async function runSellScan() {
    const target = document.getElementById('scannerTarget').value;
    const days = document.getElementById('holdingDays').value;
    const fromDate = document.getElementById('scannerFromDate')?.value || '';
    const toDate = document.getElementById('scannerToDate')?.value || '';
    
    // Get selected indicators
    const allCheckboxes = document.querySelectorAll('.ind-pill input');
    const checkedCheckboxes = document.querySelectorAll('.ind-pill input:checked');
    const selectedInds = Array.from(checkedCheckboxes).map(i => i.value);
    
    // If all are checked or none are checked -> "ALL"
    const indicatorParam = (selectedInds.length === 0 || selectedInds.length === allCheckboxes.length) ? "ALL" : selectedInds.join(',');

    const loading = document.getElementById('scannerLoading');
    const resultsDiv = document.getElementById('scannerResults');
    
    loading.style.display = 'flex';
    resultsDiv.style.display = 'none';
    startScanTimer();
    
    try {
        let url = `/api/sell-scan?target=${target}&days=${days}&indicator=${indicatorParam}&mode=event`;
        if (fromDate) url += `&from_date=${fromDate}`;
        if (toDate) url += `&to_date=${toDate}`;
        
        const response = await fetch(url);
        const data = await response.json();
        
        if (data.error) {
            alert("Error: " + data.error);
            loading.style.display = 'none';
            stopScanTimer();
            return;
        }
        
        allScanResults = data.results || [];
        currentScanPage = 1;
        displayScanResults();
        
        loading.style.display = 'none';
        stopScanTimer();
        resultsDiv.style.display = 'block';
    } catch (e) {
        console.error(e);
        alert("Failed to fetch sell signals.");
        loading.style.display = 'none';
        stopScanTimer();
    }
}

function displayScanResults() {
    const tbody = document.getElementById('resultsTableBody');
    tbody.innerHTML = '';
    
    const selectedInds = Array.from(document.querySelectorAll('.ind-pill input:checked')).map(i => i.value);
    const allIndsCount = document.querySelectorAll('.ind-pill input').length;
    const isAllSelected = selectedInds.length === 0 || selectedInds.length === allIndsCount;

    let filtered = allScanResults.filter(r => {
        const matchesSearch = r.symbol.toLowerCase().includes(currentSearchTerm.toLowerCase());
        const matchesSuccess = r.success_rate >= minSuccessFilter;
        const matchesSignalCount = (r.indicators || []).length >= minSignalCount;
        
        // Price Filter
        let matchesPrice = true;
        const p = r.price || 0;
        if (priceRangeFilter === 'lt50') matchesPrice = p < 50;
        else if (priceRangeFilter === '50to100') matchesPrice = p >= 50 && p <= 100;
        else if (priceRangeFilter === '100to500') matchesPrice = p >= 100 && p <= 500;
        else if (priceRangeFilter === '500to1000') matchesPrice = p >= 500 && p <= 1000;
        else if (priceRangeFilter === 'gt1000') matchesPrice = p > 1000;

        // Indicator filtering (if not ALL)
        let matchesIndicator = true;
        if (!isAllSelected) {
            matchesIndicator = (r.indicators || []).some(ind => selectedInds.includes(ind.indicator));
        }
        
        return matchesSearch && matchesSuccess && matchesIndicator && matchesSignalCount && matchesPrice;
    });

    // Group same symbols together like Performance Matrix (without extra rows).
    // We keep sort intent by ordering groups based on the selected metric.
    filtered = groupBySymbolKeepSort(filtered);

    // Update Badges
    const totalHits = filtered.reduce((acc, r) => acc + r.profit_signals, 0);
    const totalSold = filtered.reduce((acc, r) => acc + r.sold_out_trades, 0);
    const totalOpen = filtered.reduce((acc, r) => acc + r.open_trades, 0);
    const totalNT = filtered.reduce((acc, r) => acc + r.not_traded_signals, 0);
    
    // Sum P/L
    const totalCompleted = filtered.reduce((acc, r) => acc + r.completed_trades, 0);
    const sumPL = filtered.reduce((acc, r) => acc + (r.total_pl || 0), 0);
    const avgPL = totalCompleted > 0 ? sumPL / totalCompleted : 0;

    document.getElementById('rb-total').textContent = filtered.length;
    document.getElementById('rb-profit').textContent = totalHits;
    document.getElementById('rb-sold').textContent = totalSold;
    document.getElementById('rb-open').textContent = totalOpen;
    document.getElementById('rb-nt').textContent = totalNT;
    
    const plBadge = document.getElementById('rb-pl-badge');
    const plEl = document.getElementById('rb-pl');
    if (plEl) {
        plEl.textContent = (avgPL >= 0 ? '+' : '') + avgPL.toFixed(2) + '%';
        if (plBadge) {
            plBadge.className = avgPL >= 0 ? 
                "bg-emerald-50 text-emerald-600 px-2 py-1 rounded-md text-[9px] font-black uppercase border border-emerald-100 whitespace-nowrap" : 
                "bg-rose-50 text-rose-600 px-2 py-1 rounded-md text-[9px] font-black uppercase border border-rose-100 whitespace-nowrap";
        }
    }

    // Apply Sorting: handled inside groupBySymbolKeepSort()

    // Pagination
    const totalItems = filtered.length;
    const totalPages = Math.ceil(totalItems / SCAN_ITEMS_PER_PAGE);
    if (currentScanPage > totalPages) currentScanPage = Math.max(1, totalPages);
    
    const startIdx = (currentScanPage - 1) * SCAN_ITEMS_PER_PAGE;
    const paginated = filtered.slice(startIdx, startIdx + SCAN_ITEMS_PER_PAGE);

    renderPagination(totalItems, totalPages);

    let prevSymbol = null;
    paginated.forEach((r, idx) => {
        const globalIdx = startIdx + idx;

        const tr = document.createElement('tr');
        tr.className = 'hover:bg-slate-50/50 transition-colors border-b border-slate-50';
        
        const successClass = r.success_rate >= 70 ? 'text-emerald-600 font-black' : (r.success_rate >= 50 ? 'text-amber-600 font-bold' : 'text-slate-400');

        // Logic for Detail Link
        const target = document.getElementById('scannerTarget').value;
        const days = document.getElementById('holdingDays').value;
        const toDateVal = document.getElementById('scannerToDate')?.value || '';
        const indsParam = r.indicators && r.indicators.length > 0 ? r.indicators.map(i => i.indicator).join(',') : 'ALL';
        let detailUrl = `/sell-detail?symbol=${encodeURIComponent(r.symbol)}&target=${target}&days=${days}&indicator=${encodeURIComponent(indsParam)}`;
        if (toDateVal) detailUrl += `&to_date=${toDateVal}`;

        const cleanSymbol = r.symbol.replace('NSE:', '');
        const showCompany = r.symbol !== prevSymbol;
        prevSymbol = r.symbol;

        tr.innerHTML = `
            <td class="py-2 px-4 text-xs font-bold text-slate-300">#${globalIdx + 1}</td>
            <td class="py-2 px-3">
                ${
                    showCompany
                        ? `<div class="flex items-center gap-2">
                            <span class="text-xs font-black text-slate-900 cursor-pointer hover:text-rose-600 transition-colors uppercase" onclick="window.open('${detailUrl}', '_blank')">${cleanSymbol}</span>
                            <span class="text-[10px] font-bold text-emerald-500 bg-emerald-50 px-1 rounded">₹${(r.price || 0).toLocaleString()}</span>
                        </div>`
                        : `<span class="text-[10px] font-bold text-slate-300">—</span>`
                }
            </td>
            <td class="py-2 px-3">
                <div class="flex flex-wrap gap-1">
                    ${(r.indicators || []).filter(i => isAllSelected || selectedInds.includes(i.indicator)).slice(0, 3).map(i => `<span class="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded text-[9px] font-bold uppercase">${i.display}</span>`).join('')}
                    ${(r.indicators || []).filter(i => isAllSelected || selectedInds.includes(i.indicator)).length > 3 ? `<span class="text-[9px] font-bold text-slate-400">+${(r.indicators || []).filter(i => isAllSelected || selectedInds.includes(i.indicator)).length - 3}</span>` : ''}
                </div>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="text-xs font-black text-slate-700">${r.total_signals}</span>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="text-xs font-black text-emerald-600">${r.profit_signals}</span>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="text-xs font-black text-amber-600">${r.sold_out_trades}</span>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="text-xs font-black text-blue-600">${r.open_trades}</span>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="text-xs font-black text-rose-500">${r.not_traded_signals}</span>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="${successClass} text-xs font-black">${r.success_rate.toFixed(1)}%</span>
            </td>
            <td class="py-2 px-3 text-center">
                <span class="text-xs font-black ${(r.completed_trades > 0 ? r.total_pl / r.completed_trades : 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'}">
                    ${r.completed_trades > 0 ? ((r.total_pl / r.completed_trades) >= 0 ? '+' : '') + (r.total_pl / r.completed_trades).toFixed(2) + '%' : '0.00%'}
                </span>
            </td>
            <td class="py-2 px-4 text-right">
                <button onclick="window.open('${detailUrl}', '_blank')" class="px-4 py-1.5 bg-rose-600 text-black rounded-lg text-[10px] font-black hover:bg-rose-700 transition-all uppercase tracking-widest shadow-sm">View</button>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

function groupBySymbolKeepSort(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return rows || [];

    const bySym = new Map();
    for (const r of rows) {
        const sym = r.symbol || '';
        if (!bySym.has(sym)) bySym.set(sym, []);
        bySym.get(sym).push(r);
    }

    // Sort within symbol: latest signal date first
    for (const groupRows of bySym.values()) {
        groupRows.sort((a, b) => (b.signal_date || '').localeCompare(a.signal_date || ''));
    }

    // Build groups with score for ordering
    const groups = Array.from(bySym.entries()).map(([sym, groupRows]) => {
        let score;
        if (currentSortBy === 'success') {
            const vals = groupRows.map(r => Number(r.success_rate || 0));
            score = currentSortDir === 'asc' ? Math.min(...vals) : Math.max(...vals);
        } else if (currentSortBy === 'profit') {
            const vals = groupRows.map(r => Number(r.profit_signals || 0));
            score = currentSortDir === 'asc' ? Math.min(...vals) : Math.max(...vals);
        } else {
            score = groupRows[0]?.signal_date || '';
        }
        return { sym, groupRows, score };
    });

    if (currentSortBy === 'success' || currentSortBy === 'profit') {
        const dir = currentSortDir === 'asc' ? 1 : -1;
        groups.sort((a, b) => {
            if (a.score === b.score) return a.sym.localeCompare(b.sym);
            return (a.score > b.score ? 1 : -1) * dir;
        });
    } else {
        // Default: latest groups first
        groups.sort((a, b) => {
            const ad = a.score || '';
            const bd = b.score || '';
            if (ad === bd) return a.sym.localeCompare(b.sym);
            return bd.localeCompare(ad);
        });
    }

    // Flatten
    const out = [];
    for (const g of groups) out.push(...g.groupRows);
    return out;
}

function renderPagination(totalItems, totalPages) {
    const info = document.getElementById('paginationInfo');
    const buttons = document.getElementById('paginationButtons');
    const bottomButtons = document.getElementById('paginationBottomButtons');
    
    if (!info || !buttons) return;

    const start = totalItems === 0 ? 0 : (currentScanPage - 1) * SCAN_ITEMS_PER_PAGE + 1;
    const end = Math.min(totalItems, currentScanPage * SCAN_ITEMS_PER_PAGE);
    info.textContent = `Showing ${start}-${end} of ${totalItems} Signals`;

    const createButtons = () => {
        let html = '';
        html += `<button onclick="handlePageChange(1)" ${currentScanPage === 1 ? 'disabled' : ''} class="px-2 py-1 bg-slate-100 hover:bg-slate-200 disabled:opacity-30 rounded text-[9px] font-black uppercase transition-all">First</button>`;
        html += `<button onclick="handlePageChange(${currentScanPage - 1})" ${currentScanPage === 1 ? 'disabled' : ''} class="px-2 py-1 bg-slate-100 hover:bg-slate-200 disabled:opacity-30 rounded text-[9px] font-black uppercase transition-all">Prev</button>`;
        
        let startPage = Math.max(1, currentScanPage - 2);
        let endPage = Math.min(totalPages, startPage + 4);
        if (endPage === totalPages) startPage = Math.max(1, endPage - 4);

        for (let i = startPage; i <= endPage; i++) {
            html += `<button onclick="handlePageChange(${i})" class="w-6 h-6 flex items-center justify-center rounded text-[10px] font-black transition-all ${i === currentScanPage ? 'bg-rose-600 text-black' : 'bg-slate-50 text-slate-500 hover:bg-slate-100'}">${i}</button>`;
        }

        html += `<button onclick="handlePageChange(${currentScanPage + 1})" ${currentScanPage === totalPages || totalPages === 0 ? 'disabled' : ''} class="px-2 py-1 bg-slate-100 hover:bg-slate-200 disabled:opacity-30 rounded text-[9px] font-black uppercase transition-all">Next</button>`;
        html += `<button onclick="handlePageChange(${totalPages})" ${currentScanPage === totalPages || totalPages === 0 ? 'disabled' : ''} class="px-2 py-1 bg-slate-100 hover:bg-slate-200 disabled:opacity-30 rounded text-[9px] font-black uppercase transition-all">Last</button>`;
        return html;
    };

    const btnHtml = createButtons();
    buttons.innerHTML = btnHtml;
    if (bottomButtons) bottomButtons.innerHTML = btnHtml;
}

function handlePageChange(newPage) {
    currentScanPage = newPage;
    displayScanResults();
    window.scrollTo({ top: 300, behavior: 'smooth' });
}

function handleDropdownSort(type, val) {
    if (!val) return;
    currentSortBy = type;
    currentSortDir = val;
    currentScanPage = 1;
    displayScanResults();
}

function handleSignalCountFilter(val) {
    minSignalCount = parseInt(val) || 0;
    currentScanPage = 1;
    displayScanResults();
}

function applyPerfPriceFilter(val) {
    priceRangeFilter = val;
    currentScanPage = 1;
    displayScanResults();
}

// Indicator Multiselect Logic
const ALL_INDICATOR_GROUPS = [
    {group: 'Moving Averages', items: ['SMA5', 'SMA10', 'SMA20', 'SMA50', 'SMA100', 'SMA200']},
    {group: 'Oscillators',     items: ['RSI7', 'RSI14', 'RSI21', 'RSI50', 'RSI80']},
    {group: 'Volatility (Upper)', items: ['BB10_Upper', 'BB20_Upper', 'BB50_Upper', 'BB100_Upper']},
    {group: 'Volatility (Middle)', items: ['BB10_Middle', 'BB20_Middle', 'BB50_Middle', 'BB100_Middle']},
    {group: 'Volatility (Lower)', items: ['BB10_Lower', 'BB20_Lower', 'BB50_Lower', 'BB100_Lower']},
    {group: 'MACD',            items: ['Short', 'Long', 'Standard']},
    {group: 'Stochastics',     items: ['STOCH5', 'STOCH9', 'STOCH14', 'STOCH21', 'STOCH50']}
];

function updateTriggerLabel() {
    const allPills  = document.querySelectorAll('.ind-pill input');
    const checked   = document.querySelectorAll('.ind-pill input:checked');
    const triggerEl = document.getElementById('indicatorTriggerText');
    if (!triggerEl) return;
    if (checked.length === 0)              triggerEl.textContent = 'None Selected';
    else if (checked.length === allPills.length) triggerEl.textContent = 'All Selected';
    else                                   triggerEl.textContent = `${checked.length} Selected`;
}

function initIndicatorSelect() {
    const trigger  = document.getElementById('indicatorTrigger');
    const dropdown = document.getElementById('indicatorDropdown');
    const list     = document.getElementById('indicatorsList');
    if (!trigger || !dropdown || !list) return;

    let html = '';
    ALL_INDICATOR_GROUPS.forEach(g => {
        html += `<div class="space-y-1 mt-2">
            <p class="text-[8px] font-black text-slate-400 uppercase tracking-widest">${g.group}</p>
            <div class="flex flex-wrap gap-1.5">
                ${g.items.map(i => `
                    <label class="ind-pill flex items-center gap-1 cursor-pointer">
                        <input type="checkbox" value="${i}" checked class="hidden peer">
                        <span class="px-2 py-1 bg-slate-50 border border-slate-200 rounded-md text-[9px] font-bold text-slate-500 peer-checked:bg-rose-50 peer-checked:border-rose-200 peer-checked:text-rose-600 transition-all">${i}</span>
                    </label>
                `).join('')}
            </div>
        </div>`;
    });
    list.innerHTML = html;

    list.querySelectorAll('.ind-pill input').forEach(cb => {
        cb.addEventListener('change', () => {
            updateTriggerLabel();
            if (allScanResults.length > 0) displayScanResults();
        });
    });
    updateTriggerLabel();

    trigger.onclick = (e) => {
        e.stopPropagation();
        const isOpen = dropdown.style.display !== 'none';
        dropdown.style.display = isOpen ? 'none' : 'block';
    };

    document.addEventListener('click', (e) => {
        if (!dropdown.contains(e.target) && e.target !== trigger && !trigger.contains(e.target)) {
            dropdown.style.display = 'none';
        }
    });
}

function selectAllIndicators() {
    document.querySelectorAll('.ind-pill input').forEach(i => i.checked = true);
    updateTriggerLabel();
    if (allScanResults.length > 0) displayScanResults();
}

function clearAllIndicators() {
    document.querySelectorAll('.ind-pill input').forEach(i => i.checked = false);
    updateTriggerLabel();
    if (allScanResults.length > 0) displayScanResults();
}

document.addEventListener('DOMContentLoaded', () => {
    initIndicatorSelect();
    document.getElementById('scanBtn').onclick = runSellScan;
    document.getElementById('scannerSearch').oninput = (e) => {
        currentSearchTerm = e.target.value;
        currentScanPage = 1;
        displayScanResults();
        const clearBtn = document.getElementById('clearScannerSearch');
        if (clearBtn) clearBtn.classList.toggle('hidden', !currentSearchTerm);
    };

    const clearSearchBtn = document.getElementById('clearScannerSearch');
    if (clearSearchBtn) {
        clearSearchBtn.onclick = () => {
            const searchInput = document.getElementById('scannerSearch');
            searchInput.value = '';
            currentSearchTerm = '';
            currentScanPage = 1;
            displayScanResults();
            clearSearchBtn.classList.add('hidden');
        };
    }
    
    const today = new Date();
    document.getElementById('scannerToDate').valueAsDate = today;

    const fromDateEl = document.getElementById('scannerFromDate');
    fetch('/api/summary')
        .then(r => r.json())
        .then(data => {
            if (data && data.date) {
                fromDateEl.value = data.date;
            } else {
                const fallback = new Date();
                fallback.setDate(fallback.getDate() - 1);
                fromDateEl.valueAsDate = fallback;
            }
            runSellScan();
        })
        .catch(() => {
            const fallback = new Date();
            fallback.setDate(fallback.getDate() - 1);
            fromDateEl.valueAsDate = fallback;
            runSellScan();
        });

    document.getElementById('minSuccessFilter').oninput = (e) => {
        minSuccessFilter = parseFloat(e.target.value) || 0;
        currentScanPage = 1;
        displayScanResults();
    };
});
