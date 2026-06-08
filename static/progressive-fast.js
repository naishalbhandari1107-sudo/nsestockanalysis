// FAST VERSION - Loads all results at once
let allResults = [];
let ungroupedResults = []; // Store original ungrouped results for fast toggling
let lastDashboardTarget = null;
let lastDashboardDays = null;
let currentDisplayedResults = []; // Track what's currently being displayed
let dashboardCurrentPage = 1;
const ITEMS_PER_PAGE = 50;
let selectedIndicators = [];
let latestPrices = {}; // Store latest prices for all symbols

function getBuyPriceTag(result) {
    const apiBuyPrice = result && typeof result.buyPrice === 'number' ? result.buyPrice : null;
    const latestPrice = result && latestPrices && latestPrices[result.symbol] ? latestPrices[result.symbol].price : null;
    const price = Number.isFinite(apiBuyPrice) ? apiBuyPrice : latestPrice;
    if (typeof price !== 'number' || !Number.isFinite(price)) return '';
    return ` <span style="font-size:0.76em;color:#0f766e;font-weight:600;">(Buy: ₹${price.toFixed(2)})</span>`;
}

function getPriceChip(symbol) {
    const priceData = latestPrices && latestPrices[symbol];
    if (!priceData || !priceData.price) return '';
    const price = parseFloat(priceData.price);
    if (!Number.isFinite(price)) return '';
    return `<span class="text-[10px] font-bold text-emerald-600">₹${price.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})}</span>`;
}

function formatIndicatorLabel(indicator) {
    if (indicator === 'Short' || indicator === 'Long' || indicator === 'Standard') {
        return `MACD_${indicator}`;
    }
    return indicator;
}

async function analyzeDashboardFast() {
    const target = document.getElementById('dashboardTarget').value;
    const days = document.getElementById('dashboardDays').value;

    if (target === '' || target === null || !days) {
        showNotification('Fill target and days', 'warning');
        return;
    }

    // Force re-fetch if parameters changed
    if (target !== lastDashboardTarget || days !== lastDashboardDays) {
        ungroupedResults = [];
    }

    // If full data already loaded, just re-filter client-side — never re-fetch
    if (ungroupedResults && ungroupedResults.length > 0) {
        applyAllFilters();
        return;
    }

    try {
        allResults = [];
        dashboardCurrentPage = 1;

        document.getElementById('loadingState').classList.remove('hidden');
        document.getElementById('resultsSection').classList.add('hidden');

        const startTime = performance.now();

        // Always fetch ALL data — filtering is done client-side
        const url = `/api/analyze-progressive?target=${target}&days=${days}`;

        // Load ALL results in ONE request
        const response = await fetch(url);
        const data = await response.json();

        if (data.error) {
            showError('Analysis failed: ' + data.error);
            document.getElementById('loadingState').classList.add('hidden');
            return;
        }

        allResults = data.results || [];

        // Show cache status
        if (data.cached) {
        } else {
        }

        // Hide loading, show results
        document.getElementById('loadingState').classList.add('hidden');
        document.getElementById('resultsSection').classList.remove('hidden');

        // Update tracking variables
        lastDashboardTarget = target;
        lastDashboardDays = days;

        // Apply sorting to all results
        let filteredResults = applySmartSorting(allResults);
        allResults = filteredResults;

        // Store ungrouped results for fast toggling
        ungroupedResults = [...allResults];

        // Load prices FIRST, then apply filters
        await loadLatestPrices();

        // Enable price filter after first successful analysis
        enablePriceFilter();

        // ALWAYS apply all filters (handles grouped/ungrouped mode)
        applyAllFilters();

        const endTime = performance.now();
        const totalTime = ((endTime - startTime) / 1000).toFixed(2);

        // Calculate average success rate
        const avgSuccessRate = allResults.length > 0
            ? (allResults.reduce((sum, r) => sum + r.successRate, 0) / allResults.length).toFixed(2)
            : 0;

    } catch (error) {
        showError('Analysis failed: ' + error.message);
        console.error('ERROR:', error);
        document.getElementById('loadingState').classList.add('hidden');
    }
}

function filterExistingDashboardData(selectedFilterOptions) {
    if (!allResults || allResults.length === 0) {
        return;
    }

    // If "all" is selected or nothing selected, show all
    if (selectedFilterOptions.includes('all') || selectedFilterOptions.length === 0) {
        ungroupedResults = allResults;
        applyAllFilters();
    
        return;
    }

    // Filter to only selected indicators
    const filteredResults = allResults.filter(result => {
        let resultIndicator = result.indicator;

        // Handle MACD naming
        if (resultIndicator === 'Short' || resultIndicator === 'Long' || resultIndicator === 'Standard') {
            resultIndicator = `MACD_${resultIndicator}`;
        }

        // Check if this indicator is in the selected list
        return selectedFilterOptions.some(sel => {
            // Handle MACD_ prefix in selection
            if (sel.startsWith('MACD_')) {
                return resultIndicator === sel;
            }
            return resultIndicator === sel || result.indicator === sel;
        });
    });

    // Re-render with filtered data
    dashboardCurrentPage = 1; // Reset to page 1
    // Route through applyAllFilters to respect grouped mode
    ungroupedResults = filteredResults;
    applyAllFilters();

    showNotification(`Filtered to ${filteredResults.length} signal(s) from ${selectedFilterOptions.length} indicator(s)`, 'success');
}

// Filter companies by minimum number of signals
function applyMinSignalsFilter(results, minSignals) {
    if (minSignals <= 1) return results;

    // Count how many times each symbol appears in the FULL ungrouped dataset
    // (not just the filtered subset) so indicator filtering doesn't affect the count
    const symbolCounts = {};
    const source = ungroupedResults || results;
    source.forEach(result => {
        symbolCounts[result.symbol] = (symbolCounts[result.symbol] || 0) + 1;
    });

    return results.filter(result => symbolCounts[result.symbol] >= minSignals);
}

