// FAST SCANNER - Loads all results at once with caching
let allScanResults = [];
let currentScanPage = 1;
let SCAN_ITEMS_PER_PAGE = 100; // Default 100 per page
let currentScanParams = {};
let isGroupedView = false;
let currentSearchTerm = '';
let currentSortBy = 'success'; // Default to highest success rate
let currentSortDir = 'desc'; // Default direction
let displayRenderGen = 0; // Incremented each render; enrichment callbacks check this to avoid stale updates
let minSuccessFilter = 0; // Min success % filter (0 = no filter)
let isInitialLoad = true; // Flag to prevent auto-scroll on initial page load

    // GLOBALLY ACCESSIBLE FUNCTIONS
    function handleDropdownSort(sortBy, direction) {
        if (!direction) return;
        console.log(`🔽 [DROPDOWN SORT] ${sortBy} -> ${direction}`);
    
    // Reset other dropdowns
    const successSelect = document.getElementById('sortSuccess');
    const hitsSelect = document.getElementById('sortHits');

    if (sortBy === 'success') {
        if (hitsSelect) hitsSelect.value = '';
    } else if (sortBy === 'profit') {
        if (successSelect) successSelect.value = '';
    }
    
    currentSortBy = sortBy;
    currentSortDir = direction;
    currentScanPage = 1;
    
    if (allScanResults.length > 0) {
        displayScanResults(allScanResults, false);
    }
}

// Ensure globally accessible immediately
window.handleDropdownSort = handleDropdownSort;

// Cache management
let cachedScanData = null;
let cacheTimestamp = null;
const CACHE_TTL = 86400000; // 24 hours (matches server cache)

// Latest prices cache for company column
let scannerLatestPrices = {};

async function loadScannerPrices(symbols) {
    try {
        const resp = await fetch('/api/latest-prices', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ symbols })
        });
        scannerLatestPrices = await resp.json();
    } catch(e) {
        console.warn('[SCANNER PRICES] Failed:', e);
    }
}

// Log cache status on load
console.log('🚀 [SCANNER] Fast scanner initialized');
console.log(`⏱️  [SCANNER] Cache TTL: ${CACHE_TTL / 1000}s`);

