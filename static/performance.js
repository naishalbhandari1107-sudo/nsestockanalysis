// FAST SCANNER - Loads all results at once with caching
let allScanResults = [];
let currentScanPage = 1;
let SCAN_ITEMS_PER_PAGE = 100; // Default 100 per page
let currentScanParams = {};
let isGroupedView = false;  // removed — always use simple group view
let isSimpleGroupView = true; // always Full Group
let currentSearchTerm = '';
let currentSortBy = 'success'; // Default to highest success rate
let currentSortDir = 'desc'; // Default direction
let displayRenderGen = 0; // Incremented each render; enrichment callbacks check this to avoid stale updates
let minSuccessFilter = 0; // Min success % filter (0 = no filter)
let perfBestIndicatorOnly = false; // When true, show only companies with a green (best) indicator badge
let perfSellSignalOnly = false; // When true, hide companies that have SELL signals in the scan window
let minSignalCountFilter = 0; // Min indicator count filter (0 = all)
let displayFromDate = ''; // Client-side filter: only show signals >= this date
let displayToDate = '';   // Client-side filter: only show signals <= this date
let isInitialLoad = true; // Flag to prevent auto-scroll on initial page load

// TradeStatus enum — loaded dynamically from /api/trade-statuses (mirrors status.py)
let TradeStatus = {};
(async () => {
    try {
        const statusResp = await fetch('/api/trade-statuses');
        TradeStatus = await statusResp.json();
    } catch (e) {
        console.error('Failed to load TradeStatus:', e);
    }
})();

// Best indicator per company (from /api/best-picks) — used to highlight matching badges
let perfBestIndicatorMap = {};
let perfBestIndicatorCacheKey = null;

// Symbols with SELL signals in current scan window (from /api/sell-scan)
let perfSellSignalSymbols = new Set();
let perfSellSignalCacheKey = null;
let perfSmaValueCache = {};

function showPerfLoading(message) {
    const loader = document.getElementById('scannerLoading');
    const progress = document.getElementById('scanProgress');
    if (loader) loader.style.display = 'flex';
    if (progress && message) progress.textContent = message;
}

function hidePerfLoading() {
    const loader = document.getElementById('scannerLoading');
    const timer = document.getElementById('scanProgressTimer');
    if (loader) loader.style.display = 'none';
    if (timer) timer.textContent = '';
}

function normalizePerfSymbol(symbol) {
    return (symbol || '').replace(/^NSE:/i, '').trim().toUpperCase();
}

function getPerfLatestPriceData(symbol) {
    if (!perfLatestPrices || typeof perfLatestPrices !== 'object') return null;
    const normalizedSymbol = normalizePerfSymbol(symbol);
    if (perfLatestPrices[symbol]) return perfLatestPrices[symbol];
    if (perfLatestPrices[normalizedSymbol]) return perfLatestPrices[normalizedSymbol];
    const compactSymbol = symbol ? symbol.replace(/\s+/g, '') : '';
    if (perfLatestPrices[compactSymbol]) return perfLatestPrices[compactSymbol];
    const normalizedLower = normalizedSymbol.toLowerCase();
    for (const key of Object.keys(perfLatestPrices)) {
        if (normalizePerfSymbol(key).toLowerCase() === normalizedLower) {
            return perfLatestPrices[key];
        }
    }
    return null;
}