function applySmartSorting(results) {
    // Smart sorting logic from progressive.js
    const symbolCounts = {};
    results.forEach(result => {
        symbolCounts[result.symbol] = (symbolCounts[result.symbol] || 0) + 1;
    });

    const symbolGroups = {};
    const singleResults = [];

    results.forEach(result => {
        if (symbolCounts[result.symbol] > 1) {
            if (!symbolGroups[result.symbol]) {
                symbolGroups[result.symbol] = [];
            }
            symbolGroups[result.symbol].push(result);
        } else {
            singleResults.push(result);
        }
    });

    Object.keys(symbolGroups).forEach(symbol => {
        symbolGroups[symbol].sort((a, b) => {
            const rateA = a.successRate || 0;
            const rateB = b.successRate || 0;
            return rateB - rateA;
        });
    });

    const groupsWithMaxRate = Object.keys(symbolGroups).map(symbol => ({
        symbol: symbol,
        results: symbolGroups[symbol],
        maxRate: Math.max(...symbolGroups[symbol].map(r => r.successRate || 0))
    }));

    groupsWithMaxRate.sort((a, b) => {
        if (b.maxRate !== a.maxRate) return b.maxRate - a.maxRate;
        return a.symbol.localeCompare(b.symbol);
    });

    singleResults.sort((a, b) => {
        const rateA = a.successRate || 0;
        const rateB = b.successRate || 0;
        if (rateB !== rateA) return rateB - rateA;
        return a.symbol.localeCompare(b.symbol);
    });

    const sorted = [];
    let groupIndex = 0;
    let singleIndex = 0;

    while (groupIndex < groupsWithMaxRate.length || singleIndex < singleResults.length) {
        const groupMaxRate = groupIndex < groupsWithMaxRate.length ? groupsWithMaxRate[groupIndex].maxRate : -1;
        const singleRate = singleIndex < singleResults.length ? (singleResults[singleIndex].successRate || 0) : -1;

        if (groupMaxRate >= singleRate && groupIndex < groupsWithMaxRate.length) {
            sorted.push(...groupsWithMaxRate[groupIndex].results);
            groupIndex++;
        } else if (singleIndex < singleResults.length) {
            sorted.push(singleResults[singleIndex]);
            singleIndex++;
        } else {
            break;
        }
    }

    return sorted;
}