// Declare functions that will be used globally
function changeScanPage(page) {
    console.log(`📄 [PAGINATION] Changing to page ${page}`);
    const totalPages = Math.ceil(allScanResults.length / SCAN_ITEMS_PER_PAGE);
    if (page < 1 || page > totalPages) {
        console.log(`⚠️  [PAGINATION] Invalid page ${page}, valid range: 1-${totalPages}`);
        return;
    }

    currentScanPage = page;
    displayScanResults(allScanResults, false);

    // Scroll to top of results when user clicks pagination
    document.getElementById('scannerResults').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Make function globally accessible immediately
window.changeScanPage = changeScanPage;

function changeScanSort(sortBy) {
    console.log(`🔃 [SORT] Changing sort for: ${sortBy}`);
    
    if (currentSortBy === sortBy) {
        // Toggle direction if same column
        currentSortDir = currentSortDir === 'desc' ? 'asc' : 'desc';
        console.log(`↕️ [SORT] Toggled direction to: ${currentSortDir}`);
    } else {
        // Switch to new column, default to desc
        currentSortBy = sortBy;
        currentSortDir = 'desc';
        console.log(`➡️ [SORT] New sort column: ${sortBy} (desc)`);
    }
    
    currentScanPage = 1; // Reset to page 1 for new sort
    if (allScanResults.length > 0) {
        displayScanResults(allScanResults, false);
    }
}

function updateSortArrows() {
    // Arrows removed as per user request
}

window.changeScanSort = changeScanSort;

// function handleDropdownSort moved to top

// Verify it's accessible
console.log('✅ [SCANNER] changeScanPage function is globally accessible:', typeof window.changeScanPage);

async function performScanFast() {
    const target = document.getElementById('scannerTarget').value;
    const holdingDays = document.getElementById('holdingDays').value;
    const fromDate = document.getElementById('scannerFromDate').value || '';
    const toDate = document.getElementById('scannerToDate').value || '';

    // Read selected indicators from multi-select pill UI
    const selectedIndicators = getSelectedIndicators();
    // If none selected or all selected → send ALL (single scan, fastest)
    const allIndicators = ['SMA5','SMA10','SMA20','SMA50','SMA100','SMA200',
        'RSI7','RSI14','RSI21','RSI50','RSI80',
        'BB10_Lower','BB20_Lower','BB50_Lower','BB100_Lower',
        'Short','Long','Standard',
        'STOCH5','STOCH9','STOCH14','STOCH21','STOCH50'];
    const indicator = (selectedIndicators.length === 0 || selectedIndicators.length === allIndicators.length)
        ? 'ALL'
        : selectedIndicators.join(',');

    if (target === '' || target === null || !holdingDays) {
        showNotification('Please fill all required fields', 'warning');
        return;
    }

    // Store current parameters
    currentScanParams = { target, holdingDays, fromDate, toDate, indicator };

    // Create cache key that matches server-side cache key format
    const cacheKey = `v4_${target}_${holdingDays}_${fromDate}_${toDate}_${indicator}`;
    const now = Date.now();

    // Check if we have cached data with same parameters
    if (cachedScanData && cachedScanData.cacheKey === cacheKey &&
        cacheTimestamp && (now - cacheTimestamp) < CACHE_TTL) {
        console.log('📦 [SCANNER] Using client-side cached data');
        allScanResults = cachedScanData.results;
        currentScanPage = 1; // Reset to page 1 for cached results
        displayScanResults(allScanResults, true);
        showNotification(`Found ${allScanResults.length} assets`, 'done');
        return;
    }

    // If cache miss or expired, clear old cache
    if (cachedScanData && cachedScanData.cacheKey !== cacheKey) {
        console.log('🔄 [SCANNER] Parameters changed, clearing old cache');
        cachedScanData = null;
        cacheTimestamp = null;
    }

    // Show loading
    document.getElementById('scannerLoading').style.display = 'flex';
    document.getElementById('scannerResults').style.display = 'none';
    disableIndicatorFilter();

    // Update loading message with indicator info
    const loadingProgress = document.getElementById('scanProgress');
    if (loadingProgress) {
        if (indicator === 'ALL') {
            loadingProgress.textContent = 'Analyzing signals across all indicators...';
        } else {
            loadingProgress.textContent = `Analyzing ${indicator} signals...`;
        }
    }

    // Show elapsed time counter so user knows it's working
    let elapsedSeconds = 0;
    const timerEl = document.getElementById('scanProgressTimer');
    const timerInterval = setInterval(() => {
        elapsedSeconds++;
        if (timerEl) timerEl.textContent = `(${elapsedSeconds}s elapsed — first run may take 1-2 min, results are cached after)`;
    }, 1000);

    try {
        // Use latest_only=true for fast symbol list, date range applied during analysis
        const url = `/api/day-trading-scan?target=${target}&holding_days=${holdingDays}&from_date=${fromDate}&to_date=${toDate}&indicator=${indicator}&latest_only=true`;
        console.log('🔍 [SCANNER] Fetching:', url);
        console.log('🔑 [SCANNER] Cache key:', cacheKey);

        const startTime = performance.now();
        const response = await fetch(url);
        const data = await response.json();
        const endTime = performance.now();
        const loadTime = ((endTime - startTime) / 1000).toFixed(2);

        if (data.error) {
            clearInterval(timerInterval);
            showNotification('Scan failed: ' + data.error, 'error');
            return;
        }

        allScanResults = data.results || [];

        // Reset to page 1 for new results
        currentScanPage = 1;

        // Cache the results
        cachedScanData = { cacheKey, results: allScanResults, timestamp: now };
        cacheTimestamp = now;

        clearInterval(timerInterval);

        // Load prices in background then re-render
        const syms = allScanResults.map(r => r.symbol);
        if (syms.length > 0) loadScannerPrices(syms).then(() => displayScanResults(allScanResults, data.cached));
        else displayScanResults(allScanResults, data.cached);

        // Show appropriate notification
        if (data.cached) {
            showNotification(`Found ${allScanResults.length} assets in ${loadTime}s (server cache)`, 'success');
        } else {
            showNotification(`Found ${allScanResults.length} assets in ${loadTime}s`, 'success');
        }

    } catch (error) {
        clearInterval(timerInterval);
        console.error('❌ [SCANNER] Error:', error);
        showNotification('Scan failed: ' + error.message, 'error');
    } finally {
        document.getElementById('scannerLoading').style.display = 'none';
        if (timerEl) timerEl.textContent = '';
    }
}

async function displayScanResults(results, isCached = false) {
    // Bump render generation so any in-flight enrichment from a previous render is ignored
    const myGen = ++displayRenderGen;

    document.getElementById('scannerResults').style.display = 'block';
    enableIndicatorFilter();
    let filteredResults = applySearchFilter(results, isGroupedView);

    // Apply grouping if enabled
    if (isGroupedView) {
        filteredResults = groupResultsByCompany(filteredResults);
        // Filter by grouped success rate (what's shown in the table)
        if (minSuccessFilter > 0) {
            filteredResults = filteredResults.filter(g => {
                const completed = (g.profit_signals || 0) + (g.sold_out_signals || 0) + (g.loss_signals || 0);
                const rate = completed > 0 ? ((g.profit_signals || 0) / completed * 100) : 0;
                return rate >= minSuccessFilter;
            });
        }
    }

    // Apply current sort
    filteredResults = applyScanSort(filteredResults, currentSortBy);
    updateSortArrows();

    // Pagination
    const totalPages = Math.ceil(filteredResults.length / SCAN_ITEMS_PER_PAGE);
    const startIndex = (currentScanPage - 1) * SCAN_ITEMS_PER_PAGE;
    const endIndex = startIndex + SCAN_ITEMS_PER_PAGE;
    const paginatedResults = filteredResults.slice(startIndex, endIndex);

    const tbody = document.getElementById('resultsTableBody');
    tbody.innerHTML = '';

    if (filteredResults.length === 0) {
        const message = currentSearchTerm
            ? `No results found for "${currentSearchTerm}"`
            : 'No assets found. Try adjusting the parameters or date range.';
        tbody.innerHTML = `<tr><td colspan="10" style="text-align: center; padding: 2rem;">${message}</td></tr>`;
        updatePaginationControls(0, 0);
        updateResultsBadges([]);  // clear badges when nothing matches
        return;
    }

    // Render current page immediately
    if (isGroupedView) {
        renderGroupedResults(paginatedResults, tbody, startIndex);
    } else {
        renderUngroupedResults(paginatedResults, tbody, startIndex);
    }

    updatePaginationControls(filteredResults.length, totalPages);

    // Update summary badges with simple sums across all filtered results
    updateResultsBadges(filteredResults);

    // Only scroll on user actions (scan button, filters), not on initial page load
    if (!isInitialLoad) {
        setTimeout(() => {
            document.getElementById('scannerResults').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 100);
    }
    isInitialLoad = false; // After first render, all subsequent renders should scroll

    // ── Enrich ALL filtered results in background batches ──────────────────
    // Each batch re-renders current page after its batch
    const BATCH = 5;
    const enrichFn = isGroupedView ? enrichGroupedStats : enrichUngroupedStats;

    for (let i = 0; i < filteredResults.length; i += BATCH) {
        if (displayRenderGen !== myGen) return; // newer render started — stop
        const batch = filteredResults.slice(i, i + BATCH);
        await enrichFn(batch);
        if (displayRenderGen !== myGen) return;

        // Re-render current page once its batch is done
        const batchEnd = i + BATCH;
        if (batchEnd > startIndex && i < endIndex) {
            tbody.innerHTML = '';
            if (isGroupedView) {
                renderGroupedResults(paginatedResults, tbody, startIndex);
            } else {
                renderUngroupedResults(paginatedResults, tbody, startIndex);
            }
        }
    }
}

function renderUngroupedResults(results, tbody, startIndex) {
    results.forEach((result, index) => {
        const globalIndex = startIndex + index + 1;
        const profit = result.profit_signals || 0;
        const sold   = result.sold_out_signals || 0;
        const open   = result.open_trades || 0;
        const nt     = result.not_traded_signals || 0;
        const completed = profit + sold;
        const successRate = completed > 0 ? (profit / completed * 100) : 0;
        const netPL = (completed > 0) ? (result.net_profit_loss / completed) : 0;
        
        let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
        if (successRate >= 70) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
        else if (successRate >= 50) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

        const symbolClean = result.symbol.replace(/^NSE:/i, '');
        const avatarColor = ['bg-blue-500', 'bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500'][symbolClean.length % 5];
        
        const indicator = result.indicator || (result.indicators && result.indicators[0]) || '-';
        const indicatorDisplay = indicator === 'Short' || indicator === 'Long' || indicator === 'Standard' ? `MACD_${indicator}` : indicator;

        const row = document.createElement('tr');
        row.className = "group hover:bg-slate-50 transition-colors cursor-pointer";
        row.onclick = () => window.open(`/scanner-detail?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(indicator)}&target=${currentScanParams.target}&days=${currentScanParams.holdingDays}&from_date=${currentScanParams.fromDate || ''}&to_date=${currentScanParams.toDate || ''}`, '_blank');
        
        const priceData = result.entry_price != null ? { price: result.entry_price } : scannerLatestPrices[result.symbol];
        const priceChip = (priceData && priceData.price) ? `<span class="ml-1.5 text-[10px] font-bold text-emerald-600">₹${parseFloat(priceData.price).toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>` : '';

        row.innerHTML = `
            <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">#${globalIndex}</td>
            <td class="py-1 px-3">
                <span class="text-[11px] font-black text-slate-900 cursor-pointer" data-sym="${symbolClean}">${symbolClean}</span>${priceChip}
            </td>
            <td class="py-1 px-3">
                <span class="px-2 py-0.5 bg-slate-100 rounded-md text-[10px] font-bold text-slate-600 border border-slate-200">${indicatorDisplay}</span>
            </td>
            <td class="py-2 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${result.total_signals}</td>
            <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${profit} hits</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-slate-500">${sold}</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-blue-500">${open}</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-rose-400">${nt}</td>
            <td class="py-2 px-3 text-center">
                <span class="px-3 py-1 rounded-full text-[11px] font-black border ${rateColor}">
                    ${successRate.toFixed(1)}%
                </span>
            </td>
            <td class="py-1 px-3 text-center text-[11px] font-black ${netPL >= 0 ? 'text-emerald-600' : 'text-rose-600'}">
                ${netPL >= 0 ? '+' : ''}${netPL.toFixed(2)}%
            </td>
            <td class="py-1 px-3 text-right">
                <button class="w-8 h-8 bg-white border border-slate-200 rounded-xl flex items-center justify-center text-slate-400 group-hover:bg-primary group-hover:text-white group-hover:border-primary transition-all shadow-sm" onclick="event.stopPropagation(); window.open('/scanner-detail?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(indicator)}&target=${currentScanParams.target}&days=${currentScanParams.holdingDays}&from_date=${currentScanParams.fromDate || ''}&to_date=${currentScanParams.toDate || ''}', '_blank');">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                </button>
            </td>
        `;
        tbody.appendChild(row);
    });
}

function renderGroupedResults(groups, tbody, startIndex) {
    groups.forEach((group, index) => {
        const globalIndex = startIndex + index + 1;

        const totalSignals = group.total_signals || 0;
        const profitSignals = group.profit_signals || 0;
        const soldOutSignals = group.sold_out_signals || 0;
        const openTrades = group.open_trades || 0;
        const ntSignals = group.not_traded_signals || 0;
        const netPL = group.total_net_profit || 0;

        const completedSignals = profitSignals + soldOutSignals;
        const successRate = completedSignals > 0 ? (profitSignals / completedSignals * 100) : 0;
        
        let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
        if (successRate >= 70) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
        else if (successRate >= 50) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

        const matchedIndicatorsParam = group.indicators.map(ind => ind.indicator).join(',');
        const indicatorBadges = group.indicators.map(ind =>
            `<span class="inline-flex items-center px-2 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-[9px] font-bold text-slate-600 mr-1 mb-1">${ind.label}</span>`
        ).join('');

        const symbolClean = group.symbol.replace(/^NSE:/i, '');
        const avatarColor = ['bg-blue-500', 'bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500'][symbolClean.length % 5];
        
        const viewUrl = `/scanner-detail?symbol=${encodeURIComponent(group.symbol)}&indicator=${encodeURIComponent(matchedIndicatorsParam)}&target=${currentScanParams.target}&days=${currentScanParams.holdingDays}&from_date=${currentScanParams.fromDate || ''}&to_date=${currentScanParams.toDate || ''}`;

        const row = document.createElement('tr');
        row.className = "group hover:bg-slate-50/50 transition-colors cursor-pointer";
        row.onclick = () => window.open(viewUrl, '_blank');
        
        const priceData = group.entry_price != null ? { price: group.entry_price } : scannerLatestPrices[group.symbol];
        const priceChip = (priceData && priceData.price) ? `<span class="text-[10px] font-bold text-emerald-600">₹${parseFloat(priceData.price).toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>` : '';

        row.innerHTML = `
            <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">#${globalIndex}</td>
            <td class="py-1 px-3">
                <div class="flex flex-row items-center gap-1.5 leading-tight">
                    <span class="text-sm font-black text-slate-900">${symbolClean}</span>
                    ${priceChip}
                </div>
            </td>
            <td class="py-1 px-3"><div class="flex flex-wrap max-w-xs">${indicatorBadges}</div></td>
            <td class="py-2 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${totalSignals}</td>
            <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${profitSignals} hits</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-slate-500">${soldOutSignals}</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-blue-500">${openTrades}</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-rose-400">${ntSignals}</td>
            <td class="py-2 px-3 text-center">
                <span class="px-3 py-1 rounded-full text-[11px] font-black border ${rateColor}">
                    ${successRate.toFixed(1)}%
                </span>
            </td>
            <td class="py-1 px-3 text-center text-[11px] font-black ${netPL >= 0 ? 'text-emerald-600' : 'text-rose-600'}">
                ${netPL >= 0 ? '+' : ''}${(completedSignals > 0 ? (netPL / completedSignals) : 0).toFixed(2)}%
            </td>
            <td class="py-1 px-3 text-right">
                <button class="w-8 h-8 bg-white border border-slate-200 rounded-xl flex items-center justify-center text-slate-400 group-hover:bg-primary group-hover:text-white group-hover:border-primary transition-all shadow-sm" onclick="event.stopPropagation(); window.open('${viewUrl}', '_blank');">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                </button>
            </td>
        `;
        tbody.appendChild(row);
    });
}

function applyScanSort(results, sortBy) {
    const sorted = [...results];
    
    // Sort direction multiplier
    const m = currentSortDir === 'desc' ? 1 : -1;

    sorted.sort((a, b) => {
        let valA, valB;

        switch (sortBy) {
            case 'total':
                valA = a.total_signals || 0;
                valB = b.total_signals || 0;
                break;
            case 'profit':
                valA = a.profit_signals || 0;
                valB = b.profit_signals || 0;
                break;
            case 'open':
                valA = a.open_trades || 0;
                valB = b.open_trades || 0;
                break;
            case 'notTraded':
                valA = a.not_traded_signals || 0;
                valB = b.not_traded_signals || 0;
                break;
            case 'success':
                // Success rate = profit / (profit + loss + sold)
                // Companies with no completed trades (only OPEN/etc) sort to bottom
                {
                    const aP = a._enriched_profit  !== undefined ? a._enriched_profit  : (a.profit_signals    || 0);
                    const aS = a._enriched_sold    !== undefined ? a._enriched_sold    : (a.sold_out_signals  || 0);
                    const aC = aP + aS;
                    // Use -1 sentinel for "no completed trades" so they sort below 0%
                    valA = aC > 0 ? aP / aC : -1;

                    const bP = b._enriched_profit  !== undefined ? b._enriched_profit  : (b.profit_signals    || 0);
                    const bS = b._enriched_sold    !== undefined ? b._enriched_sold    : (b.sold_out_signals  || 0);
                    const bC = bP + bS;
                    valB = bC > 0 ? bP / bC : -1;
                }
                break;
            case 'netProfit':
                // Use enriched value if available (ungrouped), total_net_profit for groups, net_profit_loss fallback
                valA = (typeof a._enriched_net_profit !== 'undefined') ? a._enriched_net_profit
                     : (typeof a.total_net_profit !== 'undefined') ? a.total_net_profit : (a.net_profit_loss || 0);
                valB = (typeof b._enriched_net_profit !== 'undefined') ? b._enriched_net_profit
                     : (typeof b.total_net_profit !== 'undefined') ? b.total_net_profit : (b.net_profit_loss || 0);
                break;
            case 'symbol':
                return m * b.symbol.localeCompare(a.symbol);
            default:
                return 0;
        }

        if (valA < valB) return 1 * m;
        if (valA > valB) return -1 * m;
        return 0;
    });
    return sorted;
}

function updateResultsBadges(results) {
    const badgesEl = document.getElementById('resultsBadges');
    if (!badgesEl) return;

    let total = 0, profit = 0, sold = 0, open = 0, nt = 0, totalPL = 0, completedCount = 0;

    results.forEach(r => {
        total   += r.total_signals      || 0;
        const p = r.profit_signals     || 0;
        const s = r.sold_out_signals  || 0;
        profit  += p;
        sold    += s;
        open    += r.open_trades        || 0;
        nt      += r.not_traded_signals || 0;

        // Sum the row-level average P/L
        const completed = p + s;
        if (completed > 0) {
            // net_profit_loss (raw) or total_net_profit (group)
            const pl = r.total_net_profit !== undefined ? r.total_net_profit : (r.net_profit_loss || 0);
            totalPL += (pl / completed);
        }
    });

    const finalAvgPL = completedCount > 0 ? (totalPL / completedCount) : 0;

    const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setEl('rb-total',  total);
    setEl('rb-profit', profit);
    setEl('rb-sold',   sold);
    setEl('rb-open',   open);
    setEl('rb-nt',     nt);

    const plEl    = document.getElementById('rb-pl');
    const plBadge = document.getElementById('rb-pl-badge');
    if (plEl && plBadge) {
        const plRounded = Math.round(totalPL * 100) / 100;
        plEl.textContent  = (plRounded >= 0 ? '+' : '') + plRounded.toFixed(2) + '%';
        plBadge.className = 'rbadge ' + (plRounded >= 0 ? 'rbadge-pl-pos' : 'rbadge-pl-neg');
        plBadge.style.display = '';
    }

    badgesEl.style.display = 'flex'; // always visible — shows zeros when no results match
}

function updatePaginationControls(totalResults, totalPages) {
    const paginationInfo = document.getElementById('paginationInfo');
    const paginationButtons = document.getElementById('paginationButtons');
    const paginationBottomButtons = document.getElementById('paginationBottomButtons');

    if (totalResults === 0) {
        const dateVal = document.getElementById('scannerToDate') ? document.getElementById('scannerToDate').value : '';
        const dateMsg = dateVal ? ` for ${dateVal}` : '';
        paginationInfo.innerHTML = `<span class="bg-rose-50 text-rose-600 px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border border-rose-100">No company signals found</span>`;
        paginationButtons.innerHTML = '';
        paginationBottomButtons.innerHTML = '';
        return;
    }

    const startIndex = (currentScanPage - 1) * SCAN_ITEMS_PER_PAGE + 1;
    const endIndex = Math.min(currentScanPage * SCAN_ITEMS_PER_PAGE, totalResults);

    paginationInfo.textContent = `Showing ${startIndex}-${endIndex} of ${totalResults}`;

    const buttonsHTML = `
        <div class="flex items-center gap-1.5">
            <button onclick="changeScanPage(1)" ${currentScanPage === 1 ? 'disabled' : ''} 
                    class="h-8 w-8 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">«</button>
            <button onclick="changeScanPage(${currentScanPage - 1})" ${currentScanPage === 1 ? 'disabled' : ''}
                    class="h-8 px-3 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">Prev</button>
            <span class="h-8 px-4 flex items-center justify-center rounded-lg bg-primary/5 text-primary border border-primary/20 text-[10px] font-black italic">Page ${currentScanPage} / ${totalPages}</span>
            <button onclick="changeScanPage(${currentScanPage + 1})" ${currentScanPage === totalPages ? 'disabled' : ''}
                    class="h-8 px-3 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">Next</button>
            <button onclick="changeScanPage(${totalPages})" ${currentScanPage === totalPages ? 'disabled' : ''}
                    class="h-8 w-8 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-[10px] font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">»</button>
        </div>
    `;

    paginationButtons.innerHTML = buttonsHTML;
    if (paginationBottomButtons) paginationBottomButtons.innerHTML = buttonsHTML;
}

function applySortAndFilter() {
    if (allScanResults.length === 0) return;

    currentScanPage = 1; // Reset to first page
    displayScanResults(allScanResults, false);
}

// Search functionality
function setupScannerSearch() {
    const searchInput = document.getElementById('scannerSearch');
    const clearBtn = document.getElementById('clearScannerSearch');

    if (!searchInput) return;

    searchInput.addEventListener('input', function () {
        currentSearchTerm = this.value.toLowerCase().trim();
        if (clearBtn) clearBtn.style.display = currentSearchTerm ? 'block' : 'none';
        currentScanPage = 1;
        displayScanResults(allScanResults, false);
    });

    if (clearBtn) {
        clearBtn.addEventListener('click', function () {
            searchInput.value = '';
            currentSearchTerm = '';
            clearBtn.style.display = 'none';
            currentScanPage = 1;
            displayScanResults(allScanResults, false);
        });
    }
}

// Enrich a batch of ungrouped rows with accurate counts from /api/scanner/analyze
async function enrichUngroupedStats(rows) {
    if (rows.length === 0) return;
    const params = currentScanParams;
    await Promise.all(rows.map(async row => {
        const ind = row.indicator || '';
        if (!ind) return;
        // Skip if already enriched
        if (row._enriched_total !== undefined) return;
        const url = `/api/scanner/analyze?symbol=${encodeURIComponent(row.symbol)}&indicator=${encodeURIComponent(ind)}&target=${params.target}&days=${params.holdingDays}&from_date=${params.fromDate || ''}&to_date=${params.toDate || ''}`;
        try {
            const resp = await fetch(url);
            if (!resp.ok) return;
            const data = await resp.json();
            if (data.totalSignals !== undefined) {
                row._enriched_total      = data.totalSignals;
                row._enriched_profit     = data.successful;
                row._enriched_sold       = data.soldOut || 0;
                row._enriched_open       = data.openTrades;
                row._enriched_not_traded = data.notTradedSignals || 0;
                row._enriched_net_profit = data.totalMaxProfit;
            }
        } catch (e) {
            console.warn(`[UNGROUPED ENRICH] Failed for ${row.symbol}/${ind}:`, e);
        }
    }));
}

async function enrichGroupedStats(groups) {
    // Grouped view shows raw sums (matching the detail page table).
    // No enrichment needed — stats are already computed as raw sums in groupResultsByCompany.
}

function groupResultsByCompany(results) {
    const grouped = {};

    results.forEach(result => {
        const symbol = result.symbol;
        if (!grouped[symbol]) {
            grouped[symbol] = {
                symbol,
                indicators: [],
                total_signals: 0,
                profit_signals: 0,
                sold_out_signals: 0,
                open_trades: 0,
                not_traded_signals: 0,
                total_net_profit: 0
            };
        }
        const g = grouped[symbol];
        const indLabel = (result.indicator === 'Short' || result.indicator === 'Long' || result.indicator === 'Standard')
            ? 'MACD_' + result.indicator : result.indicator;
        g.indicators.push({ indicator: result.indicator, label: indLabel });
        g.total_signals      += result.total_signals      || 0;
        g.profit_signals     += result.profit_signals     || 0;
        g.sold_out_signals   += result.sold_out_signals   || 0;
        g.open_trades        += result.open_trades        || 0;
        g.not_traded_signals += result.not_traded_signals || 0;
        
        // Track the entry price of the latest signal in the group
        if (!g.buy_date || (result.buy_date && result.buy_date > g.buy_date)) {
            g.buy_date = result.buy_date;
            g.entry_price = result.entry_price;
        }

        // Sum P/L: prefer date_pl_map (accurate), fall back to net_profit_loss
        const plMap  = result.date_pl_map  || {};
        const resMap = result.date_result_map || {};
        const plKeys = Object.keys(plMap);
        if (plKeys.length > 0) {
            plKeys.forEach(date => {
                const res = resMap[date];
                if (res === 'SUCCESS' || res === 'FAIL' || res === 'SOLD_OUT') g.total_net_profit += plMap[date];
            });
        } else {
            g.total_net_profit += result.net_profit_loss || 0;
        }
    });

    return Object.values(grouped).map(g => {
        const completed = g.profit_signals + g.sold_out_signals;
        g.max_success_rate = completed > 0 ? (g.profit_signals / completed * 100) : 0;
        g.total_net_profit = Math.round(g.total_net_profit * 100) / 100;
        return g;
    });
}

function applySearchFilter(results, skipMinSuccess = false) {
    // Get selected indicators for client-side filtering
    const selectedIndicators = getSelectedIndicators();
    const allIndicators = ['SMA5','SMA10','SMA20','SMA50','SMA100','SMA200',
        'RSI7','RSI14','RSI21','RSI50','RSI80',
        'BB10_Lower','BB20_Lower','BB50_Lower','BB100_Lower',
        'Short','Long','Standard',
        'STOCH5','STOCH9','STOCH14','STOCH21','STOCH50'];
    const filterByIndicator = selectedIndicators.length > 0 && selectedIndicators.length < allIndicators.length;

    return results.filter(result => {
        if (filterByIndicator) {
            const ind = result.indicator || '';
            if (!selectedIndicators.includes(ind)) return false;
        }

        // Min success % filter — skip when we'll apply it after grouping
        if (minSuccessFilter > 0 && !skipMinSuccess) {
            const profit = result.profit_signals || 0;
            const sold   = result.sold_out_signals || 0;
            const completed = profit + sold;
            const rate = completed > 0 ? (profit / completed * 100) : 0;
            if (rate < minSuccessFilter) return false;
        }

        if (!currentSearchTerm) return true;
        const term = currentSearchTerm.toLowerCase();
        const symbol = (result.symbol || '').toLowerCase().replace('nse:', '');
        const symbolFull = (result.symbol || '').toLowerCase();
        const indicator = (result.indicator || '').toLowerCase();
        return symbol.includes(term) || symbolFull.includes(term) || indicator.includes(term);
    });
}

function resetForm() {
    document.getElementById('scannerTarget').value = '5';
    document.getElementById('holdingDays').value = '20';
    clearAllIndicators(); // reset multi-select to "All"

    const today = new Date();
    const oneMonthAgo = new Date();
    oneMonthAgo.setMonth(today.getMonth() - 1);

    document.getElementById('scannerToDate').valueAsDate = today;
    document.getElementById('scannerFromDate').valueAsDate = oneMonthAgo;

    document.getElementById('scannerResults').style.display = 'none';
    allScanResults = [];
    cachedScanData = null;
    cacheTimestamp = null;
    currentSortBy = 'success';

    showNotification('Form reset to defaults', 'info');
}

async function clearCache() {
    try {
        // Clear client-side cache first
        const hadClientCache = cachedScanData !== null;
        cachedScanData = null;
        cacheTimestamp = null;

        console.log('🗑️ [SCANNER] Clearing server cache...');

        const response = await fetch('/api/clear-scanner-cache', {
            method: 'POST'
        });
        const data = await response.json();

        if (data.success) {
            const message = hadClientCache
                ? 'Both client and server cache cleared successfully'
                : data.message;
            showNotification(message, 'success');
            console.log('✅ [SCANNER] Cache cleared');
        } else {
            showNotification('Failed to clear server cache', 'error');
        }
    } catch (error) {
        console.error('❌ [CACHE] Error:', error);
        showNotification('Failed to clear cache: ' + error.message, 'error');
    }
}

function showNotification(message, type = 'info') {
    if (window.showNotification) {
        window.showNotification(message, type);
    } else {
        const color = type === 'success' ? '#10b981' : type === 'error' ? '#ef4444' : type === 'warning' ? '#f59e0b' : '#3b82f6';
        const notification = document.createElement('div');
        notification.style.cssText = `position: fixed; top: 20px; right: 20px; background: ${color}; color: white; padding: 1rem 1.5rem; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); z-index: 10000; max-width: 400px; font-size: 14px;`;
        notification.textContent = message;
        document.body.appendChild(notification);
        setTimeout(() => notification.remove(), 4000);
    }
}

// Debug function to check cache status
function getCacheStatus() {
    if (!cachedScanData) {
        console.log('📊 [CACHE STATUS] No cache data');
        return;
    }

    const now = Date.now();
    const age = Math.round((now - cacheTimestamp) / 1000);
    const ttl = Math.round(CACHE_TTL / 1000);
    const remaining = Math.max(0, ttl - age);

    console.log('📊 [CACHE STATUS]');
    console.log(`  Cache Key: ${cachedScanData.cacheKey}`);
    console.log(`  Results: ${cachedScanData.results.length} assets`);
    console.log(`  Age: ${age}s / ${ttl}s`);
    console.log(`  Remaining: ${remaining}s`);
    console.log(`  Valid: ${remaining > 0 ? '✅' : '❌'}`);
}

// Make it available globally for debugging
window.getCacheStatus = getCacheStatus;

// Initialize on page load
document.addEventListener('DOMContentLoaded', function () {
    const scanBtn = document.getElementById('scanBtn');
    const resetBtn = document.getElementById('resetBtn');
    const clearCacheBtn = document.getElementById('clearCacheBtn');

    // Set default dates (1 month ago to today)
    const today = new Date();
    const oneMonthAgo = new Date();
    oneMonthAgo.setMonth(today.getMonth() - 1);

    document.getElementById('scannerToDate').valueAsDate = today;
    document.getElementById('scannerFromDate').valueAsDate = oneMonthAgo;

    if (scanBtn) scanBtn.addEventListener('click', performScanFast);
    if (resetBtn) resetBtn.addEventListener('click', resetForm);
    if (clearCacheBtn) clearCacheBtn.addEventListener('click', clearCache);

    // Setup multi-select indicator pill UI
    setupIndicatorMultiSelect();
    disableIndicatorFilter(); // disabled until scan runs

    // Setup search functionality
    setupScannerSearch();

    // Setup min success % filter
    const minSuccessInput = document.getElementById('minSuccessFilter');
    if (minSuccessInput) {
        minSuccessInput.addEventListener('input', function () {
            let val = parseFloat(this.value) || 0;
            if (val > 100) { val = 100; this.value = 100; }  // cap at 100 — success rate can't exceed 100%
            minSuccessFilter = val;
            currentScanPage = 1;
            if (allScanResults.length > 0) displayScanResults(allScanResults, false);
        });
    }

    // Setup group by company toggle
    const groupByCheckbox = document.getElementById('groupByCompany');
    if (groupByCheckbox) {
        groupByCheckbox.addEventListener('change', function () {
            isGroupedView = this.checked;
            currentScanPage = 1;
            if (allScanResults.length > 0) {
                displayScanResults(allScanResults, false);
            }
        });
    }

    // Auto-run on page load
    performScanFast();
});

// ── Multi-select indicator pill UI ──────────────────────────────────────────

function getSelectedIndicators() {
    const checkboxes = document.querySelectorAll('#indicatorDropdown input[type=checkbox]:checked');
    return Array.from(checkboxes).map(cb => cb.value);
}

function updateIndicatorTrigger() {
    const selected = getSelectedIndicators();
    const triggerText = document.getElementById('indicatorTriggerText');
    if (!triggerText) return;
    if (selected.length === 0) {
        triggerText.textContent = 'All Indicators';
    } else if (selected.length <= 3) {
        triggerText.textContent = selected.join(', ');
    } else {
        triggerText.textContent = `${selected.length} Indicators`;
    }
}

function selectAllIndicators() {
    document.querySelectorAll('#indicatorDropdown input[type=checkbox]').forEach(cb => {
        cb.checked = true;
        cb.closest('.ind-pill').classList.add('selected');
    });
    updateIndicatorTrigger();
    if (allScanResults.length > 0) { currentScanPage = 1; displayScanResults(allScanResults, false); }
}

function clearAllIndicators() {
    document.querySelectorAll('#indicatorDropdown input[type=checkbox]').forEach(cb => {
        cb.checked = false;
        cb.closest('.ind-pill').classList.remove('selected');
    });
    updateIndicatorTrigger();
    if (allScanResults.length > 0) { currentScanPage = 1; displayScanResults(allScanResults, false); }
}

function disableIndicatorFilter() {
    const trigger = document.getElementById('indicatorTrigger');
    if (trigger) { trigger.style.opacity = '0.5'; trigger.style.pointerEvents = 'none'; trigger.style.cursor = 'not-allowed'; }
}

function enableIndicatorFilter() {
    const trigger = document.getElementById('indicatorTrigger');
    if (trigger) { trigger.style.opacity = ''; trigger.style.pointerEvents = ''; trigger.style.cursor = ''; }
}

function setupIndicatorMultiSelect() {
    const trigger = document.getElementById('indicatorTrigger');
    const dropdown = document.getElementById('indicatorDropdown');
    if (!trigger || !dropdown) return;

    // Toggle dropdown on trigger click
    trigger.addEventListener('click', function (e) {
        e.stopPropagation();
        const isOpen = dropdown.style.display !== 'none';
        dropdown.style.display = isOpen ? 'none' : 'block';
    });

    // Close on outside click
    document.addEventListener('click', function (e) {
        if (!document.getElementById('indicatorMultiSelect')?.contains(e.target)) {
            dropdown.style.display = 'none';
        }
    });

    // Toggle pill selected state on checkbox change
    dropdown.querySelectorAll('input[type=checkbox]').forEach(cb => {
        cb.addEventListener('change', function () {
            this.closest('.ind-pill').classList.toggle('selected', this.checked);
            updateIndicatorTrigger();
            // Re-filter displayed results client-side (no new fetch needed)
            if (allScanResults.length > 0) {
                currentScanPage = 1;
                displayScanResults(allScanResults, false);
            }
        });
    });
}

// Expose for HTML onclick
window.selectAllIndicators = selectAllIndicators;
window.clearAllIndicators = clearAllIndicators;