function perfEscapeAttr(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function normalizePerfIndicator(ind) {
    if (!ind) return '';
    const s = String(ind).trim();
    if (s === 'Short' || s === 'Long' || s === 'Standard') return 'MACD_' + s;
    return s;
}

function isPerfBestIndicator(symbol, indicatorDisplay) {
    const best = perfBestIndicatorMap[normalizePerfSymbol(symbol)];
    if (!best) return false;
    return normalizePerfIndicator(best) === normalizePerfIndicator(indicatorDisplay);
}

function groupHasBestIndicator(group) {
    return (group.indicators || []).some(ind => isPerfBestIndicator(group.symbol, ind));
}

function perfIndicatorBadgeHtml(symbol, indicatorDisplay, buyDate) {
    const isBest = isPerfBestIndicator(symbol, indicatorDisplay);
    const cls = isBest
        ? 'px-2 py-0.5 bg-emerald-500 rounded-md text-[10px] font-bold text-white border border-emerald-600 mr-1'
        : 'px-2 py-0.5 bg-slate-100 rounded-md text-[10px] font-bold text-slate-600 border border-slate-200 mr-1';
    const isSma = /^SMA\d+$/i.test(indicatorDisplay || '');
    const smaValue = isSma && buyDate ? perfSmaValueCache[perfSmaKey(symbol, indicatorDisplay, buyDate)] : undefined;
    if (isSma && buyDate) {
        const tooltipText = `${indicatorDisplay}: ${smaValue || 'N/A'}`;
        return `<span class="${cls} perf-sma-tip">${indicatorDisplay}<span class="perf-sma-tip-box">${perfEscapeAttr(tooltipText)}</span></span>`;
    }
    const title = isBest ? 'Best historical indicator for this company' : '';
    return `<span class="${cls}" title="${perfEscapeAttr(title)}">${indicatorDisplay}</span>`;
}

function perfSmaKey(symbol, indicator, date) {
    return `${symbol}|${indicator}|${date}`;
}

async function loadPerfSmaValuesForGroups(groups) {
    const requests = [];
    groups.forEach(group => {
        if (!group.buyDate) return;
        (group.indicators || []).forEach(indicator => {
            if (!/^SMA\d+$/i.test(indicator || '')) return;
            const key = perfSmaKey(group.symbol, indicator, group.buyDate);
            if (key in perfSmaValueCache) return;
            requests.push(
                fetch(`/api/sma-value?symbol=${encodeURIComponent(group.symbol)}&indicator=${encodeURIComponent(indicator)}&date=${encodeURIComponent(group.buyDate)}`)
                    .then(resp => resp.json())
                    .then(data => {
                        perfSmaValueCache[key] = data.value == null ? 'N/A' : Number(data.value).toFixed(2);
                    })
                    .catch(() => {
                        perfSmaValueCache[key] = 'N/A';
                    })
            );
        });
    });
    if (requests.length) await Promise.all(requests);
}

function buildPerfSellScanUrl(target, days, fromDate, toDate, indicator) {
    let url = `/api/sell-scan?target=${target}&days=${days}&indicator=${encodeURIComponent(indicator)}&mode=company`;
    if (fromDate) url += `&from_date=${fromDate}`;
    if (toDate) url += `&to_date=${toDate}`;
    return url;
}

function applyPerfSellSignalResults(data, cacheKey) {
    const set = new Set();
    if (!data.error && data.results) {
        data.results.forEach(r => set.add(normalizePerfSymbol(r.symbol)));
    }
    perfSellSignalSymbols = set;
    perfSellSignalCacheKey = cacheKey;
}

async function loadPerfSellSignals(target, days, fromDate, toDate, indicator, symbols = []) {
    const normalizedSymbols = Array.from(new Set((symbols || []).map(s => normalizePerfSymbol(s)).filter(Boolean))).sort();
    const symbolsKey = normalizedSymbols.length
        ? normalizedSymbols.join(',')
        : '';
    const key = `${target}_${days}_${fromDate}_${toDate}_${indicator}_${symbolsKey}`;
    if (perfSellSignalCacheKey === key) {
        return;
    }
    try {
        const url = buildPerfSellScanUrl(target, days, fromDate, toDate, indicator);
        const resp = await fetch(url, {
            method: normalizedSymbols.length ? 'POST' : 'GET',
            headers: normalizedSymbols.length ? { 'Content-Type': 'application/json' } : undefined,
            body: normalizedSymbols.length ? JSON.stringify({ symbols: normalizedSymbols }) : undefined,
        });
        const data = await resp.json();
        applyPerfSellSignalResults(data, key);
    } catch (e) {
        console.warn('[PERF] Sell signal map load failed:', e);
        perfSellSignalSymbols = new Set();
        perfSellSignalCacheKey = key;
    }
}

function groupHasSellSignal(group) {
    return perfSellSignalSymbols.has(normalizePerfSymbol(group.symbol));
}

async function loadPerfBestIndicators(target, days, symbols = []) {
    const normalizedSymbols = Array.from(new Set((symbols || []).map(s => normalizePerfSymbol(s)).filter(Boolean))).sort();
    const symbolsKey = normalizedSymbols.length
        ? normalizedSymbols.join(',')
        : '';
    const key = `${target}_${days}_${symbolsKey}`;
    if (perfBestIndicatorCacheKey === key && Object.keys(perfBestIndicatorMap).length > 0) {
        return;
    }
    try {
        const url = `/api/best-picks?target=${target}&days=${days}`;
        const resp = await fetch(url, {
            method: normalizedSymbols.length ? 'POST' : 'GET',
            headers: normalizedSymbols.length ? { 'Content-Type': 'application/json' } : undefined,
            body: normalizedSymbols.length ? JSON.stringify({ symbols: normalizedSymbols }) : undefined,
        });
        const data = await resp.json();
        if (data.error || !data.results) {
            perfBestIndicatorMap = {};
            perfBestIndicatorCacheKey = key;
            return;
        }
        const map = {};
        data.results.forEach(r => {
            map[normalizePerfSymbol(r.symbol)] = r.indicator_display || normalizePerfIndicator(r.indicator);
        });
        perfBestIndicatorMap = map;
        perfBestIndicatorCacheKey = key;
    } catch (e) {
        console.warn('[PERF] Best indicator map load failed:', e);
        perfBestIndicatorMap = {};
        perfBestIndicatorCacheKey = key;
    }
}

// GLOBALLY ACCESSIBLE FUNCTIONS
function handleDropdownSort(sortBy, direction) {
    if (!direction) return;
    //    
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

function handleSignalCountFilter(value) {
    minSignalCountFilter = parseInt(value) || 0;
    currentScanPage = 1;
    if (allScanResults.length > 0) displayScanResults(allScanResults, false);
}
window.handleSignalCountFilter = handleSignalCountFilter;

// Cache management
let cachedScanData = null;
let cacheTimestamp = null;
const CACHE_TTL = 86400000; // 24 hours (matches server cache)

// Log cache status on load
////
// Declare functions that will be used globally
function changeScanPage(page) {
    const totalPages = Math.ceil(allScanResults.length / SCAN_ITEMS_PER_PAGE);
    if (page < 1 || page > totalPages) {
        //        return;
    }

    currentScanPage = page;
    displayScanResults(allScanResults, false);

    // Scroll to top of results
    document.getElementById('scannerResults').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Make function globally accessible immediately
window.changeScanPage = changeScanPage;

function changeScanSort(sortBy) {

    if (currentSortBy === sortBy) {
        // Toggle direction if same column
        currentSortDir = currentSortDir === 'desc' ? 'asc' : 'desc';
    } else {
        // Switch to new column, default to desc
        currentSortBy = sortBy;
        currentSortDir = 'desc';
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

async function performScanFast() {
    const target = document.getElementById('scannerTarget').value;
    // Stop loss disabled
    const holdingDays = document.getElementById('holdingDays').value;
    const fromDate = document.getElementById('scannerFromDate').value || '';
    const toDate = document.getElementById('scannerToDate').value || '';
    const minVolumeEl = document.getElementById('minVolumeFilter');
    const minVolume = Math.max(0, parseFloat(minVolumeEl?.value || '0') || 0);

    // Store display filters (used for client-side filtering of results)
    displayFromDate = fromDate;
    displayToDate = toDate;

    // Read selected indicators from multi-select pill UI
    const selectedIndicators = getSelectedIndicators();
    // If none selected or all selected → send ALL (single scan, fastest)
    const allIndicators = ['SMA5', 'SMA10', 'SMA20', 'SMA50', 'SMA100', 'SMA200',
        'RSI7', 'RSI14', 'RSI21', 'RSI50', 'RSI80',
        'BB10_Lower', 'BB20_Lower', 'BB50_Lower', 'BB100_Lower',
        'Short', 'Long', 'Standard',
        'STOCH5', 'STOCH9', 'STOCH14', 'STOCH21', 'STOCH50'];
    const indicator = (selectedIndicators.length === 0 || selectedIndicators.length === allIndicators.length)
        ? 'ALL'
        : selectedIndicators.join(',');

    if (target === '' || target === null || !holdingDays) {
        showNotification('Please fill all required fields', 'warning');
        return;
    }

    // Store current parameters
    currentScanParams = { target, holdingDays, fromDate, toDate, indicator, minVolume };

    // Store display filters
    displayFromDate = fromDate;
    displayToDate = toDate;

    showPerfLoading(indicator === 'ALL'
        ? 'Analyzing signals across all indicators...'
        : `Analyzing ${indicator} signals...`
    );

    // Create cache key
    const cacheKey = `v7_${target}_${holdingDays}_${fromDate}_${toDate}_${indicator}_${minVolume}`;
    const now = Date.now();

    // Check if we have cached data with same parameters
    if (cachedScanData && cachedScanData.cacheKey === cacheKey &&
        cacheTimestamp && (now - cacheTimestamp) < CACHE_TTL) {
        allScanResults = cachedScanData.results;
        window._perfCountMode = cachedScanData.count_mode
            || (allScanResults[0]?.group_mode === 'company' ? 'assets' : 'events');
        window._perfIndicatorRows = cachedScanData.indicator_rows || null;
        // Load prices and wait before rendering
        const _cachedSymbols = Array.from(new Set(allScanResults.map(r => r.symbol).filter(Boolean)));
        if (_cachedSymbols.length > 0) await loadPerfLatestPrices(_cachedSymbols);
        currentScanPage = 1; // Reset to page 1 for cached results
        // Recalculate _perfShowBuy for cached results
        const _toDate1 = currentScanParams.toDate || '';
        window._perfShowBuy = window._perfLatestDate !== null && (
            _toDate1 === '' || _toDate1 >= window._perfLatestDate
        );

        const filterLoads = [];
        if (perfBestIndicatorOnly) {
            filterLoads.push(loadPerfBestIndicators(target, holdingDays, _cachedSymbols));
        }
        if (perfSellSignalOnly) {
            filterLoads.push(loadPerfSellSignals(target, holdingDays, fromDate, toDate, indicator, _cachedSymbols));
        }
        if (filterLoads.length) {
            await Promise.all(filterLoads);
        }

        displayScanResults(allScanResults, true);
        hidePerfLoading();
        return;
    }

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
        if (timerEl) timerEl.textContent = `(${elapsedSeconds}s elapsed)`;
    }, 1000);

    try {
        // PERFORMANCE MODE: dedicated /api/performance-scan endpoint
        // from_date/to_date = company activity filter; full history analyzed for those companies
        const fromParam = fromDate ? `&from_date=${fromDate}` : '';
        const toParam = toDate ? `&to_date=${toDate}` : '';
        const url = `/api/performance-scan?target=${target}&holding_days=${holdingDays}${fromParam}${toParam}&indicator=${indicator}&min_volume=${encodeURIComponent(minVolume)}`;

        const startTime = performance.now();
        const response = await fetch(url);
        const data = await response.json();

        const _symbols = Array.from(new Set((data.results || []).map(r => r.symbol).filter(Boolean)));
        const filterLoads = [];
        if (perfBestIndicatorOnly) {
            filterLoads.push(loadPerfBestIndicators(target, holdingDays, _symbols));
        }
        if (perfSellSignalOnly) {
            filterLoads.push(loadPerfSellSignals(target, holdingDays, fromDate, toDate, indicator, _symbols));
        }
        if (filterLoads.length) {
            await Promise.all(filterLoads);
        }

        const endTime = performance.now();
        const loadTime = ((endTime - startTime) / 1000).toFixed(2);

        if (data.error) {
            clearInterval(timerInterval);
            showNotification('Scan failed: ' + data.error, 'error');
            return;
        }

        allScanResults = data.results || [];
        window._perfCountMode = data.count_mode || 'events';
        window._perfIndicatorRows = data.indicator_rows || null;
        // Load latest prices BEFORE rendering so price chips show immediately
        if (_symbols.length > 0) await loadPerfLatestPrices(_symbols);
        window._perfLatestDate = data.latest_date || null;
        // BUY only when from_date exactly matches the latest trading date
        const _toDate2 = currentScanParams.toDate || '';
        window._perfShowBuy = window._perfLatestDate !== null && (
            _toDate2 === '' || _toDate2 >= window._perfLatestDate
        );

        // Reset to page 1 for new results
        currentScanPage = 1;
        minSignalCountFilter = 0;
        const scf = document.getElementById('signalCountFilter');
        if (scf) { scf.value = '0'; scf.style.display = 'none'; }

        // Cache the results with the correct key
        cachedScanData = {
            cacheKey: cacheKey,
            results: allScanResults,
            count_mode: window._perfCountMode,
            indicator_rows: window._perfIndicatorRows,
            timestamp: now
        };
        cacheTimestamp = now;

        clearInterval(timerInterval);

        displayScanResults(allScanResults, data.cached);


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
    const myGen = ++displayRenderGen;
    // Recalculate BUY visibility: only show when fromDate exactly matches latest trading date
    // Show BUY when scan range includes the latest trading date
    const _toDate3 = currentScanParams.toDate || '';
    window._perfShowBuy = window._perfLatestDate !== null && (
        _toDate3 === '' || _toDate3 >= window._perfLatestDate
    );
    document.getElementById('scannerResults').style.display = 'block';
    enableIndicatorFilter();

    let filteredResults = applySearchFilter(results, false, true);
    filteredResults = filterByPerfPrice(filteredResults);
    filteredResults = applyScanSort(filteredResults, currentSortBy);

    // Results are already deduped per company from the API — build display rows directly
    let groupedArr = filteredResults.map(r => {
        const inds = Array.isArray(r.indicators) ? r.indicators : [r.indicator || ''];
        const indDisplays = inds.map(i => (i === 'Short' || i === 'Long' || i === 'Standard') ? 'MACD_' + i : i);
        const profit = r.profit_signals || 0;
        const sold = r.sold_out_signals || 0;

        const netProfit = r.net_profit_loss || 0;
        const totalCompleted = profit + sold;
        const successRate = totalCompleted > 0 ? (profit / totalCompleted * 100) : 0;
        return {
            symbol: r.symbol,
            indicators: indDisplays,
            indicatorParams: inds,
            total: r.total_signals || 0,
            profit,
            sold,
            open: r.open_trades || 0,
            notTraded: r.not_traded_signals || 0,
            netProfit: totalCompleted > 0 ? (netProfit / totalCompleted) : 0,
            bothHit: r.both_hit_signals || 0,
            successRate,
            buyDate: r.buy_date || null,
            entryPrice: r.entry_price != null ? parseFloat(r.entry_price) : null
        };
    });

    // Filter by grouped success rate
    if (minSuccessFilter > 0) {
        groupedArr = groupedArr.filter(g => g.successRate >= minSuccessFilter);
    }

    // Filter by minimum indicator/signal count
    if (minSignalCountFilter > 0) {
        groupedArr = groupedArr.filter(g => g.indicators.length >= minSignalCountFilter);
    }

    // Filter: only companies whose signal list includes their historical best indicator
    if (perfBestIndicatorOnly) {
        groupedArr = groupedArr.filter(groupHasBestIndicator);
    }

    // Filter out companies with SELL signals in the same window (Latest Sell Signals logic)
    if (perfSellSignalOnly) {
        groupedArr = groupedArr.filter(g => !groupHasSellSignal(g));
    }

    // Sort: group same-symbol rows together, ordered by the best metric in the group,
    // then within each symbol sort by the same metric descending (best row first)
    const m = currentSortDir === 'desc' ? 1 : -1;
    const getVal = r => {
        if (currentSortBy === 'netProfit') return r.netProfit;
        if (currentSortBy === 'profit') return r.profit;
        return r.successRate;
    };

    // Compute best metric per symbol group
    const symBest = {};
    groupedArr.forEach(r => {
        const v = getVal(r);
        if (!(r.symbol in symBest) || v > symBest[r.symbol]) symBest[r.symbol] = v;
    });

    groupedArr.sort((a, b) => {
        const bestA = symBest[a.symbol];
        const bestB = symBest[b.symbol];
        // Primary: sort by best metric of the symbol group
        if (bestA < bestB) return 1 * m;
        if (bestA > bestB) return -1 * m;
        // Secondary: keep same symbol together
        const symCmp = a.symbol.localeCompare(b.symbol);
        if (symCmp !== 0) return symCmp;
        // Tertiary: within same symbol, sort by individual metric (best row first, same direction)
        const valA = getVal(a), valB = getVal(b);
        if (valA < valB) return -1 * m;
        if (valA > valB) return 1 * m;
        // Quaternary: tie-break by date ascending
        return (a.buyDate || '').localeCompare(b.buyDate || '');
    });

    const totalPages = Math.ceil(groupedArr.length / SCAN_ITEMS_PER_PAGE);
    const startIndex = (currentScanPage - 1) * SCAN_ITEMS_PER_PAGE;
    const pagedGroups = groupedArr.slice(startIndex, startIndex + SCAN_ITEMS_PER_PAGE);

    await loadPerfSmaValuesForGroups(pagedGroups);
    if (myGen !== displayRenderGen) return;

    const tbody = document.getElementById('resultsTableBody');
    tbody.innerHTML = '';

    if (groupedArr.length === 0) {
        tbody.innerHTML = '<tr><td colspan="11" style="text-align:center;padding:2rem;">No assets found.</td></tr>';
        updatePaginationControls(0, 0);
        updateResultsBadges([]);
        return;
    }

    let prevSymbol = null;

    pagedGroups.forEach((g, index) => {
        const globalIndex = startIndex + index + 1;
        const isSameSymbol = g.symbol === prevSymbol;
        prevSymbol = g.symbol;

        const row = document.createElement('tr');
        row.className = "group hover:bg-slate-50 transition-colors";
        if (isSameSymbol) row.className += " opacity-60";

        let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
        if (g.successRate >= 70) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
        else if (g.successRate >= 50) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

        const symbolClean = g.symbol.replace(/^NSE:/i, '');
        const avatarColor = ['bg-blue-500', 'bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500', 'bg-cyan-500'][symbolClean.length % 6];
        const companyInitial = symbolClean.charAt(0).toUpperCase();

        let indicatorBadges = '';
        g.indicators.forEach(ind => {
            indicatorBadges += perfIndicatorBadgeHtml(g.symbol, ind, g.buyDate);
        });

        const allIndicatorsParam = g.indicatorParams.join(',');

        const priceData = g.entryPrice != null ? { price: g.entryPrice } : getPerfLatestPriceData(g.symbol);
        const priceChip = (!isSameSymbol && priceData && priceData.price)
            ? `<span class="text-[10px] font-bold text-emerald-600">₹${parseFloat(priceData.price).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>`
            : '';

        row.innerHTML = `
            <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">#${globalIndex}</td>
            <td class="py-1 px-3">
                <div class="flex flex-row items-center gap-1.5 leading-tight">
                    <span class="text-sm font-black text-slate-900 company-name" data-sym="${symbolClean}">${symbolClean}</span>
                    ${priceChip}
                </div>
            </td>
            <td class="py-1 px-3">
                <div class="flex flex-wrap gap-1">${indicatorBadges}</div>
            </td>
            <td class="py-2 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${g.total}</td>
            <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${g.profit}</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-slate-500">${g.sold || 0}</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-blue-500">${g.open || 0}</td>
            <td class="py-1 px-3 text-center text-[10px] font-bold text-rose-400">${g.notTraded || 0}</td>
            <td class="py-2 px-3 text-center">
                <span class="px-3 py-1 rounded-full text-[11px] font-black border ${rateColor}">
                    ${g.successRate.toFixed(1)}%
                </span>
            </td>
            <td class="py-1 px-3 text-center text-[11px] font-black ${g.netProfit >= 0 ? 'text-emerald-600' : 'text-rose-600'}">
                ${g.netProfit >= 0 ? '+' : ''}${g.netProfit.toFixed(2)}%
            </td>
            <td class="py-1 px-3 text-right">
                <div class="flex items-center justify-end gap-1.5">
                    <a href="/performance-detail?symbol=${encodeURIComponent(g.symbol)}&indicator=${encodeURIComponent(allIndicatorsParam)}&target=${currentScanParams.target}&days=${currentScanParams.holdingDays}&to_date=${currentScanParams.toDate || ''}" target="_blank" onclick="event.stopPropagation()" class="btn-view inline-flex items-center justify-center w-8 h-8 bg-white border border-slate-200 rounded-xl text-slate-400 hover:bg-primary hover:text-white hover:border-primary transition-all shadow-sm">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                    </a>
                    ${(!isSameSymbol && window._perfShowBuy && g.buyDate === window._perfLatestDate) ? `<button onclick="event.stopPropagation(); addToPortfolio('${g.symbol.replace(/'/g, "\\'")}', '${allIndicatorsParam.replace(/'/g, "\\'")}', this)" class="inline-flex items-center justify-center h-8 px-2.5 bg-emerald-500 hover:bg-emerald-600 text-white text-[9px] font-black uppercase tracking-widest rounded-xl transition-all shadow-sm active:scale-95">PICK</button>` : ''}
                </div>
            </td>
        `;
        tbody.appendChild(row);
    });

    const uniqueCompanyCount = new Set(groupedArr.map(g => g.symbol)).size;
    updatePaginationControls(groupedArr.length, totalPages, uniqueCompanyCount);
    updateResultsBadges(groupedArr);
    
    // Only scroll on user actions (scan button, filters), not on initial page load
    if (!isInitialLoad) {
        setTimeout(() => { document.getElementById('scannerResults').scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
    }
    isInitialLoad = false; // After first render, all subsequent renders should scroll
}


function renderUngroupedResults(results, tbody, startIndex) {
    results.forEach((result, index) => {
        const globalIndex = startIndex + index + 1;
        const profit = result.profit_signals || 0;
        const sold = (result.sold_out_signals || 0) + (result.loss_signals || 0);
        const successRate = (profit + sold) > 0 ? (profit / (profit + sold) * 100) : 0;

        let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
        if (successRate >= 70) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
        else if (successRate >= 50) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

        const symbolClean = result.symbol.replace(/^NSE:/i, '');
        const avatarColor = ['bg-blue-500', 'bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500'][symbolClean.length % 5];

        const indicator = result.indicator || (result.indicators && result.indicators[0]) || '-';
        const indicatorDisplay = indicator === 'Short' || indicator === 'Long' || indicator === 'Standard' ? `MACD_${indicator}` : indicator;

        const row = document.createElement('tr');
        row.className = "group hover:bg-slate-50 transition-colors";

        row.innerHTML = `
            <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">#${globalIndex}</td>
            <td class="py-1 px-3">
                <span class="text-sm font-black text-slate-900 company-name" data-sym="${symbolClean}">${symbolClean}</span>
            </td>
            <td class="py-1 px-3">
                <span class="px-2 py-0.5 bg-slate-100 rounded-md text-[10px] font-bold text-slate-600 border border-slate-200">${indicatorDisplay}</span>
            </td>
            <td class="py-2 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${result.total_signals}</td>
            <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${profit}</td>
            <td class="py-2 px-3 text-center">
                <span class="px-3 py-1 rounded-full text-[11px] font-black border ${rateColor}">
                    ${successRate.toFixed(1)}%
                </span>
            </td>
            <td class="py-1 px-3 text-right">
                <button onclick="event.stopPropagation(); window.open('/symbol?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(indicator)}', '_blank')" class="btn-view w-8 h-8 bg-white border border-slate-200 rounded-xl flex items-center justify-center text-slate-400 hover:bg-primary hover:text-white hover:border-primary transition-all shadow-sm">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                </button>
            </td>
        `;
        tbody.appendChild(row);
    });
}

// Simple Group view: one row per company, simple sum of all indicators (dashboard-style)
function renderSimpleGroupResults(allFilteredResults, paginatedResults, tbody, startIndex) {
    // Group ALL filtered results by company (simple sums)
    const grouped = {};
    allFilteredResults.forEach(r => {
        if (!grouped[r.symbol]) {
            grouped[r.symbol] = {
                symbol: r.symbol,
                indicators: [],
                total: 0, profit: 0, sold: 0, open: 0, notTraded: 0, netProfit: 0
            };
        }
        const g = grouped[r.symbol];
        const ind = r.indicator || '';
        const indDisplay = (ind === 'Short' || ind === 'Long' || ind === 'Standard') ? 'MACD_' + ind : ind;
        if (indDisplay) g.indicators.push(indDisplay);
        g.total += r.total_signals || 0;
        g.profit += r.profit_signals || 0;
        g.sold += r.sold_out_signals || 0;
        g.open += r.open_trades || 0;
        g.notTraded += r.not_traded_signals || 0;
        g.netProfit += r.net_profit_loss || 0;
    });

    const groupedArr = Object.values(grouped).map(g => {
        const successRate = (g.profit + (g.sold || 0)) > 0 ? (g.profit / (g.profit + (g.sold || 0)) * 100) : 0;
        // USE BACKEND CALCULATED netProfit - do not overwrite with static target formula
        return { ...g, successRate };
    }).sort((a, b) => b.successRate - a.successRate || a.symbol.localeCompare(b.symbol));

    const totalPages = Math.ceil(groupedArr.length / SCAN_ITEMS_PER_PAGE);
    const pagedGroups = groupedArr.slice(startIndex, startIndex + SCAN_ITEMS_PER_PAGE);

    updatePaginationControls(groupedArr.length, totalPages, new Set(groupedArr.map(g => g.symbol)).size);

    pagedGroups.forEach((g, index) => {
        const globalIndex = startIndex + index + 1;
        const row = document.createElement('tr');

        const successClass = g.successRate >= 70 ? 'success-high' : g.successRate >= 50 ? 'success-medium' : 'success-low';
        const profitClass = g.netProfit >= 0 ? 'profit' : 'loss';

        const companyInitial = g.symbol.replace('NSE:', '').charAt(0).toUpperCase();
        const avatarColors = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#6366f1'];
        const avatarColor = avatarColors[g.symbol.length % avatarColors.length];

        const indicatorBadges = g.indicators.map(i => '<span class="indicator-badge">' + i + '</span>').join(' ');
        const allIndicatorsParam = (allFilteredResults.filter(r => r.symbol === g.symbol).map(r => r.indicator)).join(',');

        row.innerHTML = '<td class="center">' + globalIndex + '</td>'
            + '<td><span class="text-sm font-black text-slate-900" data-sym="' + g.symbol.replace('NSE:', '') + '">' + g.symbol.replace('NSE:', '') + '</span>'
            + (g.indicators.length > 1 ? '<br><span class="text-[9px] text-slate-400">🔗 ' + g.indicators.length + ' indicators</span>' : '') + '</td>'
            + '<td>' + indicatorBadges + '</td>'
            + '<td class="center">' + g.total + '</td>'
            + '<td class="center profit">' + g.profit + '</td>'
            + '<td class="center sold">' + (g.sold || 0) + '</td>'
            + '<td class="center">' + g.open + '</td>'
            + '<td class="center" style="color:#d32f2f">' + g.notTraded + '</td>'
            + '<td class="center"><span class="badge ' + successClass + '">' + g.successRate.toFixed(1) + '%</span></td>'
            + '<td class="center ' + profitClass + '"><strong>' + (g.netProfit >= 0 ? '+' : '') + g.netProfit.toFixed(2) + '%</strong></td>'
            + '<td class="center"><a href="/performance-detail?symbol=' + encodeURIComponent(g.symbol) + '&indicator=' + encodeURIComponent(allIndicatorsParam) + '&target=' + currentScanParams.target + '&days=' + currentScanParams.holdingDays + '&to_date=' + (currentScanParams.toDate || '') + '" class="btn-view" target="_blank">VIEW ALL</a>'
            + (window._perfLatestDate && g.buyDate === window._perfLatestDate ? ' <button class="btn-buy" onclick="addToPortfolio(\'' + g.symbol.replace(/'/g, "\\'") + '\',\'' + g.indicators.join(",").replace(/'/g, "\\'") + '\', this)">' + 'BUY</button>' : '') + '</td>';

        tbody.appendChild(row);
    });
}

function renderGroupedResults(groups, tbody, startIndex) {
    groups.forEach((group, index) => {
        const globalIndex = startIndex + index + 1;
        const profit = group.profit_signals || 0;
        const sold = (group.sold_out_signals || 0) + (group.loss_signals || 0);
        const total = group.total_signals || 0;

        const completedSignals = profit + sold;
        const successRate = completedSignals > 0 ? (profit / completedSignals * 100) : 0;

        let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
        if (successRate >= 70) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
        else if (successRate >= 50) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

        const symbolClean = group.symbol.replace(/^NSE:/i, '');
        const avatarColor = ['bg-blue-500', 'bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500'][symbolClean.length % 5];

        const matchedIndicatorsParam = group.indicators.map(ind => ind.indicator).join(',');
        const viewUrl = `/performance-detail?symbol=${encodeURIComponent(group.symbol)}&indicator=${encodeURIComponent(matchedIndicatorsParam)}&target=${currentScanParams.target}&days=${currentScanParams.holdingDays}&to_date=${currentScanParams.toDate || ''}`;

        const mainRow = document.createElement('tr');
        mainRow.className = "group hover:bg-slate-50/50 transition-colors";

        mainRow.innerHTML = `
            <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">#${globalIndex}</td>
            <td class="py-1 px-3">
                <span class="text-sm font-black text-slate-900 company-name" data-sym="${symbolClean}">${symbolClean}</span>
            </td>
            <td class="py-1 px-3">
                <div class="flex flex-wrap gap-1">
                    ${group.indicators.slice(0, 2).map(ind => `<span class="px-2 py-0.5 bg-slate-100 rounded-md text-[9px] font-bold text-slate-600 border border-slate-200">${ind.indicator}</span>`).join('')}
                    ${group.indicators.length > 2 ? `<span class="px-2 py-0.5 bg-primary/10 rounded-md text-[9px] font-black text-primary border border-primary/20">+${group.indicators.length - 2}</span>` : ''}
                </div>
            </td>
            <td class="py-2 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${total}</td>
            <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${profit}</td>
            <td class="py-2 px-3 text-center">
                <span class="px-3 py-1 rounded-full text-[11px] font-black border ${rateColor}">
                    ${successRate.toFixed(1)}%
                </span>
            </td>
            <td class="py-1 px-3 text-right">
                <a href="${viewUrl}" target="_blank" onclick="event.stopPropagation()" class="btn-view inline-flex items-center justify-center h-7 px-3 bg-white border border-slate-200 rounded-lg text-[10px] font-black uppercase tracking-widest text-slate-600 hover:bg-primary hover:text-white hover:border-primary transition-all shadow-sm">
                    View Matrix
                </a>
            </td>
        `;
        mainRow.classList.add('data-table-row');
        tbody.appendChild(mainRow);
    });
}

// Re-sort ungrouped results so same-company rows are adjacent, preserving overall rank order
function sortUngroupedByCompany(results) {
    const symbolRank = {};
    results.forEach((r, i) => {
        if (!(r.symbol in symbolRank)) symbolRank[r.symbol] = i;
    });
    return [...results].sort((a, b) => {
        const rankDiff = symbolRank[a.symbol] - symbolRank[b.symbol];
        if (rankDiff !== 0) return rankDiff;
        return results.indexOf(a) - results.indexOf(b);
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
                // Success rate = profit / (profit + sold)
                {
                    const aP = a.profit_signals || 0;
                    const aS = a.sold_out_signals || 0;
                    const aC = aP + aS;
                    valA = aC > 0 ? aP / aC : 0;

                    const bP = b.profit_signals || 0;
                    const bS = b.sold_out_signals || 0;
                    const bC = bP + bS;
                    valB = bC > 0 ? bP / bC : 0;
                }
                break;
            case 'netProfit':
                valA = typeof a.total_net_profit !== 'undefined' ? a.total_net_profit : (a.net_profit_loss || 0);
                valB = typeof b.total_net_profit !== 'undefined' ? b.total_net_profit : (b.net_profit_loss || 0);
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

    let total = 0, profit = 0, sold = 0, open = 0, nt = 0, totalSumPL = 0, totalCompleted = 0;

    results.forEach(r => {
        const isGrouped = typeof r.total !== 'undefined';
        const p = isGrouped ? (r.profit || 0) : (r.profit_signals || 0);
        const s = isGrouped ? (r.sold || 0) : (r.sold_out_signals || 0);
        
        total += isGrouped ? (r.total || 0) : (r.total_signals || 0);
        profit += p;
        sold += s;
        open += isGrouped ? (r.open || 0) : (r.open_trades || 0);
        nt += isGrouped ? (r.notTraded || 0) : (r.not_traded_signals || 0);
        
        // Sum the row-level average P/L (netProfit in groupedArr, net_profit_loss in raw results)
        if (isGrouped) {
            totalSumPL += (r.netProfit || 0);
        } else {
            // For raw results, if completed, P/L is already the single trade's P/L
            const comp = p + s;
            if (comp > 0) totalSumPL += (r.net_profit_loss || 0);
        }
    });

    const totalPL = totalSumPL;

    const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    setEl('rb-total', total);
    setEl('rb-profit', profit);
    setEl('rb-sold', sold);
    setEl('rb-open', open);
    setEl('rb-nt', nt);

    const plEl = document.getElementById('rb-pl');
    const plBadge = document.getElementById('rb-pl-badge');
    if (plEl) {
        const plRounded = Math.round(totalPL * 100) / 100;
        plEl.textContent = (plRounded >= 0 ? '+' : '') + plRounded.toFixed(2) + '%';
        if (plBadge) {
            plBadge.className = 'rbadge ' + (plRounded >= 0 ? 'rbadge-pl-pos' : 'rbadge-pl-neg');
            plBadge.style.display = '';
        }
    }

    badgesEl.style.display = 'flex'; // always visible — shows zeros when no results match
}

function updatePaginationControls(totalResults, totalPages, uniqueCompanies) {
    const paginationInfo = document.getElementById('paginationInfo');
    const paginationButtons = document.getElementById('paginationButtons');
    const paginationBottomButtons = document.getElementById('paginationBottomButtons');
    const signalCountFilter = document.getElementById('signalCountFilter');

    if (!paginationInfo || !paginationButtons) return;

    if (totalResults === 0) {
        const dateVal = document.getElementById('scannerToDate') ? document.getElementById('scannerToDate').value : '';
        const dateMsg = dateVal ? ` for ${dateVal}` : '';
        paginationInfo.innerHTML = `<span class="bg-rose-50 text-rose-600 px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border border-rose-100">No company signals found</span>`;
        paginationButtons.innerHTML = '';
        if (paginationBottomButtons) paginationBottomButtons.innerHTML = '';
        if (signalCountFilter) signalCountFilter.style.display = 'none';
        return;
    }

    if (signalCountFilter) signalCountFilter.style.display = '';

    const startIndex = (currentScanPage - 1) * SCAN_ITEMS_PER_PAGE + 1;
    const endIndex = Math.min(currentScanPage * SCAN_ITEMS_PER_PAGE, totalResults);

    let label;
    if (window._perfCountMode === 'assets') {
        const indRows = window._perfIndicatorRows;
        const indNote = indRows ? ` · ${indRows} indicator rows` : '';
        label = `Showing ${startIndex}-${endIndex} of <strong>${totalResults}</strong> Assets${indNote}`;
    } else {
        const companyNote = uniqueCompanies && uniqueCompanies !== totalResults
            ? ` <span class="text-primary font-black ml-1">(${uniqueCompanies} Assets)</span>`
            : '';
        label = `Showing ${startIndex}-${endIndex} of ${totalResults} Signal events${companyNote}`;
    }
    paginationInfo.innerHTML = label;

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
    // Enrichment removed — data from /api/performance-scan is already complete and correct.
    // Previously this called /api/scanner/analyze per row causing thousands of requests.
}

async function enrichGroupedStats(groups) {
    // Grouped view shows raw sums (matching the detail page table).
    // No enrichment needed — stats are already computed as raw sums in groupResultsByCompany.
}

function groupResultsByCompany(results) {
    const grouped = {};

    results.forEach(result => {
        if (!grouped[result.symbol]) {
            grouped[result.symbol] = {
                symbol: result.symbol,
                indicators: [],
                total_signals: 0,
                profit_signals: 0,
                loss_signals: 0,
                sold_out_signals: 0,
                open_trades: 0,
                not_traded_signals: 0,
                executed_signals: 0,
                max_success_rate: 0,
                total_net_profit: 0
            };
        }

        const group = grouped[result.symbol];
        group.indicators.push({
            indicator: result.indicator,
            total_signals: result.total_signals,
            profit_signals: result.profit_signals,
            loss_signals: result.loss_signals,
            sold_out_signals: result.sold_out_signals || 0,
            open_trades: result.open_trades,
            not_traded_signals: result.not_traded_signals,
            executed_signals: result.executed_signals,
            success_rate: result.success_rate,
            net_profit_loss: result.net_profit_loss,
            date_pl_map: result.date_pl_map || {},
            date_result_map: result.date_result_map || {}
        });

        // Raw sums (will be overridden below if date maps are available)
        group.total_signals += result.total_signals;
        group.not_traded_signals += (result.not_traded_signals || 0);
        group.open_trades += result.open_trades;
        group.executed_signals += (result.executed_signals || 0);
        group.max_success_rate = Math.max(group.max_success_rate, result.success_rate || 0);
    });

    // Intersection + dedup: only keep dates where ALL indicators fired together
    // COMPLETED result strings correspond to TradeStatus: DONE(4), SOLD_OUT(9), CLOSED(7), SOLD(5)
    function _isCompleted(res) {
        return res === 'SUCCESS' || res === 'SOLD_OUT' || res === 'FAIL';
    }
    Object.values(grouped).forEach(group => {

        let hasDateMaps = false;
        group.indicators.forEach(ind => {
            if (Object.keys(ind.date_pl_map || {}).length > 0) hasDateMaps = true;
        });

        if (hasDateMaps && group.indicators.length > 1) {
            // INTERSECTION: only dates where every indicator has a date_pl_map entry
            let commonDates = null;
            group.indicators.forEach(ind => {
                const dates = new Set(Object.keys(ind.date_pl_map || {}));
                if (commonDates === null) {
                    commonDates = dates;
                } else {
                    commonDates = new Set([...commonDates].filter(d => dates.has(d)));
                }
            });
            if (!commonDates) commonDates = new Set();

            // Among common dates, pick best result per date across all indicators
            const mergedPL = {};
            const mergedRes = {};
            group.indicators.forEach(ind => {
                const plMap = ind.date_pl_map || {};
                const resMap = ind.date_result_map || {};
                commonDates.forEach(date => {
                    if (!(date in plMap)) return;
                    const pl = plMap[date];
                    const res = resMap[date] || (pl > 0 ? 'SUCCESS' : 'FAIL');
                    if (!(date in mergedPL)) {
                        mergedPL[date] = pl; mergedRes[date] = res;
                    } else {
                        const exRes = mergedRes[date];
                        if (_isCompleted(res) && !_isCompleted(exRes)) {
                            mergedPL[date] = pl; mergedRes[date] = res;
                        } else if (_isCompleted(res) && _isCompleted(exRes) && pl > mergedPL[date]) {
                            mergedPL[date] = pl; mergedRes[date] = res;
                        } else if (res === 'OPEN' && exRes === 'NOT_TRADED') {
                            mergedPL[date] = pl; mergedRes[date] = res;
                        }
                    }
                });
            });

            let profit = 0, loss = 0, sold = 0, open = 0, notTraded = 0;
            Object.entries(mergedRes).forEach(([date, res]) => {
                if (res === 'SUCCESS') profit++;
                else if (res === 'FAIL') loss++;
                else if (res === 'SOLD_OUT') sold++;
                else if (res === 'OPEN') open++;
                else if (res === 'NOT_TRADED') notTraded++;
            });
            group.profit_signals = profit;
            group.loss_signals = loss;
            group.sold_out_signals = sold;
            group.open_trades = open;
            group.not_traded_signals = notTraded;
            group.total_signals = Object.keys(mergedRes).length;
            group.total_net_profit = Math.round(
                Object.entries(mergedPL).reduce((s, [date, pl]) => {
                    return _isCompleted(mergedRes[date]) ? s + pl : s;
                }, 0) * 100
            ) / 100;

        } else if (hasDateMaps && group.indicators.length === 1) {
            // Single indicator — use all its dates
            const ind = group.indicators[0];
            const plMap = ind.date_pl_map || {};
            const resMap = ind.date_result_map || {};
            let profit = 0, loss = 0, sold = 0, open = 0, notTraded = 0, totalPL = 0;
            Object.entries(plMap).forEach(([date, pl]) => {
                const res = resMap[date] || (pl > 0 ? 'SUCCESS' : 'FAIL');
                if (res === 'SUCCESS') { profit++; totalPL += pl; }
                else if (res === 'FAIL') { loss++; totalPL += pl; }
                else if (res === 'SOLD_OUT') { sold++; totalPL += pl; }
                else if (res === 'OPEN') { open++; }
                else if (res === 'NOT_TRADED') { notTraded++; }
            });
            group.profit_signals = profit;
            group.loss_signals = loss;
            group.sold_out_signals = sold;
            group.open_trades = open;
            group.not_traded_signals = notTraded;
            group.total_signals = Object.keys(plMap).length;
            group.total_net_profit = Math.round(totalPL * 100) / 100;

        } else {
            // Fallback: raw sums (no date maps available)
            group.profit_signals = group.indicators.reduce((s, i) => s + (i.profit_signals || 0), 0);
            group.loss_signals = group.indicators.reduce((s, i) => s + (i.loss_signals || 0), 0);
            group.sold_out_signals = group.indicators.reduce((s, i) => s + (i.sold_out_signals || 0), 0);
            group.open_trades = group.indicators.reduce((s, i) => s + (i.open_trades || 0), 0);
            group.not_traded_signals = group.indicators.reduce((s, i) => s + (i.not_traded_signals || 0), 0);
            group.total_signals = group.indicators.reduce((s, i) => s + (i.total_signals || 0), 0);
            group.total_net_profit = Math.round(
                group.indicators.reduce((sum, ind) => sum + (ind.net_profit_loss || 0), 0) * 100
            ) / 100;
        }

        const completedTotal = group.profit_signals + (group.sold_out_signals || 0);
        group.max_success_rate = completedTotal > 0 ? (group.profit_signals / completedTotal * 100) : 0;
    });

    return Object.values(grouped);
}

function applySearchFilter(results, isGroupMode = false, skipMinSuccess = false) {
    // Get selected indicators for client-side filtering
    const selectedIndicators = getSelectedIndicators();
    const allIndicators = ['SMA5', 'SMA10', 'SMA20', 'SMA50', 'SMA100', 'SMA200',
        'RSI7', 'RSI14', 'RSI21', 'RSI50', 'RSI80',
        'BB10_Lower', 'BB20_Lower', 'BB50_Lower', 'BB100_Lower',
        'Short', 'Long', 'Standard',
        'STOCH5', 'STOCH9', 'STOCH14', 'STOCH21', 'STOCH50'];
    const filterByIndicator = !isGroupMode && selectedIndicators.length > 0 && selectedIndicators.length < allIndicators.length;

    return results.filter(result => {
        // Indicator filter (only applies to individual indicators, not groups)
        if (filterByIndicator) {
            const ind = result.indicator || '';
            if (!selectedIndicators.includes(ind)) return false;
        }

        // Min success % filter
        if (minSuccessFilter > 0 && !skipMinSuccess) {
            // Consistent success rate calculation
            const profit = result.profit_signals || 0;
            const loss = result.loss_signals || 0;
            const sold = result.sold_out_signals || 0;

            const completed = profit + sold;
            const rate = completed > 0 ? (profit / completed * 100) : 0;

            if (rate < minSuccessFilter) return false;
        }

        // Search term filter
        if (!currentSearchTerm) return true;

        const term = currentSearchTerm.toLowerCase();
        // Strip NSE: prefix for more forgiving symbol search
        const symbol = (result.symbol || '').toLowerCase().replace('nse:', '');
        const symbolFull = (result.symbol || '').toLowerCase();

        // Match symbol
        if (symbol.includes(term) || symbolFull.includes(term)) return true;

        // Match indicator names
        if (isGroupMode && result.indicators) {
            return result.indicators.some(ind => (ind.indicator || '').toLowerCase().includes(term));
        } else {
            const indicator = (result.indicator || '').toLowerCase();
            return indicator.includes(term);
        }
    });
}

function resetForm() {
    document.getElementById('scannerTarget').value = '5';
    document.getElementById('holdingDays').value = '20';
    clearAllIndicators(); // reset multi-select to "All"

    const today = new Date();
    document.getElementById('scannerToDate').valueAsDate = today;

    // Reset fromDate to latest trading date
    fetch('/api/summary')
        .then(r => r.json())
        .then(data => {
            const fromDateEl = document.getElementById('scannerFromDate');
            if (data && data.date) {
                fromDateEl.value = data.date;
            } else {
                const fallback = new Date();
                fallback.setDate(fallback.getDate() - 1);
                fromDateEl.valueAsDate = fallback;
            }
        })
        .catch(() => {
            const fallback = new Date();
            fallback.setDate(fallback.getDate() - 1);
            document.getElementById('scannerFromDate').valueAsDate = fallback;
        });

    document.getElementById('scannerResults').style.display = 'none';
    allScanResults = [];
    cachedScanData = null;
    cacheTimestamp = null;
    currentSortBy = 'success';
    perfBestIndicatorOnly = false;
    perfSellSignalOnly = false;
    perfSellSignalSymbols = new Set();
    perfSellSignalCacheKey = null;
    const bestChk = document.getElementById('perfBestIndicatorOnly');
    if (bestChk) bestChk.checked = false;
    const sellChk = document.getElementById('perfSellSignalOnly');
    if (sellChk) sellChk.checked = false;

    showNotification('Form reset to defaults', 'info');
}

async function clearCache() {
    try {
        // Clear client-side cache first
        const hadClientCache = cachedScanData !== null;
        cachedScanData = null;
        cacheTimestamp = null;


        const response = await fetch('/api/clear-scanner-cache', {
            method: 'POST'
        });
        const data = await response.json();

        if (data.success) {
            const message = hadClientCache
                ? 'Both client and server cache cleared successfully'
                : data.message;
            showNotification(message, 'success');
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
        return;
    }

    const now = Date.now();
    const age = Math.round((now - cacheTimestamp) / 1000);
    const ttl = Math.round(CACHE_TTL / 1000);
    const remaining = Math.max(0, ttl - age);

}

// Make it available globally for debugging
window.getCacheStatus = getCacheStatus;

// Initialize on page load
document.addEventListener('DOMContentLoaded', function () {
    const scanBtn = document.getElementById('scanBtn');
    const resetBtn = document.getElementById('resetBtn');
    const clearCacheBtn = document.getElementById('clearCacheBtn');

    // Set toDate to today always
    const today = new Date();
    document.getElementById('scannerToDate').valueAsDate = today;

    // Set fromDate to latest trading date from DB (dynamic), fallback to today-1
    const fromDateEl = document.getElementById('scannerFromDate');
    fetch('/api/summary')
        .then(r => r.json())
        .then(data => {
            if (data && data.date) {
                // data.date is "YYYY-MM-DD" string
                fromDateEl.value = data.date;
                window._perfLatestDate = data.date;
            } else {
                const fallback = new Date();
                fallback.setDate(fallback.getDate() - 1);
                fromDateEl.valueAsDate = fallback;
            }
            // Auto-run scan after dates are set
            performScanFast();
        })
        .catch(() => {
            const fallback = new Date();
            fallback.setDate(fallback.getDate() - 1);
            fromDateEl.valueAsDate = fallback;
            // Auto-run even on error
            performScanFast();
        });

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

    // Min volume is applied by /api/performance-scan, so changing it needs a fresh scan.
    const minVolumeInput = document.getElementById('minVolumeFilter');
    if (minVolumeInput) {
        const rerunVolumeScan = () => {
            let val = parseFloat(minVolumeInput.value) || 0;
            if (val < 0) val = 0;
            minVolumeInput.value = String(val);
            currentScanPage = 1;
            performScanFast();
        };
        minVolumeInput.addEventListener('change', rerunVolumeScan);
        minVolumeInput.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                rerunVolumeScan();
                minVolumeInput.blur();
            }
        });
    }

    const bestIndicatorChk = document.getElementById('perfBestIndicatorOnly');
    if (bestIndicatorChk) {
        bestIndicatorChk.addEventListener('change', async function () {
            perfBestIndicatorOnly = this.checked;
            currentScanPage = 1;
            if (perfBestIndicatorOnly && currentScanParams.target && allScanResults.length > 0) {
                const symbolKeys = Array.from(new Set(allScanResults.map(r => normalizePerfSymbol(r.symbol)).filter(Boolean)));
                const symbolsKey = symbolKeys.join(',');
                const bestKey = `${currentScanParams.target}_${currentScanParams.holdingDays}_${symbolsKey}`;
                if (perfBestIndicatorCacheKey !== bestKey) {
                    try {
                        showPerfLoading('Loading best indicator highlight...');
                        await loadPerfBestIndicators(currentScanParams.target, currentScanParams.holdingDays, symbolKeys);
                    } finally {
                        hidePerfLoading();
                    }
                }
            }
            if (allScanResults.length > 0) displayScanResults(allScanResults, false);
        });
    }

    const sellSignalChk = document.getElementById('perfSellSignalOnly');
    if (sellSignalChk) {
        sellSignalChk.addEventListener('change', async function () {
            perfSellSignalOnly = this.checked;
            currentScanPage = 1;
            if (allScanResults.length > 0) {
                const symbolKeys = Array.from(new Set(allScanResults.map(r => normalizePerfSymbol(r.symbol)).filter(Boolean)));
                const symbolsKey = symbolKeys.join(',');
                const sellKey = `${currentScanParams.target}_${currentScanParams.holdingDays}_${currentScanParams.fromDate || ''}_${currentScanParams.toDate || ''}_${currentScanParams.indicator || 'ALL'}_${symbolsKey}`;
                if (perfSellSignalOnly && currentScanParams.target && perfSellSignalCacheKey !== sellKey) {
                    try {
                        showPerfLoading('Loading sell signal map...');
                        await loadPerfSellSignals(
                            currentScanParams.target,
                            currentScanParams.holdingDays,
                            currentScanParams.fromDate || '',
                            currentScanParams.toDate || '',
                            currentScanParams.indicator || 'ALL',
                            symbolKeys
                        );
                    } finally {
                        hidePerfLoading();
                    }
                }
                displayScanResults(allScanResults, false);
            }
        });
    }

    // Setup view toggle (3-way: ungroup / simple-group / full-group)
    // Apply initial checked state on load
    const checkedViewMode = document.querySelector('input[name="viewMode"]:checked');
    if (checkedViewMode) {
        isGroupedView = checkedViewMode.value === 'full';
        isSimpleGroupView = checkedViewMode.value === 'simple';
    } else {
        // No toggle present — default to full group
        isGroupedView = true;
        isSimpleGroupView = false;
    }
    document.querySelectorAll('input[name="viewMode"]').forEach(radio => {
        radio.addEventListener('change', function () {
            isGroupedView = this.value === 'full';
            isSimpleGroupView = this.value === 'simple';
            currentScanPage = 1;
            if (allScanResults.length > 0) {
                displayScanResults(allScanResults, false);
            }
        });
    });

    // Legacy checkbox fallback
    const groupByCheckbox = document.getElementById('groupByCompany');
    if (groupByCheckbox) {
        groupByCheckbox.addEventListener('change', function () {
            isGroupedView = this.checked;
            isSimpleGroupView = false;
            currentScanPage = 1;
            if (allScanResults.length > 0) {
                displayScanResults(allScanResults, false);
            }
        });
    }

    // Auto-run on page load — after dates are set via fetch above
    // performScanFast is called inside the fetch .then() so dates are ready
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

// ── Portfolio: Buy Modal ──────────────────────────────────
let _buyModalState = {};

function addToPortfolio(symbol, indicator, btn = null) {
    const priceData = getPerfLatestPriceData(symbol);
    const latestPrice = priceData ? parseFloat(priceData.price) : null;

    if (!btn && typeof event !== 'undefined' && event?.target) {
        btn = event.target;
    }
    _buyModalState = { symbol, indicator, btn };

    // Populate modal
    document.getElementById('bm-symbol').textContent = symbol.replace('NSE:', 'NSE: ');
    document.getElementById('bm-indicator').textContent = indicator.split(',').join(' · ');
    document.getElementById('bm-current-price').textContent = latestPrice ? '₹' + latestPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';

    const priceInput = document.getElementById('bm-price');
    priceInput.value = latestPrice ? latestPrice.toFixed(2) : '';

    document.getElementById('bm-qty').value = '1';
    updateBuyTotal();

    // Show modal
    const modal = document.getElementById('buyModal');
    modal.style.display = 'flex';
    priceInput.focus();
    priceInput.select();
}

function updateBuyTotal() {
    const price = parseFloat(document.getElementById('bm-price').value) || 0;
    const qty = parseInt(document.getElementById('bm-qty').value) || 0;
    const total = price * qty;
    document.getElementById('bm-total').textContent = '₹' + total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function closeBuyModal() {
    document.getElementById('buyModal').style.display = 'none';
    // Always reset confirm button so next open works
    const confirmBtn = document.getElementById('bm-confirm');
    if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = '🛒 Add to Portfolio';
    }
    _buyModalState = {};
}

// Close on backdrop click
document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('buyModal').addEventListener('click', function (e) {
        if (e.target === this) closeBuyModal();
    });
    document.getElementById('bm-price').addEventListener('input', updateBuyTotal);
    document.getElementById('bm-qty').addEventListener('input', updateBuyTotal);
});

async function confirmBuy() {
    const { symbol, indicator, btn } = _buyModalState;
    if (!symbol) return;

    const price = parseFloat(document.getElementById('bm-price').value);
    const qty = parseInt(document.getElementById('bm-qty').value) || 1;

    if (!price || price <= 0) {
        document.getElementById('bm-price').style.borderColor = '#ef4444';
        document.getElementById('bm-price').focus();
        return;
    }

    const confirmBtn = document.getElementById('bm-confirm');
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Adding...';

    try {
        const resp = await fetch('/api/portfolio/add', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                symbol,
                indicator,
                buy_price: price,
                quantity: qty,
                target_pct: parseFloat(currentScanParams.target) || null,
                holding_days: parseInt(currentScanParams.holdingDays) || null
            })
        });
        const data = await resp.json();

        if (data.success) {
            closeBuyModal();
            if (btn) { btn.textContent = '✓ Added'; btn.style.background = '#10b981'; }
            // showNotification(`${symbol.replace('NSE:', '')} added @ ₹${price.toFixed(2)} × ${qty}`, 'success');
        } else if (data.duplicate) {
            closeBuyModal();
            if (btn) { btn.textContent = 'BUY'; btn.disabled = false; }
            showNotification(data.message, 'warning');
        } else if (resp.status === 401) {
            closeBuyModal();
            showNotification('Please login to add to portfolio', 'warning');
            if (btn) { btn.textContent = 'BUY'; btn.disabled = false; }
        } else {
            showNotification('Failed: ' + (data.error || 'Unknown error'), 'error');
            confirmBtn.disabled = false;
            confirmBtn.textContent = '🛒 Add to Portfolio';
        }
    } catch (e) {
        showNotification('Error: ' + e.message, 'error');
        confirmBtn.disabled = false;
        confirmBtn.textContent = '🛒 Add to Portfolio';
    }
}
window.addToPortfolio = addToPortfolio;
window.closeBuyModal = closeBuyModal;
window.confirmBuy = confirmBuy;

// =========================================================
// SHARE PRICE FILTER — Performance Page
// =========================================================
let perfLatestPrices = {};

async function loadPerfLatestPrices(symbols) {
    try {
        const resp = await fetch('/api/latest-prices', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ symbols })
        });
        const loaded = await resp.json();
        perfLatestPrices = {};
        if (!loaded || typeof loaded !== 'object') {
            console.warn('[PERF PRICE LOAD] invalid response, expected object');
            return;
        }
        for (const key in loaded) {
            if (!Object.prototype.hasOwnProperty.call(loaded, key)) continue;
            const data = loaded[key];
            const normalizedKey = normalizePerfSymbol(key);
            perfLatestPrices[key] = data;
            if (normalizedKey) {
                perfLatestPrices[normalizedKey] = data;
                perfLatestPrices[normalizedKey.replace(/\s+/g, '')] = data;
            }
        }
        console.log('[PERF PRICE LOAD] loaded keys=', Object.keys(perfLatestPrices).slice(0, 50));
    } catch (e) {
        console.error('[PERF PRICE] Failed to load prices:', e);
    }
}

function applyPerfPriceFilter() {
    currentScanPage = 1;
    displayScanResults(allScanResults, false);
}

function filterByPerfPrice(results) {
    const minEl = document.getElementById('perfPriceMin');
    const maxEl = document.getElementById('perfPriceMax');
    const minVal = minEl && minEl.value !== '' ? parseFloat(minEl.value) : null;
    const maxVal = maxEl && maxEl.value !== '' ? parseFloat(maxEl.value) : null;

    if (minVal === null && maxVal === null) return results;

    return results.filter(r => {
        const p = r.entry_price != null
            ? parseFloat(r.entry_price)
            : parseFloat(getPerfLatestPriceData(r.symbol)?.price);
        if (!Number.isFinite(p)) return false;
        if (minVal !== null && p < minVal) return false;
        if (maxVal !== null && p > maxVal) return false;
        return true;
    });
}
window.applyPerfPriceFilter = applyPerfPriceFilter;