function displayResults(results, target, days) {
    const container = document.getElementById('resultsContainer');
    currentDisplayedResults = results;

    const totalPages = Math.ceil(results.length / ITEMS_PER_PAGE);
    const startIndex = (dashboardCurrentPage - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;
    const paginatedResults = results.slice(startIndex, endIndex);

    let html = '';

    // Summary Info Header
    const filterInfo = selectedIndicators.length > 0 ? ` (${selectedIndicators.length} active)` : '';
    html += `<div class="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
        <div class="flex items-center gap-4">
            <span class="bg-slate-100 text-slate-800 px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border border-slate-200">
                ${results.length} Signals Found ${filterInfo}
            </span>
        </div>
        <div class="flex items-center gap-3 text-xs font-bold text-slate-500">
            <span>Page ${dashboardCurrentPage} of ${totalPages}</span>
        </div>
    </div>`;

    html += `<table class="w-full border-separate border-spacing-0 data-table">
        <thead>
            <tr class="bg-slate-900 text-[10px] font-black text-white uppercase tracking-widest">
                <th class="py-2 px-4 text-left border-b border-slate-800">No.</th>
                <th class="py-2 px-3 text-left border-b border-slate-800">Asset</th>
                <th class="py-2 px-3 text-left border-b border-slate-800">Indicator</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Signals</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Rise</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Fall</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">NA</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">In process</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Ratio</th>
                <th class="py-1 px-3 text-right border-b border-slate-800">Action</th>
            </tr>
        </thead>
        <tbody class="divide-y divide-slate-50">`;

    if (paginatedResults.length === 0) {
        html += '<tr><td colspan="10" class="py-20 text-center text-slate-400 font-bold">No matching analysis found</td></tr>';
    } else {
        let prevSym = null;
        paginatedResults.forEach((result, index) => {
            const globalIndex = startIndex + index + 1;
            const totalSignals = result.totalSignals || 0;
            const successful = result.successful || 0;
            const failed = result.failed || 0;
            const notTraded = result.notTradedSignals || 0;
            const openTrades = result.openTrades || 0;
            const successRate = result.successRate || 0;
            const hasNoData = totalSignals === 0;

            const isContinuation = result.symbol === prevSym;
            prevSym = result.symbol;

            const viewUrl = `/symbol?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(result.indicator)}${target ? `&target=${target}` : ``}${days ? `&days=${days}` : ``}`;
            const symbolClean = result.symbol.replace('NSE:', '');
            const indicatorDisplay = formatIndicatorLabel(result.indicator);

            let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
            if (successRate >= 65) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
            else if (successRate >= 45) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

            const priceChip = getPriceChip(result.symbol);
            const rowBg = isContinuation ? 'style="background:#f8fafc;opacity:0.85;"' : '';
            html += `<tr class="group hover:bg-slate-50/50 transition-colors" ${rowBg}>
                <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">${globalIndex}</td>
                <td class="py-1 px-3">
                    ${isContinuation
                        ? `<span class="text-[10px] font-bold text-slate-400 italic pl-1">└ ${symbolClean}</span>`
                        : `<span class="text-[11px] font-black text-slate-900 company-name" data-sym="${symbolClean}">${symbolClean}</span>${priceChip ? `<span class="ml-1.5 text-[10px] font-bold text-emerald-600">${priceChip}</span>` : ''}`
                    }
                </td>
                <td class="py-1 px-3">
                    <span class="px-2 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-[10px] font-bold text-slate-600">${indicatorDisplay}</span>
                </td>
                <td class="py-1 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${hasNoData ? '-' : totalSignals}</td>
                <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${hasNoData ? '-' : successful}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-slate-500">${hasNoData ? '-' : failed}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-rose-400">${hasNoData ? '-' : notTraded}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-blue-500">${hasNoData ? '-' : openTrades}</td>
                <td class="py-1 px-3 text-center">
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-black border ${rateColor}">
                        ${hasNoData ? 'N/A' : successRate + '%'}
                    </span>
                </td>
                <td class="py-1 px-3 text-right">
                    <button onclick="event.stopPropagation(); window.open('${viewUrl}', '_blank')" class="btn-view inline-flex items-center justify-center w-7 h-7 bg-white border border-slate-200 rounded-lg text-slate-400 hover:bg-primary hover:text-white hover:border-primary transition-all shadow-sm">
                        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                    </button>
                </td>
            </tr>`;
        });
    }

    html += '</tbody></table>';

    if (results.length > ITEMS_PER_PAGE) {
        html += `<div class="px-4 py-4 border-t border-slate-50 flex items-center justify-center gap-3">
            <button onclick="changePage(1)" ${dashboardCurrentPage === 1 ? 'disabled' : ''} class="w-10 h-10 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-sm font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">«</button>
            <button onclick="changePage(${dashboardCurrentPage - 1})" ${dashboardCurrentPage === 1 ? 'disabled' : ''} class="px-5 h-10 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-sm font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">Previous</button>
            <span class="bg-primary/5 text-primary border border-primary/20 px-5 h-10 flex items-center justify-center rounded-xl text-sm font-black">Page ${dashboardCurrentPage} of ${totalPages}</span>
            <button onclick="changePage(${dashboardCurrentPage + 1})" ${dashboardCurrentPage === totalPages ? 'disabled' : ''} class="px-5 h-10 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-sm font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">Next</button>
            <button onclick="changePage(${totalPages})" ${dashboardCurrentPage === totalPages ? 'disabled' : ''} class="w-10 h-10 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-sm font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">»</button>
        </div>`;
    }

    container.innerHTML = html;
    setupResultsSearch();
}

function displayResultsWithProgress(results, target, days, progressInfo) {
    const container = document.getElementById('resultsContainer');
    currentDisplayedResults = results;

    const totalPages = Math.ceil(results.length / ITEMS_PER_PAGE);
    const startIndex = (dashboardCurrentPage - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;
    const paginatedResults = results.slice(startIndex, endIndex);

    let html = '';

    if (progressInfo && progressInfo.isPartial) {
        const percentage = Math.round((progressInfo.loaded / progressInfo.total) * 100);
        html += `<div class="px-10 py-10 flex flex-col items-center justify-center space-y-6">
            <div class="w-full max-w-md h-3 bg-slate-100 rounded-full overflow-hidden">
                <div class="h-full bg-primary transition-all duration-500 shadow-[0_0_15px_rgba(0,208,156,0.5)]" style="width: ${percentage}%"></div>
            </div>
            <p class="text-sm font-black text-slate-900 uppercase tracking-widest animate-pulse">Scanning Signal Database: ${percentage}%</p>
            <p class="text-xs font-bold text-slate-400">Processing ${progressInfo.loaded} of ${progressInfo.total} instruments...</p>
        </div>`;
    } else {
        const filterInfo = selectedIndicators.length > 0 ? ` (${selectedIndicators.length} active)` : '';
        html += `<div class="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
            <div class="flex items-center gap-4">
                <span class="bg-primary/10 text-primary px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border border-primary/20">
                    📊 Analysis Complete: ${results.length} Targets
                </span>
            </div>
            <div class="text-xs font-bold text-slate-500 tracking-tight">Viewing Page ${dashboardCurrentPage} of ${totalPages}</div>
        </div>`;
    }

    html += `<table class="w-full border-separate border-spacing-0 data-table">
        <thead>
            <tr class="bg-slate-900 text-[10px] font-black text-white uppercase tracking-widest">
                <th class="py-2 px-4 text-left border-b border-slate-800">No.</th>
                <th class="py-2 px-3 text-left border-b border-slate-800">Asset</th>
                <th class="py-2 px-3 text-left border-b border-slate-800">Indicator</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Signals</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">PROFIT</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Failed</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Not Traded</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Open</th>
                <th class="py-2 px-3 text-center border-b border-slate-800">Win Rate</th>
                <th class="py-1 px-3 text-right border-b border-slate-800">Action</th>
            </tr>
        </thead>
        <tbody class="divide-y divide-slate-50">`;

    if (paginatedResults.length === 0) {
        html += '<tr><td colspan="10" class="py-20 text-center text-slate-400 font-bold">Waiting for scanner data...</td></tr>';
    } else {
        let prevSym2 = null;
        paginatedResults.forEach((result, index) => {
            const globalIndex = startIndex + index + 1;
            const totalSignals = result.totalSignals || 0;
            const successful = result.successful || 0;
            const failed = result.failed || 0;
            const notTraded = result.notTradedSignals || 0;
            const successRate = result.successRate || 0;
            const hasNoData = totalSignals === 0;

            const isContinuation = result.symbol === prevSym2;
            prevSym2 = result.symbol;

            const viewUrl = `/symbol?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(result.indicator)}${target ? `&target=${target}` : ``}${days ? `&days=${days}` : ``}`;
            const symbolClean = result.symbol.replace('NSE:', '');
            const indicatorDisplay = formatIndicatorLabel(result.indicator);
            const priceChip = getPriceChip(result.symbol);

            let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
            if (successRate >= 65) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
            else if (successRate >= 45) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

            const rowBg = isContinuation ? 'style="background:#f8fafc;opacity:0.85;"' : '';
            html += `<tr class="group hover:bg-slate-50/50 transition-colors" ${rowBg}>
                <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">${globalIndex}</td>
                <td class="py-1 px-3">
                    <div class="flex flex-row items-center gap-1.5 leading-tight">
                        ${isContinuation
                            ? `<span class="text-[10px] font-bold text-slate-400 italic pl-1">└ ${symbolClean}</span>`
                            : `<span class="text-[11px] font-black text-slate-900 company-name" data-sym="${symbolClean}">${symbolClean}</span>${priceChip}`
                        }
                    </div>
                </td>
                <td class="py-1 px-3">
                    <span class="px-2 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-[10px] font-bold text-slate-600">${indicatorDisplay}</span>
                </td>
                <td class="py-2 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${hasNoData ? '-' : totalSignals}</td>
                <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${hasNoData ? '-' : successful}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-slate-500">${hasNoData ? '-' : failed}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-rose-400">${hasNoData ? '-' : notTraded}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-blue-500">${hasNoData ? '-' : result.openTrades || 0}</td>
                <td class="py-2 px-3 text-center">
                    <span class="px-3 py-1 rounded-full text-[11px] font-black border ${rateColor}">
                        ${hasNoData ? 'N/A' : successRate + '%'}
                    </span>
                </td>
                <td class="py-1 px-3 text-right">
                    <button onclick="event.stopPropagation(); window.open('${viewUrl}', '_blank')" class="btn-view inline-flex items-center justify-center w-8 h-8 bg-white border border-slate-200 rounded-xl text-slate-400 hover:bg-primary hover:text-white hover:border-primary transition-all shadow-sm">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                    </button>
                </td>
            </tr>`;
        });
    }

    html += '</tbody></table>';

    if (results.length > ITEMS_PER_PAGE && (!progressInfo || !progressInfo.isPartial)) {
        html += `<div class="px-4 py-4 border-t border-slate-50 flex items-center justify-center gap-3">
            <button onclick="changePage(1)" ${dashboardCurrentPage === 1 ? 'disabled' : ''} class="w-10 h-10 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-sm font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">«</button>
            <button onclick="changePage(${dashboardCurrentPage - 1})" ${dashboardCurrentPage === 1 ? 'disabled' : ''} class="px-5 h-10 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-sm font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">Previous</button>
            <span class="bg-primary/5 text-primary border border-primary/20 px-5 h-10 flex items-center justify-center rounded-xl text-sm font-black">Page ${dashboardCurrentPage} of ${totalPages}</span>
            <button onclick="changePage(${dashboardCurrentPage + 1})" ${dashboardCurrentPage === totalPages ? 'disabled' : ''} class="px-5 h-10 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-sm font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">Next</button>
            <button onclick="changePage(${totalPages})" ${dashboardCurrentPage === totalPages ? 'disabled' : ''} class="w-10 h-10 flex items-center justify-center rounded-xl bg-white border border-slate-200 text-sm font-bold text-slate-500 hover:bg-slate-50 disabled:opacity-30">»</button>
        </div>`;
    }

    container.innerHTML = html;
    setupResultsSearch();
}

function changePage(page) {
    const resultsToUse = currentDisplayedResults.length > 0 ? currentDisplayedResults : allResults;
    const totalPages = Math.ceil(resultsToUse.length / ITEMS_PER_PAGE);
    if (page < 1 || page > totalPages) return;
    dashboardCurrentPage = page;
    const groupCheckbox = document.getElementById('groupByCompany');
    const isGrouped = groupCheckbox ? groupCheckbox.checked : false;
    if (isGrouped && resultsToUse.length > 0 && resultsToUse[0].indicators !== undefined) {
        const target = document.getElementById('dashboardTarget') ? document.getElementById('dashboardTarget').value : null;
        const days = document.getElementById('dashboardDays') ? document.getElementById('dashboardDays').value : null;
        displayGroupedResults(resultsToUse, target, days, ungroupedResults ? ungroupedResults.length : null);
    } else {
        const target = document.getElementById('dashboardTarget') ? document.getElementById('dashboardTarget').value : null;
        const days = document.getElementById('dashboardDays') ? document.getElementById('dashboardDays').value : null;
        displayResults(resultsToUse, target, days);
    }
    document.getElementById('resultsSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── Indicator multi-select (mirrors performance.js exactly) ──────────────────

function getSelectedIndicators() {
    const checkboxes = document.querySelectorAll('#indicatorsList input[type=checkbox]:checked');
    return Array.from(checkboxes).map(cb => cb.value);
}

function updateIndicatorCount() {
    const selected = getSelectedIndicators();
    const triggerText = document.getElementById('indicatorCount');
    if (!triggerText) return;
    const total = document.querySelectorAll('#indicatorsList input[type=checkbox]').length;
    if (selected.length === 0 || selected.length === total) {
        triggerText.textContent = 'ALL SELECTED';
    } else if (selected.length <= 3) {
        triggerText.textContent = selected.join(', ');
    } else {
        triggerText.textContent = `${selected.length}/${total} SELECTED`;
    }
}

function selectAllIndicators() {
    document.querySelectorAll('#indicatorsList input[type=checkbox]').forEach(cb => {
        cb.checked = true;
        const pill = cb.closest('.ind-pill');
        if (pill) pill.classList.add('selected');
    });
    updateIndicatorCount();
    if (ungroupedResults && ungroupedResults.length > 0) { dashboardCurrentPage = 1; applyAllFilters(); }
}

function clearAllIndicators() {
    document.querySelectorAll('#indicatorsList input[type=checkbox]').forEach(cb => {
        cb.checked = false;
        const pill = cb.closest('.ind-pill');
        if (pill) pill.classList.remove('selected');
    });
    updateIndicatorCount();
    if (ungroupedResults && ungroupedResults.length > 0) { dashboardCurrentPage = 1; applyAllFilters(); }
}

function setupIndicatorFiltering() {
    const trigger = document.getElementById('indicatorsToggle');
    const dropdown = document.getElementById('indicatorsList');
    if (!trigger || !dropdown) return;

    // Toggle dropdown on trigger click
    trigger.addEventListener('click', function(e) {
        e.stopPropagation();
        const isOpen = dropdown.style.display !== 'none' && dropdown.style.display !== '';
        dropdown.style.display = isOpen ? 'none' : 'block';
    });

    // Close on outside click
    document.addEventListener('click', function(e) {
        const wrapper = document.getElementById('indicatorMultiSelectDash');
        if (wrapper && !wrapper.contains(e.target)) {
            dropdown.style.display = 'none';
        }
    });

    // Toggle pill selected state on checkbox change — re-filter client-side, no re-fetch
    dropdown.querySelectorAll('input[type=checkbox]').forEach(cb => {
        cb.addEventListener('change', function() {
            const pill = this.closest('.ind-pill');
            if (pill) pill.classList.toggle('selected', this.checked);
            updateIndicatorCount();
            if (ungroupedResults && ungroupedResults.length > 0) {
                dashboardCurrentPage = 1;
                applyAllFilters();
            }
        });
    });

    // Select All / Clear All buttons
    const btnAll = document.getElementById('btnSelectAllIndicators');
    if (btnAll) btnAll.addEventListener('click', function(e) { e.stopPropagation(); selectAllIndicators(); });
    const btnClear = document.getElementById('btnClearAllIndicators');
    if (btnClear) btnClear.addEventListener('click', function(e) { e.stopPropagation(); clearAllIndicators(); });

    // Init trigger text
    updateIndicatorCount();
}

function filterBySelectedIndicators() {
    applyAllFilters();
}

// Smart search - searches ALL results across all pages
let currentMinSignals = 1; // Track current filter setting

let searchSetupDone = false;

function setupResultsSearch() {
    const searchInput = document.getElementById('resultsSearch');
    const clearBtn = document.getElementById('clearSearch');

    if (!searchInput) return;

    // Initialize button state
    if (clearBtn) {
        if (searchInput.value.trim()) {
            clearBtn.classList.add('visible');
        } else {
            clearBtn.classList.remove('visible');
        }
    }

    // Prevent duplicate event listener setup
    if (searchSetupDone) return;
    searchSetupDone = true;

    searchInput.addEventListener('input', function () {
        const searchTerm = this.value.toLowerCase().trim();

        if (clearBtn) {
            if (searchTerm) {
                clearBtn.classList.add('visible');
            } else {
                clearBtn.classList.remove('visible');
            }
        }


        // Use applyAllFilters which will handle search as part of the filter chain
        applyAllFilters();
    });

    if (clearBtn) {
        clearBtn.addEventListener('click', function () {
            searchInput.value = '';
            clearBtn.classList.remove('visible');
            searchInput.focus();


            // Re-apply all filters without search
            applyAllFilters();
        });
    }
}

function displaySearchResults(results, searchTerm) {
    const container = document.getElementById('resultsContainer');

    // Check if we're displaying grouped results
    const isGrouped = results.length > 0 && results[0].indicators !== undefined;

    if (isGrouped) {
        // Use grouped display for grouped results
        displaySearchResultsGrouped(results, searchTerm);
        return;
    }

    const totalPages = Math.ceil(results.length / ITEMS_PER_PAGE);
    const startIndex = (dashboardCurrentPage - 1) * ITEMS_PER_PAGE;
    const endIndex = startIndex + ITEMS_PER_PAGE;
    const paginatedResults = results.slice(startIndex, endIndex);

    let html = '';

    // Header with search info
    html += `<div class="results-progress-header">
        <span class="progress-count">${results.length} of ${allResults.length} signals (searching: "${searchTerm}")</span>
        <span class="page-info">Page ${dashboardCurrentPage} of ${totalPages}</span>
    </div>`;

    html += `<table class="results-table"><thead><tr>
        <th class="col-no">No.</th>
        <th class="col-symbol">Company Symbol</th>
        <th class="col-indicator">Indicator</th>
        <th class="col-total">Total Signals</th>
        <th class="col-success">Success</th>
        <th class="col-failure">Failure</th>
        <th class="col-open">Open</th>
        <th class="col-rate">Success %</th>
        <th class="col-action">Action</th>
    </tr></thead><tbody>`;

    if (paginatedResults.length === 0) {
        html += `<tr><td colspan="10" class="center">No results found for "${searchTerm}"</td></tr>`;
    } else {
        // Count total signals per company across ALL search results (not just current page)
        const totalSymbolCounts = {};
        results.forEach(result => {
            totalSymbolCounts[result.symbol] = (totalSymbolCounts[result.symbol] || 0) + 1;
        });

        // Track previous symbol for continuation detection
        let prevSymbol = null;

        paginatedResults.forEach((result, index) => {
            const globalIndex = startIndex + index + 1;
            const totalSignals = result.totalSignals || 0;
            const successful = result.successful || 0;
            const failed = result.failed || 0;
            const notTraded = result.notTradedSignals || 0;
            const openTrades = result.openTrades || 0;
            const successRate = result.successRate || 0;
            const successClass = successRate >= 70 ? 'high' : successRate >= 50 ? 'medium' : 'low';
            const hasNoData = totalSignals === 0;

            const totalIndicatorCount = totalSymbolCounts[result.symbol];
            const isMultiIndicator = totalIndicatorCount > 1;
            const isContinuation = result.symbol === prevSymbol; // same company as previous row
            const isFirstInGroup = isMultiIndicator && !isContinuation;

            prevSymbol = result.symbol;

            let rowClasses = [];
            if (hasNoData) rowClasses.push('no-data-row');
            if (isMultiIndicator) {
                rowClasses.push('company-group-member');
                if (isFirstInGroup) rowClasses.push('company-group-start');
            }
            const rowClass = rowClasses.join(' ');

            // Fix MACD display names
            let indicatorDisplay = result.indicator;
            let indicatorParam = result.indicator;
            if (result.indicator === 'Short' || result.indicator === 'Long' || result.indicator === 'Standard') {
                indicatorDisplay = `MACD_${result.indicator}`;
            }

            const viewDetailsUrl = `/symbol?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(indicatorParam)}${target ? `&target=${target}` : ``}${days ? `&days=${days}` : ``}`;

            // Success rate badge class
            let rateClass = "badge-rate";
            if (successRate >= 60) rateClass = "success-rate-high";
            else if (successRate >= 40) rateClass = "success-rate-medium";
            else rateClass = "success-rate-low";

            const symClean = result.symbol.replace('NSE:', '');

            html += `<tr class="${rowClass}">
                <td class="rank center">${globalIndex}</td>
                <td class="symbol">
                    <div class="company-cell">
                        <div class="company-info">
                            ${!isContinuation
                                ? `<span class="company-name cursor-pointer" data-sym="${symClean}">${symClean}${getBuyPriceTag(result)}</span>
                                   ${isFirstInGroup ? `<span class="company-sub">${totalIndicatorCount} indicators</span>` : ''}`
                                : `<span class="company-continuation">└ ${symClean}</span>`
                            }
                        </div>
                    </div>
                </td>
                <td class="indicator"><span class="indicator-tag">${indicatorDisplay}</span></td>
                <td class="center">${hasNoData ? '-' : totalSignals}</td>
                <td class="center">${hasNoData ? '-' : `<span class="badge badge-success">${successful}</span>`}</td>
                <td class="center">${hasNoData ? '-' : `<span class="badge badge-failure">${failed}</span>`}</td>
                <td class="center">${hasNoData ? '-' : `<span class="badge badge-open">${openTrades}</span>`}</td>
                <td class="center">${hasNoData ? 'N/A' : `<span class="badge ${rateClass}">${successRate}%</span>`}</td>
                <td class="center"><a href="${viewDetailsUrl}" class="btn-view" target="_blank" rel="noopener noreferrer">VIEW DETAILS</a></td>
            </tr>`;
        });
    }

    html += '</tbody></table>';

    if (results.length > ITEMS_PER_PAGE) {
        html += `<div class="pagination">
            <button class="pagination-btn" onclick="changeSearchPage(1)" ${dashboardCurrentPage === 1 ? 'disabled' : ''}>« First</button>
            <button class="pagination-btn" onclick="changeSearchPage(${dashboardCurrentPage - 1})" ${dashboardCurrentPage === 1 ? 'disabled' : ''}>‹ Prev</button>
            <span class="pagination-info">Page ${dashboardCurrentPage} of ${totalPages}</span>
            <button class="pagination-btn" onclick="changeSearchPage(${dashboardCurrentPage + 1})" ${dashboardCurrentPage === totalPages ? 'disabled' : ''}>Next ›</button>
            <button class="pagination-btn" onclick="changeSearchPage(${totalPages})" ${dashboardCurrentPage === totalPages ? 'disabled' : ''}>Last »</button>
        </div>`;
    }

    container.innerHTML = html;
}

// Display search results for grouped data
function displaySearchResultsGrouped(results, searchTerm) {
    const container = document.getElementById('resultsContainer');

    if (!results || results.length === 0) {
        container.innerHTML = `<div class="py-20 text-center text-slate-400 font-bold italic">No results found for "${searchTerm}"</div>`;
        return;
    }

    const target = document.getElementById('dashboardTarget')?.value || '5';
    const days = document.getElementById('dashboardDays')?.value || '20';

    let html = `
        <div class="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
            <span class="bg-primary/10 text-primary px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border border-primary/20">
                🔍 ${results.length} assets match "${searchTerm}"
            </span>
        </div>
        
        <table class="w-full border-separate border-spacing-0 data-table">
            <thead>
                <tr class="bg-slate-900 text-[10px] font-black text-white uppercase tracking-widest">
                    <th class="py-2 px-4 text-left border-b border-slate-800">No.</th>
                    <th class="py-2 px-3 text-left border-b border-slate-800">Asset</th>
                    <th class="py-2 px-3 text-left border-b border-slate-800">Strategy</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Signals</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">PROFIT</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Failed</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Not Traded</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Open</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Win Rate</th>
                    <th class="py-1 px-3 text-right border-b border-slate-800">Action</th>
                </tr>
            </thead>
            <tbody class="divide-y divide-slate-50">
    `;

    results.forEach((result, index) => {
        let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
        if (result.successRate >= 65) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
        else if (result.successRate >= 45) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

        const viewUrl = `/symbol?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(result.firstIndicator)}&target=${target}&days=${days}`;
        const symbolClean = result.symbol.replace('NSE:', '');
        const avatarColor = ['bg-blue-500', 'bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500'][result.symbol.length % 5];

        html += `
            <tr class="group hover:bg-slate-50/50 transition-colors">
                <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">#${index + 1}</td>
                <td class="py-1 px-3">
                    <span class="text-[11px] font-black text-slate-900 company-name" data-sym="${symbolClean}">${symbolClean}</span>
                </td>
                <td class="py-1 px-3">
                    <div class="flex flex-wrap gap-1.5">
                        <span class="inline-flex items-center px-2 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-[9px] font-bold text-slate-600">
                            ${result.indicators}
                        </span>
                        ${result.indicator_count > 1 ? `<span class="inline-flex items-center px-2 py-0.5 bg-primary/10 rounded-md border border-primary/20 text-[9px] font-black text-primary uppercase tracking-tighter">+${result.indicator_count - 1}</span>` : ''}
                    </div>
                </td>
                <td class="py-2 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${result.totalSignals}</td>
                <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${result.successful || 0}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-slate-500">${result.failed || 0}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-rose-400">${result.notTraded || 0}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-blue-500">${result.openTrades || 0}</td>
                <td class="py-2 px-3 text-center">
                    <span class="px-3 py-1 rounded-full text-[11px] font-black border ${rateColor}">
                        ${result.successRate}%
                    </span>
                </td>
                <td class="py-1 px-3 text-right">
                    <button onclick="event.stopPropagation(); window.open('${viewUrl}', '_blank')" class="btn-view inline-flex items-center justify-center w-8 h-8 bg-white border border-slate-200 rounded-xl text-slate-400 hover:bg-primary hover:text-white hover:border-primary transition-all shadow-sm">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                    </button>
                </td>
            </tr>
        `;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
}

function changeSearchPage(page) {
    // Just use regular changePage since search is now integrated into applyAllFilters
    changePage(page);
}

// CLIENT-SIDE filter: Apply minimum signals filter to already-loaded results
function applyMinSignalsFilterToResults() {
    const groupCheckbox = document.getElementById('groupByCompany');
    const isGrouped = groupCheckbox ? groupCheckbox.checked : false;
    if (isGrouped) {
        const minIndicators = parseInt(document.getElementById('minIndicators').value) || 1;
        currentMinSignals = minIndicators;
    } else {
        const minSignals = parseInt(document.getElementById('minSignals').value) || 1;
        currentMinSignals = minSignals;
    }
    applyAllFilters();
}

// =========================================================
// PRICE FILTERING
// =========================================================
async function loadLatestPrices() {
    try {

        const priceFilter = document.getElementById('priceFilter');
        if (priceFilter) {
            priceFilter.disabled = true;
            priceFilter.style.opacity = '0.5';
        }

        let symbolsToFetch = [];
        if (ungroupedResults && ungroupedResults.length > 0) {
            const uniqueSymbols = [...new Set(ungroupedResults.map(r => r.symbol))];
            symbolsToFetch = uniqueSymbols;
        } else {
            if (priceFilter) {
                priceFilter.disabled = false;
                priceFilter.style.opacity = '1';
            }
            return;
        }

        // ✅ FIX: Use POST instead of GET
        const response = await fetch('/api/latest-prices', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                symbols: symbolsToFetch
            })
        });

        latestPrices = await response.json();


        if (priceFilter) {
            priceFilter.disabled = false;
            priceFilter.style.opacity = '1';
        }

    } catch (error) {
        console.error('❌ [PRICES] Failed to load prices:', error);
        latestPrices = {};

        const priceFilter = document.getElementById('priceFilter');
        if (priceFilter) {
            priceFilter.disabled = false;
            priceFilter.style.opacity = '1';
        }

        showNotification('Failed to load prices.', 'error');
    }
}

// Apply price filter to results
function applyPriceFilter(results, priceRange) {
    if (!priceRange || priceRange === 'all') {
        return results;
    }

    // Check if prices are loaded
    if (!latestPrices || Object.keys(latestPrices).length === 0) {
        showNotification('Loading prices... Please wait and try again.', 'warning');
        return results;
    }

    // Parse price range
    let minPrice = 0;
    let maxPrice = Infinity;

    if (priceRange === '0-50') {
        minPrice = 0;
        maxPrice = 50;
    } else if (priceRange === '50-100') {
        minPrice = 50;
        maxPrice = 100;
    } else if (priceRange === '100-500') {
        minPrice = 100;
        maxPrice = 500;
    } else if (priceRange === '500-1000') {
        minPrice = 500;
        maxPrice = 1000;
    } else if (priceRange === '1000+') {
        minPrice = 1000;
        maxPrice = Infinity;
    }

    // Filter results based on price
    const filtered = results.filter(result => {
        const priceData = latestPrices[result.symbol];
        if (!priceData) {
            // If price not available for this symbol, exclude it from filtered results
            return false;
        }

        const price = priceData.price;
        // FIXED: For ranges like 50-100, use <= for maxPrice to include boundary values
        if (maxPrice === Infinity) {
            return price >= minPrice;
        } else {
            const passes = price >= minPrice && price <= maxPrice;
            if (!passes) {
            }
            return passes;
        }
    });

    return filtered;
}

// Enable price filter after first analysis
function enablePriceFilter() {
    const priceFilter = document.getElementById('priceFilter');
    if (priceFilter) {
        priceFilter.disabled = false;
        priceFilter.style.opacity = '1';
        priceFilter.style.cursor = 'pointer';
    }
}

// Disable price filter on page load
function disablePriceFilter() {
    const priceFilter = document.getElementById('priceFilter');
    if (priceFilter) {
        priceFilter.disabled = true;
        priceFilter.style.opacity = '0.5';
        priceFilter.style.cursor = 'not-allowed';
        priceFilter.value = 'all'; // Reset to "All Prices"
    }
}

// Setup price filter dropdown
function setupPriceFilter() {
    const priceFilter = document.getElementById('priceFilter');
    if (!priceFilter) return;

    priceFilter.addEventListener('change', function () {
        const priceRange = this.value;

        // If data is loaded, apply filter immediately
        if (ungroupedResults && ungroupedResults.length > 0) {
            applyAllFilters();
            const label = priceRange === 'all' ? 'All Prices' : `₹${priceRange.replace('-', ' - ₹').replace('+', '+')}`;
            showNotification(`Price filter applied: ${label}`, 'success');
        } else {
            // No data loaded yet - remind user to analyze first
            showNotification('Price filter selected. Click ANALYZE to apply.', 'info');
        }
    });

    // Setup Group by Company checkbox
    const groupCheckbox = document.getElementById('groupByCompany');
    if (groupCheckbox) {
        groupCheckbox.addEventListener('change', function () {

            // If data is loaded, re-apply all filters with new grouping mode
            if (ungroupedResults && ungroupedResults.length > 0) {
                applyAllFilters();
            } else {
                // Just toggle the filter dropdowns even if no data yet
                const ungroupedFilterEl = document.getElementById('ungroupedFilter');
                const groupedFilterEl = document.getElementById('groupedFilter');
                if (ungroupedFilterEl) ungroupedFilterEl.classList.toggle('hidden', this.checked);
                if (groupedFilterEl) groupedFilterEl.classList.toggle('hidden', !this.checked);
            }
        });
    }
}

// Apply all filters (indicators + price + min signals + search)
function applyAllFilters() {
    if (!ungroupedResults || ungroupedResults.length === 0) {
        return;
    }

    let filteredResults = [...ungroupedResults];

    // 1. Apply indicator filter — read directly from checkboxes (mirrors performance.js)
    const selectedInds = getSelectedIndicators();
    const totalPills = document.querySelectorAll('#indicatorsList input[type=checkbox]').length;
    const allSelected = selectedInds.length === 0 || selectedInds.length === totalPills;
    if (!allSelected) {
        filteredResults = filteredResults.filter(result => {
            // result.indicator is raw API value: "SMA5", "RSI7", "Short", "BB10_Lower" etc.
            return selectedInds.includes(result.indicator);
        });
    }

    // 2. Apply price filter
    const priceFilter = document.getElementById('priceFilter');
    if (priceFilter) {
        const priceRange = priceFilter.value;
        if (priceRange && priceRange !== 'all') {
            filteredResults = applyPriceFilter(filteredResults, priceRange);
        }
    }

    // 3. Check grouped mode
    const groupCheckbox = document.getElementById('groupByCompany');
    const isGrouped = groupCheckbox ? groupCheckbox.checked : false;

    // Toggle filter dropdowns visibility
    const ungroupedFilterEl = document.getElementById('ungroupedFilter');
    const groupedFilterEl = document.getElementById('groupedFilter');
    if (ungroupedFilterEl) ungroupedFilterEl.classList.toggle('hidden', isGrouped);
    if (groupedFilterEl) groupedFilterEl.classList.toggle('hidden', !isGrouped);

    // 4. Apply search filter if active
    const searchInput = document.getElementById('resultsSearch');
    if (searchInput && searchInput.value.trim()) {
        const searchTerm = searchInput.value.toLowerCase().trim();
        filteredResults = filteredResults.filter(result => {
            const symbol = result.symbol.toLowerCase();
            let indicator = result.indicator ? result.indicator.toLowerCase() : '';
            if (indicator === 'short' || indicator === 'long' || indicator === 'standard') {
                indicator = 'macd_' + indicator;
            }
            return symbol.includes(searchTerm) || indicator.includes(searchTerm);
        });
    }

    // 5. Apply smart sorting
    filteredResults = applySmartSorting(filteredResults);

    dashboardCurrentPage = 1;

    if (isGrouped) {
        // Group first, then apply indicator count filter
        let groupedResults = groupResultsByCompany(filteredResults);

        // Apply min indicators filter on grouped results
        const minIndicators = parseInt((document.getElementById('minIndicators') || {}).value) || 1;
        currentMinSignals = minIndicators;
        if (minIndicators > 1) {
            groupedResults = groupedResults.filter(r => r.indicator_count >= minIndicators);
        }

        allResults = groupedResults;
        const target = document.getElementById('dashboardTarget').value;
        const days = document.getElementById('dashboardDays').value;
        displayGroupedResults(groupedResults, target, days, filteredResults.length);
    } else {
        // Apply min signals (indicator rows per company) filter for ungrouped view
        const minSignals = parseInt((document.getElementById('minSignals') || {}).value) || 1;
        currentMinSignals = minSignals;
        if (minSignals > 1) {
            filteredResults = applyMinSignalsFilter(filteredResults, minSignals);
        }

        allResults = filteredResults;
        const _t = document.getElementById('dashboardTarget') ? document.getElementById('dashboardTarget').value : null;
        const _d = document.getElementById('dashboardDays') ? document.getElementById('dashboardDays').value : null;
        displayResults(filteredResults, _t, _d);
    }

    // Show notification
    const priceRange = priceFilter ? priceFilter.value : 'all';
    const priceLabel = priceRange === 'all' ? '' : ` (${priceRange})`;
    const indicatorLabel = selectedIndicators.length > 0 ? ` (${selectedIndicators.length} indicators)` : '';
    const searchTerm = searchInput && searchInput.value.trim() ? ` (search: "${searchInput.value.trim()}")` : '';
}

function _initDashboard() {
    setupIndicatorFiltering();
    setupResultsSearch();
    setupPriceFilter();
    disablePriceFilter(); // Disable price filter on page load

    // Setup min signals dropdown listener
    const minSignalsDropdown = document.getElementById('minSignals');
    if (minSignalsDropdown) {
        minSignalsDropdown.addEventListener('change', applyMinSignalsFilterToResults);
    }

    // Setup min indicators dropdown listener (grouped view)
    const minIndicatorsDropdown = document.getElementById('minIndicators');
    if (minIndicatorsDropdown) {
        minIndicatorsDropdown.addEventListener('change', applyMinSignalsFilterToResults);
    }

    // Load dashboard data (from script.js functions)
    if (typeof loadSummaryInfo !== 'undefined') loadSummaryInfo();
    if (typeof loadAvailableIndicators !== 'undefined') loadAvailableIndicators();
    // setupIndicatorsToggle is handled inside setupIndicatorFiltering — skip to avoid double listener
    if (typeof loadDashboardSignals !== 'undefined') loadDashboardSignals();

    // Auto-run analysis on page load
    analyzeDashboardFast();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _initDashboard);
} else {
    _initDashboard();
}

// Expose function for button handler (used by script.js)
window.analyzeDashboardProgressive = analyzeDashboardFast;


// =========================================================
// GROUPED ANALYSIS - BY COMPANY
// =========================================================
// GROUPED ANALYSIS - BY COMPANY
// =========================================================
async function analyzeDashboardGrouped() {
    const target = document.getElementById('dashboardTarget').value;
    const days = document.getElementById('dashboardDays').value;

    if (target === '' || target === null || !days) {
        showNotification('Fill target and days', 'warning');
        return;
    }

    try {
        // Force re-fetch if parameters changed
        if (target !== lastDashboardTarget || days !== lastDashboardDays) {
            ungroupedResults = [];
        }

        // Check if we already have ungrouped results loaded
        if (ungroupedResults && ungroupedResults.length > 0) {
            // We have ungrouped data - apply all filters which will handle grouping
            applyAllFilters();
            return;
        }

        // No data loaded yet - fetch from API
        allResults = [];
        dashboardCurrentPage = 1;

        document.getElementById('loadingState').classList.remove('hidden');
        document.getElementById('resultsSection').classList.add('hidden');

        const startTime = performance.now();

        // Call grouped endpoint
        const url = `/api/analyze-grouped?target=${target}&days=${days}`;
        const response = await fetch(url);
        const data = await response.json();

        if (data.error) {
            showError('Analysis failed: ' + data.error);
            document.getElementById('loadingState').classList.add('hidden');
            return;
        }

        allResults = data.results || [];


        // Show results
        document.getElementById('loadingState').classList.add('hidden');
        document.getElementById('resultsSection').classList.remove('hidden');

        // Update tracking variables
        lastDashboardTarget = target;
        lastDashboardDays = days;

        displayGroupedResults(allResults, target, days);

        const endTime = performance.now();
        const totalTime = ((endTime - startTime) / 1000).toFixed(2);

    } catch (error) {
        console.error('❌ [DASHBOARD] Error:', error);
        showError('Analysis failed: ' + error.message);
        document.getElementById('loadingState').classList.add('hidden');
    }
}

// Group ungrouped results by company (instant, no API call)
function groupResultsByCompany(ungroupedResults) {
    const grouped = {};

    ungroupedResults.forEach(result => {
        const symbol = result.symbol;

        if (!grouped[symbol]) {
            grouped[symbol] = {
                symbol: symbol,
                indicators: [],
                totalSignals: 0,
                successful: 0,
                failed: 0,
                open: 0,
                notTraded: 0,
                completedTrades: 0
            };
        }

        grouped[symbol].indicators.push(result.indicator);
        grouped[symbol].totalSignals += result.totalSignals || 0;
        grouped[symbol].successful += result.successful || 0;
        grouped[symbol].failed += result.failed || 0;
        grouped[symbol].open += result.openTrades || 0;
        grouped[symbol].notTraded += result.notTradedSignals || 0;
        grouped[symbol].completedTrades += result.completedTrades || 0;
    });

    const results = Object.values(grouped).map(data => {
        const completedForRate = data.successful + data.failed;
        const successRate = completedForRate > 0
            ? ((data.successful / completedForRate) * 100).toFixed(2)
            : 0;

        const firstIndicator = data.indicators[0];

        return {
            symbol: data.symbol,
            indicators: data.indicators.map(formatIndicatorLabel).join(', '),
            firstIndicator: firstIndicator,
            indicator_count: data.indicators.length,
            totalSignals: data.totalSignals,
            successful: data.successful,
            failed: data.failed,
            open: data.open,
            notTraded: data.notTraded,
            completedTrades: data.completedTrades,
            successRate: parseFloat(successRate)
        };
    });

    // Sort by success rate (highest first), then by symbol
    results.sort((a, b) => {
        if (b.successRate !== a.successRate) {
            return b.successRate - a.successRate;
        }
        return a.symbol.localeCompare(b.symbol);
    });

    return results;
}

// Display grouped results (one row per company)
function displayGroupedResults(results, target, days, originalCount) {
    const container = document.getElementById('resultsContainer');
    currentDisplayedResults = results;

    if (!results || results.length === 0) {
        container.innerHTML = '<div class="py-20 text-center text-slate-400 font-bold italic">No grouped analysis available</div>';
        return;
    }

    const totalSignalCount = originalCount || (ungroupedResults ? ungroupedResults.length : results.length);

    let html = `
        <div class="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
            <span class="bg-primary/10 text-primary px-3 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border border-primary/20">
                📊 ${totalSignalCount} Signals across ${results.length} Assets
            </span>
        </div>
        
        <table class="w-full border-separate border-spacing-0 data-table">
            <thead>
                <tr class="bg-slate-900 text-[10px] font-black text-white uppercase tracking-widest">
                    <th class="py-2 px-4 text-left border-b border-slate-800">No.</th>
                    <th class="py-2 px-3 text-left border-b border-slate-800">Asset</th>
                    <th class="py-2 px-3 text-left border-b border-slate-800">Strategy</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Signals</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">PROFIT</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Failed</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Not Traded</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Open</th>
                    <th class="py-2 px-3 text-center border-b border-slate-800">Win Rate</th>
                    <th class="py-1 px-3 text-right border-b border-slate-800">Action</th>
                </tr>
            </thead>
            <tbody class="divide-y divide-slate-50">
    `;

    results.forEach((result, index) => {
        let rateColor = "text-rose-500 bg-rose-50 border-rose-100";
        if (result.successRate >= 65) rateColor = "text-emerald-500 bg-emerald-50 border-emerald-100";
        else if (result.successRate >= 45) rateColor = "text-amber-500 bg-amber-50 border-amber-100";

        const viewUrl = `/symbol?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(result.firstIndicator)}&target=${target}&days=${days}`;
        const symbolClean = result.symbol.replace('NSE:', '');
        const priceChip = getPriceChip(result.symbol);

        html += `
            <tr class="group hover:bg-slate-50/50 transition-colors">
                <td class="py-1 px-3 text-[10px] font-black text-slate-300 italic">#${index + 1}</td>
                <td class="py-1 px-3">
                    <div class="flex flex-row items-center gap-1.5 leading-tight">
                        <span class="text-[11px] font-black text-slate-900 company-name" data-sym="${symbolClean}">${symbolClean}</span>
                        ${priceChip}
                    </div>
                </td>
                <td class="py-1 px-3">
                    <div class="flex flex-wrap gap-1.5">
                        <span class="inline-flex items-center px-2 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-[9px] font-bold text-slate-600">
                            ${result.indicators}
                        </span>
                        ${result.indicator_count > 1 ? `<span class="inline-flex items-center px-2 py-0.5 bg-primary/10 rounded-md border border-primary/20 text-[9px] font-black text-primary uppercase tracking-tighter">+${result.indicator_count - 1} More</span>` : ''}
                    </div>
                </td>
                <td class="py-2 px-3 text-center text-[11px] font-black text-slate-900 font-mono">${result.totalSignals}</td>
                <td class="py-1 px-3 text-center text-[10px] font-black text-emerald-600">${result.successful || 0}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-slate-500">${result.failed || 0}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-rose-400">${result.notTraded || 0}</td>
                <td class="py-1 px-3 text-center text-[10px] font-bold text-blue-500">${result.open || 0}</td>
                <td class="py-2 px-3 text-center">
                    <span class="px-3 py-1 rounded-full text-[11px] font-black border ${rateColor}">
                        ${result.successRate}%
                    </span>
                </td>
                <td class="py-1 px-3 text-right">
                    <button onclick="event.stopPropagation(); window.open('${viewUrl}', '_blank')" class="btn-view inline-flex items-center justify-center w-8 h-8 bg-white border border-slate-200 rounded-xl text-slate-400 hover:bg-primary hover:text-white hover:border-primary transition-all shadow-sm">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M13 7l5 5m0 0l-5 5m5-5H6"></path></svg>
                    </button>
                </td>
            </tr>
        `;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
}

// Expose grouped analysis function globally
window.analyzeDashboardGrouped = analyzeDashboardGrouped;
window.displayResults = displayResults;

