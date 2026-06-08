// API Configuration
const API = {
    symbols: '/api/symbols',
    summary: '/api/summary',
    signals: '/api/signals',
    indicators: '/api/indicators',
    symbolIndicators: (symbol) => `/api/symbol/indicators?symbol=${encodeURIComponent(symbol)}`,
    symbolChart: (symbol) => `/api/symbol/chart?symbol=${encodeURIComponent(symbol)}`
};

// Pagination State
let currentPage = 1;
let pageSize = 50;
let allSignals = [];

// ============================================
// UTILITY FUNCTIONS
// ============================================
function formatSignal(signal) {
    if (signal === 'BUY') return '<span class="signal-badge signal-buy">Pick</span>';
    return '<span class="signal-badge signal-notbuy">Not-Pick</span>';
}

function formatDate(dateString) {
    // Format date as DD-MM-YYYY with leading zeros
    const date = new Date(dateString);
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = date.getFullYear();
    return `${day}-${month}-${year}`;
}

function showError(message) {
    console.error(message);
    showNotification(message, 'error', 'Error');
}

function showNotification(message, type = 'info', title = '') {
    const container = document.getElementById('notificationContainer');
    if (!container) return;
    
    const colors = {
        info: 'bg-blue-50 border-blue-200 text-blue-800',
        success: 'bg-emerald-50 border-emerald-200 text-emerald-800',
        error: 'bg-rose-50 border-rose-200 text-rose-800',
        warning: 'bg-amber-50 border-amber-200 text-amber-800'
    };
    
    const icons = {
        info: 'ℹ️', success: '✓', error: '✕', warning: '⚠'
    };
    
    const notification = document.createElement('div');
    notification.className = `flex items-start gap-4 p-4 rounded-2xl border shadow-lg animate-in slide-in-from-right duration-300 ${colors[type] || colors.info}`;
    notification.innerHTML = `
        <div class="text-lg">${icons[type] || icons.info}</div>
        <div class="flex-1">
            ${title ? `<div class="text-xs font-black uppercase tracking-widest mb-1">${title}</div>` : ''}
            <div class="text-sm font-bold opacity-90">${message}</div>
        </div>
        <button class="opacity-40 hover:opacity-100 transition-opacity" onclick="this.parentElement.remove()">✕</button>
    `;
    
    container.appendChild(notification);
    
    setTimeout(() => {
        if (notification.parentElement) {
            notification.classList.add('animate-out', 'fade-out', 'slide-out-to-right');
            setTimeout(() => notification.remove(), 300);
        }
    }, 4000);
}

// ============================================
// LATEST DAY BUY SIGNALS
// ============================================
async function loadLatestSignals() {
    try {
        
        const response = await fetch(API.signals);
        const data = await response.json();
        
        
        displayLatestSignals(data);
        
    } catch (error) {
        console.error('❌ [SIGNALS] Failed to load signals:', error);
    }
}

function displayLatestSignals(signals) {
    const container = document.getElementById('signalsContainer');
    if (!container) return;
    
    if (signals.length === 0) {
        container.innerHTML = '<div class="empty-state">No signals available for latest day</div>';
        return;
    }
    
    // Get the date from first signal
    const signalDate = new Date(signals[0].date);
    
    let html = `
        <div class="signals-header">
            <div class="signals-info">
                <h3>Latest Day Signals</h3>
                <p class="signals-date">Date: ${formatDate(signalDate)}</p>
            </div>
            <div class="signals-count">${signals.length} signals</div>
        </div>
    `;
    
    // Group signals by indicator
    const signalsByIndicator = {};
    signals.forEach(sig => {
        if (!signalsByIndicator[sig.indicator]) {
            signalsByIndicator[sig.indicator] = [];
        }
        signalsByIndicator[sig.indicator].push(sig);
    });
    
    for (const [indicator, indicatorSignals] of Object.entries(signalsByIndicator)) {
        html += `
            <div class="indicator-group">
                <div class="indicator-title">${indicator} (${indicatorSignals.length} signals)</div>
                <div class="signals-grid">
        `;
        
        indicatorSignals.forEach(sig => {
            html += `
                <div class="signal-card">
                    <div class="signal-card-header">
                        <span class="symbol-badge">${sig.symbol}</span>
                        <span class="signal-badge signal-buy">Pick</span>
                    </div>
                    <div class="signal-card-body">
                        <div class="signal-row">
                            <span class="label">Indicator:</span>
                            <span class="value">${sig.indicator}</span>
                        </div>
                        <div class="signal-row">
                            <span class="label">Value:</span>
                            <span class="value">${sig.value}</span>
                        </div>
                        <div class="signal-row">
                            <span class="label">Date:</span>
                            <span class="value">${formatDate(sig.date)}</span>
                        </div>
                    </div>
                    <div class="signal-card-footer">
                        <a href="/symbol?symbol=${encodeURIComponent(sig.symbol)}" class="view-link">View Details →</a>
                    </div>
                </div>
            `;
        });
        
        html += `
                </div>
            </div>
        `;
    }
    
    container.innerHTML = html;
}

async function loadDashboardData() {
    try {
        const startTime = performance.now();
        
        document.body.classList.add('no-animation');
        
        // Parallel API calls - fetch fresh data
        const fetchStartTime = performance.now();
        
        const [summaryData, signalsData, indicatorsData] = await Promise.all([
            fetch(API.summary).then(r => r.json()),
            fetch(API.signals).then(r => r.json()),
            fetch(API.indicators).then(r => r.json())
        ]);
        
        const fetchEndTime = performance.now();
        
        updateSummaryUI(summaryData, signalsData.length, indicatorsData.length);
        
        // Load latest day signals
        loadLatestSignals();
        
        setTimeout(() => {
            document.body.classList.remove('no-animation');
        }, 100);
        
        const totalTime = performance.now() - startTime;
        
    } catch (error) {
        showError('Failed to load dashboard: ' + error.message);
        console.error('❌ [ERROR]', error);
    }
}

function updateSummaryUI(data, totalSignals, indicatorsCount) {
    const totalSymbols = document.getElementById('totalSymbols');
    const buyCount = document.getElementById('buyCount');
    const totalIndicators = document.getElementById('totalIndicators');
    const latestDate = document.getElementById('latestDate');
    
    if (totalSymbols) totalSymbols.textContent = data.total_symbols || 0;
    if (buyCount) buyCount.textContent = data.buy || 0;
    if (totalIndicators) totalIndicators.textContent = indicatorsCount || 0;
    if (latestDate) latestDate.textContent = `Latest Date: ${formatDate(data.date)}`;
}

async function loadSummaryInfo() {
    try {
        const response = await fetch(API.summary);
        const data = await response.json();
        
        const latestDate = document.getElementById('latestDate');
        if (latestDate) {
            latestDate.textContent = `Latest Date: ${formatDate(data.date)}`;
        }
    } catch (error) {
        console.error('Failed to load summary:', error);
    }
}

// ============================================
// PAGINATION - Display Signals by Page (NOT USED)
// ============================================
// Removed - using only tomorrow's signals now

// ============================================
// GLOBAL OMNI SEARCH
// ============================================
let searchTimeout;
const globalSearch = document.getElementById('globalSearch');
const globalSearchResults = document.getElementById('globalSearchResults');
const clearGlobalSearch = document.getElementById('clearGlobalSearch');

if (globalSearch) {
    globalSearch.addEventListener('input', function() {
        clearTimeout(searchTimeout);
        const query = this.value.trim();
        
        if (clearGlobalSearch) clearGlobalSearch.style.display = query.length > 0 ? 'flex' : 'none';

        if (query.length < 1) {
            globalSearchResults.classList.add('hidden');
            return;
        }

        searchTimeout = setTimeout(async () => {
            try {
                const response = await fetch(`${API.symbols}?q=${encodeURIComponent(query)}`);
                const symbols = await response.json();
                
                globalSearchResults.innerHTML = '';
                
                if (symbols.length === 0) {
                    globalSearchResults.innerHTML = '<div class="px-3 py-3 text-center text-slate-400 text-[10px] font-bold italic">No matching assets found</div>';
                } else {
                    const fragment = document.createDocumentFragment();
                    symbols.slice(0, 12).forEach(itemData => {
                        const { symbol, company_name } = itemData;
                        const item = document.createElement('div');
                        item.className = 'px-3 py-2 hover:bg-slate-50 cursor-pointer flex items-center justify-between group transition-all border-b border-slate-50 last:border-0';
                        
                        const symClean = symbol.replace('NSE:', '');
                        item.innerHTML = `
                            <div class="flex items-center gap-3">
                                <div class="w-8 h-8 rounded-lg bg-primary/5 flex items-center justify-center text-primary font-black text-[10px] group-hover:bg-primary group-hover:text-white transition-all">
                                    ${symClean.charAt(0)}
                                </div>
                                <div class="flex flex-col">
                                    <span class="text-[11px] font-black text-slate-800 leading-tight">${symClean}</span>
                                    <span class="text-[9px] font-bold text-slate-400 line-clamp-1">${company_name || 'Public Company'}</span>
                                </div>
                            </div>
                            <div class="flex items-center gap-2">
                                <span class="text-[8px] font-black text-primary opacity-0 group-hover:opacity-100 transition-all uppercase tracking-widest translate-x-1 group-hover:translate-x-0">Analyze →</span>
                            </div>
                        `;
                        
                        item.addEventListener('click', () => {
                            window.open(`/symbol?symbol=${encodeURIComponent(symbol)}`, '_blank');
                        });
                        fragment.appendChild(item);
                    });
                    globalSearchResults.appendChild(fragment);
                }
                
                globalSearchResults.classList.remove('hidden');
            } catch (error) {
                console.error('Search failed:', error);
            }
        }, 200);
    });

    if (clearGlobalSearch) {
        clearGlobalSearch.addEventListener('click', () => {
            globalSearch.value = '';
            globalSearchResults.classList.add('hidden');
            clearGlobalSearch.style.display = 'none';
            globalSearch.focus();
        });
    }

    document.addEventListener('click', function(event) {
        if (!globalSearch.contains(event.target) && !globalSearchResults.contains(event.target)) {
            globalSearchResults.classList.add('hidden');
        }
    });

    // Ctrl + K shortcut
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
            e.preventDefault();
            globalSearch.focus();
        }
    });
}

// ============================================
// SYMBOL PAGE FUNCTIONS
// ============================================
async function loadSymbolIndicators() {
    if (typeof SYMBOL === 'undefined') return;
    
    try {
        const url = API.symbolIndicators(SYMBOL);
        const allResponse = await fetch(url);
        
        if (!allResponse.ok) {
            throw new Error(`HTTP error! status: ${allResponse.status}`);
        }
        
        const allIndicators = await allResponse.json();
        
        // Remove duplicates
        const uniqueIndicatorsMap = new Map();
        allIndicators.forEach(indicator => {
            const key = `${indicator.date}-${indicator.indicator}`;
            if (!uniqueIndicatorsMap.has(key)) {
                uniqueIndicatorsMap.set(key, indicator);
            }
        });
        
        const uniqueIndicators = Array.from(uniqueIndicatorsMap.values());
        
        const signalFilter = document.getElementById('signalFilter');
        const signal = signalFilter ? signalFilter.value : '';
        
        let filteredIndicators = uniqueIndicators;
        if (signal === 'NULL') {
            filteredIndicators = uniqueIndicators.filter(i => !i.signal);
        } else if (signal) {
            filteredIndicators = uniqueIndicators.filter(i => i.signal === signal);
        }
        
        const tbody = document.getElementById('indicatorsTableBody');
        if (!tbody) return;
        
        if (filteredIndicators.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" class="">No indicators found</td></tr>';
            return;
        }
        
        const fragment = document.createDocumentFragment();
        filteredIndicators.forEach(indicator => {
            const row = document.createElement('tr');
            row.innerHTML = `
                <td>${formatDate(indicator.date)}</td>
                <td>${indicator.indicator}</td>
                <td>${indicator.value !== null ? indicator.value.toFixed(2) : '-'}</td>
                <td>${formatSignal(indicator.signal)}</td>
            `;
            fragment.appendChild(row);
        });
        
        tbody.innerHTML = '';
        tbody.appendChild(fragment);
        
    } catch (error) {
        showError('Failed to load symbol indicators: ' + error.message);
    }
}

// ============================================
// FETCH SYMBOL DATE RANGE
// ============================================
async function fetchSymbolDateRange() {
    if (typeof SYMBOL === 'undefined') return;
    
    try {
        
        const response = await fetch(`/api/symbol/date-range?symbol=${encodeURIComponent(SYMBOL)}`);
        const data = await response.json();
        
        if (data.error) {
            console.error(`❌ [DATE RANGE] Error: ${data.error}`);
            return;
        }
        
        const fromDateInput = document.getElementById('analysisFromDate');
        const toDateInput = document.getElementById('analysisToDate');
        
        if (data.firstDate && data.lastDate) {
            
            // Set min and max for both inputs
            if (fromDateInput) {
                fromDateInput.min = data.firstDate;
                fromDateInput.max = data.lastDate;
                fromDateInput.title = `Data available from ${data.firstDate} to ${data.lastDate}`;
            }
            
            if (toDateInput) {
                toDateInput.min = data.firstDate;
                toDateInput.max = data.lastDate;
                toDateInput.title = `Data available from ${data.firstDate} to ${data.lastDate}`;
            }
            
        } else {
        }
    } catch (error) {
        console.error(`❌ [DATE RANGE] Failed to fetch date range:`, error);
    }
}

async function analyzeSymbol() {
    if (typeof SYMBOL === 'undefined') return;

    const elIndicator = document.getElementById('analysisIndicator');
    const elTarget = document.getElementById('analysisTarget');
    const elDays = document.getElementById('analysisDays');
    const elFromDate = document.getElementById('analysisFromDate');
    const elToDate = document.getElementById('analysisToDate');

    if (!elIndicator || !elTarget || !elDays) return;

    const indicator = elIndicator.value;
    const target = elTarget.value;
    const days = parseInt(elDays.value);
    const fromDate = elFromDate ? elFromDate.value : '';
    const toDate = elToDate ? elToDate.value : '';

    if (!indicator || target === '' || target === null || isNaN(days)) {
        showNotification('Please fill in all fields: Indicator, Target %, and Days', 'warning');
        return;
    }

    // Validate days >= 1
    if (days < 1) {
        // showNotification('⚠️ Days must be at least 1. DAYS=0 is diagnostic only, not suitable for live trading.', 'warning');
        return;
    }

    try {
        // Show loading state
        document.getElementById('analysisLoading').style.display = 'block';
        const _ar = document.getElementById('analysisResult');
        if (_ar) _ar.style.display = 'none';
        
        // Disable analyze button
        const analyzeBtn = document.getElementById('analyzeBtn');
        analyzeBtn.disabled = true;
        analyzeBtn.textContent = 'ANALYZING...';


        let url =
            `/api/analyze?symbol=${encodeURIComponent(SYMBOL)}` +
            `&indicator=${encodeURIComponent(indicator)}` +
            `&target=${target}&days=${days}`;
        
        // Add date filters if provided
        if (fromDate) {
            url += `&from_date=${fromDate}`;
        }
        if (toDate) {
            url += `&to_date=${toDate}`;
        }

        const res = await fetch(url);
        const data = await res.json();

        if (!res.ok || data.error) {
            throw new Error(data.error || 'Analysis failed');
        }

        // Hide loading, show results
        document.getElementById('analysisLoading').style.display = 'none';
        const _ar2 = document.getElementById('analysisResult');
        if (_ar2) _ar2.style.display = 'block';

        // Show sticky stats bars on symbol page
        const statsBar = document.getElementById('symStatsBar');
        if (statsBar) {
            statsBar.classList.remove('hidden');
            statsBar.classList.add('flex', 'animate-in', 'fade-in', 'slide-in-from-top-2');
        }

        // ---- Summary ----
        document.getElementById('aTotal').textContent = data.totalSignals;
        document.getElementById('aCompleted').textContent = data.executedSignals ?? (data.successful + (data.failed || 0));
        document.getElementById('aSuccess').textContent = data.successful;
        document.getElementById('aRate').textContent = data.successRate + '%';
        
        // Secondary metrics for sidebar
        const aRateMetric = document.getElementById('aRateMetric');
        if (aRateMetric) aRateMetric.textContent = data.successRate + '%';
        
        // Total P/L logic
        const plEl = document.getElementById('aTotalPL');
        if (plEl) {
            const details = data.details || [];
            const totalPL = details.reduce((sum, d) => {
                if (d.result === 'SUCCESS' || d.result === 'FAIL') {
                    return sum + (parseFloat(d.profitLoss) || 0);
                }
                return sum;
            }, 0);
            const rounded = Math.round(totalPL * 100) / 100;
            plEl.textContent = (rounded >= 0 ? '+' : '') + rounded.toFixed(2) + '%';
            plEl.className = `text-sm font-black ${rounded >= 0 ? 'text-emerald-500' : 'text-rose-500'}`;
        }

        // ---- Decision badge ----
        const badge = document.getElementById('decisionBadge');
        if (badge) {
            badge.className = 'inline-flex items-center mt-1 text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md text-white';
            if (data.successRate >= 70) {
                badge.textContent = 'High Potential Strategy';
                badge.classList.add('bg-emerald-500');
            } else if (data.successRate >= 50) {
                badge.textContent = 'Moderate Strategy';
                badge.classList.add('bg-amber-500');
            } else {
                badge.textContent = 'Low Accuracy Signal';
                badge.classList.add('bg-rose-500');
            }
        }

        // ---- Details table ----
        const tbody = document.getElementById('detailsTableBody');
        if (tbody) {
            tbody.innerHTML = '';
            if (!data.details || data.details.length === 0) {
                tbody.innerHTML = `<tr><td colspan="6" class="py-10 text-center text-slate-400 font-bold italic text-sm">No signals found for this indicator in history</td></tr>`;
            } else {
                const sortedDetails = [...data.details].sort((a, b) => new Date(b.buyDate) - new Date(a.buyDate));
                sortedDetails.forEach(d => {
                    const tr = document.createElement('tr');
                    tr.className = "group hover:bg-slate-50 transition-colors";
                    
                    let resultColor = "text-slate-400 bg-slate-50";
                    let resultText = d.result;
                    if (d.result === 'SUCCESS') { resultColor = "text-emerald-600 bg-emerald-50 font-black"; resultText = 'Done'; }
                    else if (d.result === 'FAIL' || d.result === 'FAILED') { resultColor = "text-rose-600 bg-rose-50 font-black"; resultText = 'Fall'; }
                    else if (d.result === 'OPEN') { resultColor = "text-amber-600 bg-amber-50 font-black"; resultText = 'In Process'; }
                    else if (d.result === 'NOT_TRADED') { resultColor = "text-slate-400 bg-slate-50"; resultText = 'NA'; }

                    // Determine executed status color based on result
                    let executedColor = 'text-slate-300';
                    if (d.result === 'NOT_TRADED') {
                        executedColor = 'text-slate-300';
                    } else if (d.result === 'FAIL' || d.result === 'FAILED') {
                        executedColor = 'text-rose-600';
                    } else {
                        executedColor = 'text-primary';
                    }

                    tr.innerHTML = `
                        <td class="py-2.5 px-4 text-xs font-bold text-slate-600">${formatDate(d.buyDate)}</td>
                        <td class="py-2.5 px-3 text-xs font-black text-slate-900 font-mono">₹${d.buyPrice}</td>
                        <td class="py-2.5 px-3 text-center">
                            <span class="text-[9px] font-black uppercase ${executedColor}">
                                ${d.result === 'NOT_TRADED' ? 'Skipped' : 'Passed'}
                            </span>
                        </td>
                        <td class="py-2.5 px-3 text-center text-xs font-black text-slate-900 font-mono">₹${d.targetPrice}</td>
                        <td class="py-2.5 px-3 text-center">
                            ${d.daysChecked != null && d.result !== 'NOT_TRADED'
                                ? `<span class="text-[9px] font-bold text-slate-500">${d.daysChecked}</span>`
                                : `<span class="text-[9px] text-slate-300">—</span>`}
                        </td>
                        <td class="py-2.5 px-3 text-center">
                            <span class="px-2 py-0.5 rounded-md text-[9px] uppercase tracking-widest ${resultColor}">
                                ${resultText}
                            </span>
                        </td>
                    `;
                    tbody.appendChild(tr);
                });
            }
        }

        // Auto-load chart for the selected indicator
        autoLoadChartForIndicator(indicator);

        // Re-enable button
        analyzeBtn.disabled = false;
        analyzeBtn.textContent = 'ANALYZE';

    } catch (err) {
        document.getElementById('analysisLoading').style.display = 'none';
        showError('Analysis failed: ' + err.message);
        
        // Re-enable button
        const analyzeBtn = document.getElementById('analyzeBtn');
        analyzeBtn.disabled = false;
        analyzeBtn.textContent = 'ANALYZE';
    }
}

// Auto-load chart based on indicator type
function autoLoadChartForIndicator(indicator) {
    if (!indicator) return;
    
    
    // Determine indicator type and set appropriate dropdown
    if (indicator.includes('SMA')) {
        const smaSelect = document.getElementById('smaSelect');
        if (smaSelect) {
            smaSelect.value = indicator;
        }
    } else if (indicator.includes('RSI')) {
        const rsiSelect = document.getElementById('rsiSelect');
        if (rsiSelect) {
            rsiSelect.value = indicator;
        }
    } else if (indicator.includes('BB')) {
        // For BB indicators, set the dropdown to the exact indicator value
        const bbMatch = indicator.match(/BB(\d+)_(Upper|Middle|Lower)/);
        if (bbMatch) {
            const period = bbMatch[1];
            const type = bbMatch[2];
            const bbSelect = document.getElementById('bbSelect');
            if (bbSelect) {
                // The dropdown value is the full indicator name (e.g., BB50_Lower)
                bbSelect.value = indicator;
            }
        }
    } else if (indicator === 'Short' || indicator === 'Long' || indicator === 'Standard') {
        const macdSelect = document.getElementById('macdSelect');
        if (macdSelect) {
            macdSelect.value = indicator;
        }
    } else if (indicator.includes('STOCH')) {
        const stochSelect = document.getElementById('stochSelect');
        if (stochSelect) {
            stochSelect.value = indicator;
        }
    }
    
    // Update the chart with the selected indicator
    setTimeout(() => {
        updateChart();
    }, 300);
}

async function loadChartIndicators() {
    if (typeof SYMBOL === 'undefined') return;
    
    try {
        const response = await fetch(API.indicators);
        const indicators = await response.json();
        
        
        const smaSelect = document.getElementById('smaSelect');
        const rsiSelect = document.getElementById('rsiSelect');
        const bbSelect = document.getElementById('bbSelect');
        const macdSelect = document.getElementById('macdSelect');
        const stochSelect = document.getElementById('stochSelect');
        
        if (smaSelect) {
            const smaIndicators = indicators.filter(i => i.includes('SMA'));
            const fragment = document.createDocumentFragment();
            smaIndicators.forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                option.textContent = indicator;
                fragment.appendChild(option);
            });
            smaSelect.appendChild(fragment);
        }
        
        if (rsiSelect) {
            const rsiIndicators = indicators.filter(i => i.includes('RSI'));
            const fragment = document.createDocumentFragment();
            rsiIndicators.forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                option.textContent = indicator;
                fragment.appendChild(option);
            });
            rsiSelect.appendChild(fragment);
        }
        
        if (bbSelect) {
            const fragment = document.createDocumentFragment();
            // Get all BB indicators (Upper, Middle, Lower)
            const bbIndicators = indicators.filter(i => i.includes('BB'));
            
            // Group by period
            const bbByPeriod = {};
            bbIndicators.forEach(ind => {
                const match = ind.match(/BB(\d+)_(Upper|Middle|Lower)/);
                if (match) {
                    const period = match[1];
                    const type = match[2];
                    if (!bbByPeriod[period]) {
                        bbByPeriod[period] = {};
                    }
                    bbByPeriod[period][type] = ind;
                }
            });
            
            
            // Add options for each period (use Lower band for BUY signals)
            Object.keys(bbByPeriod).sort((a, b) => parseInt(a) - parseInt(b)).forEach(period => {
                // Prefer Lower band (where BUY signals typically are), fallback to Middle
                const bbValue = bbByPeriod[period].Lower || bbByPeriod[period].Middle;
                if (bbValue) {
                    const option = document.createElement('option');
                    option.value = bbValue;
                    option.textContent = `BB${period}`;
                    fragment.appendChild(option);
                }
            });
            
            bbSelect.appendChild(fragment);
        }
        
        if (macdSelect) {
            const fragment = document.createDocumentFragment();
            const placeholder = document.createElement('option');
            placeholder.value = '';
            placeholder.textContent = 'MACD';
            fragment.appendChild(placeholder);
            
            ['Short', 'Long', 'Standard'].forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                option.textContent = indicator;
                fragment.appendChild(option);
            });
            macdSelect.appendChild(fragment);
            macdSelect.selectedIndex = 3; // Default to Standard (Index 3 because 0 is MACD, 1 is Short, 2 is Long, 3 is Standard)
        }
        
        if (stochSelect) {
            const stochIndicators = indicators.filter(i => i.includes('STOCH'));
            const fragment = document.createDocumentFragment();
            stochIndicators.forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                option.textContent = indicator;
                fragment.appendChild(option);
            });
            stochSelect.appendChild(fragment);
        }
        
        
        // Also load analysis indicators (await to ensure dropdown is populated)
        await loadAnalysisIndicators(indicators);
        
    } catch (error) {
        console.error('❌ [CHART] Failed to load chart indicators:', error);
        showError('Failed to load chart indicators: ' + error.message);
    }
}

async function loadAnalysisIndicators(indicators = null) {
    if (typeof SYMBOL === 'undefined') return;
    
    try {
        
        // If indicators not provided, fetch them
        if (!indicators) {
            const response = await fetch(API.indicators);
            indicators = await response.json();
        }
        
        
        const analysisSelect = document.getElementById('analysisIndicator');
        if (!analysisSelect) {
            return;
        }
        
        // Clear existing options except the first one (placeholder)
        while (analysisSelect.options.length > 1) {
            analysisSelect.remove(1);
        }
        
        // Filter indicators by type
        const smaIndicators = indicators.filter(i => i.includes('SMA')).sort();
        const rsiIndicators = indicators.filter(i => i.includes('RSI')).sort();
        const bbIndicators = indicators.filter(i => i.includes('BB')).sort();
        const macdIndicators = indicators.filter(i => ['Short', 'Long', 'Standard'].includes(i));
        const stochIndicators = indicators.filter(i => i.includes('STOCH')).sort();
        
        // Add SMA group
        if (smaIndicators.length > 0) {
            const smaGroup = document.createElement('optgroup');
            smaGroup.label = 'SMA Indicators';
            smaIndicators.forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                option.textContent = indicator;
                smaGroup.appendChild(option);
            });
            analysisSelect.appendChild(smaGroup);
        }
        
        // Add RSI group
        if (rsiIndicators.length > 0) {
            const rsiGroup = document.createElement('optgroup');
            rsiGroup.label = 'RSI Indicators';
            rsiIndicators.forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                option.textContent = indicator;
                rsiGroup.appendChild(option);
            });
            analysisSelect.appendChild(rsiGroup);
        }
        
        // Add BB group
        if (bbIndicators.length > 0) {
            const bbGroup = document.createElement('optgroup');
            bbGroup.label = 'Bollinger Bands';
            bbIndicators.forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                // Format display name (e.g., "BB10_Upper" -> "BB10 Upper")
                const displayName = indicator.replace('_', ' ');
                option.textContent = displayName;
                bbGroup.appendChild(option);
            });
            analysisSelect.appendChild(bbGroup);
        }
        
        // Add MACD group
        if (macdIndicators.length > 0) {
            const macdGroup = document.createElement('optgroup');
            macdGroup.label = 'MACD Indicators';
            macdIndicators.forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                option.textContent = `MACD ${indicator}`;
                macdGroup.appendChild(option);
            });
            analysisSelect.appendChild(macdGroup);
        }
        
        // Add Stochastic group
        if (stochIndicators.length > 0) {
            const stochGroup = document.createElement('optgroup');
            stochGroup.label = 'Stochastic Indicators';
            stochIndicators.forEach(indicator => {
                const option = document.createElement('option');
                option.value = indicator;
                option.textContent = indicator;
                stochGroup.appendChild(option);
            });
            analysisSelect.appendChild(stochGroup);
        }
        
        
    } catch (error) {
        console.error('❌ [ANALYSIS] Failed to load analysis indicators:', error);
    }
}

function updateAnalysisPeriods() {
    // No longer needed - all indicators are now directly selectable
}

let priceChart = null;
let bbChart = null;
let rsiChart = null;
let macdChart = null;
let stochChart = null;

// Expose charts globally for zoom buttons in symbol.html
Object.defineProperties(window, {
    priceChart: { get: () => priceChart, configurable: true },
    bbChart:    { get: () => bbChart,    configurable: true },
    rsiChart:   { get: () => rsiChart,   configurable: true },
    macdChart:  { get: () => macdChart,  configurable: true },
    stochChart: { get: () => stochChart, configurable: true },
});

async function updateChart() {
    if (typeof SYMBOL === 'undefined') return;
    
    try {
        const smaSelect = document.getElementById('smaSelect');
        const rsiSelect = document.getElementById('rsiSelect');
        const bbSelect = document.getElementById('bbSelect');
        const macdSelect = document.getElementById('macdSelect');
        const stochSelect = document.getElementById('stochSelect');
        
        const sma = smaSelect ? smaSelect.value : '';
        const rsi = rsiSelect ? rsiSelect.value : '';
        const bb = bbSelect ? bbSelect.value : '';
        const macd = macdSelect ? macdSelect.value : '';
        const stoch = stochSelect ? stochSelect.value : '';
        
        // Build URL with query parameters for selected indicators
        let url = API.symbolChart(SYMBOL);
        const params = new URLSearchParams();
        if (sma) params.append('sma', sma);
        if (rsi) params.append('rsi', rsi);
        if (bb) params.append('bb', bb);
        if (macd) params.append('macd', macd);
        if (stoch) params.append('stoch', stoch);
        
        if (params.toString()) {
            url += '&' + params.toString();
        }
        
        
        const response = await fetch(url);
        const data = await response.json();
        
        if (data.length > 0) {
        }
        
        if (data.length === 0) {
            showError('No chart data available');
            return;
        }
        
        // ===== CHART 1: PRICE + SMA =====
        const priceContainer = document.getElementById('priceChart');
        if (priceContainer && typeof LightweightCharts !== 'undefined') {
            if (priceChart) {
                priceChart.remove();
            }
            
            priceChart = LightweightCharts.createChart(priceContainer, {
                width: priceContainer.clientWidth,
                height: priceContainer.clientHeight,
                layout: {
                    backgroundColor: '#ffffff',
                    textColor: '#333333',
                    fontSize: 12,
                },
                grid: {
                    vertLines: { color: '#f0f0f0', style: 1, visible: true },
                    horzLines: { color: '#f0f0f0', style: 1, visible: true },
                },
                timeScale: {
                    borderColor: '#cccccc',
                    timeVisible: true,
                    secondsVisible: false,
                },
                rightPriceScale: {
                    borderColor: '#cccccc',
                    scaleMargins: { top: 0.05, bottom: 0.05 },
                },
                crosshair: { mode: 1 },
                handleScroll: { mouseWheel: false, pressedMouseMove: true },
                handleScale:  { mouseWheel: false, pinch: false },
            });
            
            // Price line
            const priceSeries = priceChart.addLineSeries({
                color: '#2563eb',
                lineWidth: 2,
                title: `${SYMBOL} Price`,
            });
            
            const priceData = data.map(d => ({
                time: d.date,
                value: d.price
            }));
            
            priceSeries.setData(priceData);
            
            // SMA line if selected
            if (sma && data.some(d => d.sma !== null)) {
                const smaSeries = priceChart.addLineSeries({
                    color: '#10b981',
                    lineWidth: 2,
                    title: sma,
                });
                
                const smaData = data
                    .filter(d => d.sma !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.sma
                    }));
                
                smaSeries.setData(smaData);
            }
            
            // Add BUY signal markers for SMA
            if (sma && data.some(d => d.sma_signal === 'BUY')) {
                const buySignals = data
                    .filter(d => d.sma_signal === 'BUY' && d.price !== null)
                    .map(d => ({
                        time: d.date,
                        position: 'belowBar',
                        color: '#10b981',
                        shape: 'arrowUp',
                        text: 'BUY',
                        size: 2
                    }));
                
                if (buySignals.length > 0) {
                    priceSeries.setMarkers(buySignals);
                }
            }
            
            priceChart.timeScale().fitContent();
        }
        
        // ===== CHART 2: BOLLINGER BANDS =====
        const bbContainer = document.getElementById('bbChart');
        if (bbContainer && typeof LightweightCharts !== 'undefined') {
            if (bbChart) {
                bbChart.remove();
            }
            
            if (bb && data.some(d => d.bb_upper !== null || d.bb_lower !== null || d.bb_middle !== null)) {
                bbContainer.classList.remove('hidden');
                
                bbChart = LightweightCharts.createChart(bbContainer, {
                    width: bbContainer.clientWidth,
                    height: bbContainer.clientHeight,
                    layout: {
                        backgroundColor: '#ffffff',
                        textColor: '#333333',
                        fontSize: 12,
                    },
                    grid: {
                        vertLines: { color: '#f0f0f0', style: 1, visible: true },
                        horzLines: { color: '#f0f0f0', style: 1, visible: true },
                    },
                    timeScale: {
                        borderColor: '#cccccc',
                        timeVisible: true,
                        secondsVisible: false,
                    },
                    rightPriceScale: {
                        borderColor: '#cccccc',
                        scaleMargins: { top: 0.05, bottom: 0.05 },
                    },
                    crosshair: { mode: 1 },
                    handleScroll: { mouseWheel: false, pressedMouseMove: true },
                    handleScale:  { mouseWheel: false, pinch: false },
                });
                
                // Price reference line
                const bbPriceSeries = bbChart.addLineSeries({
                    color: '#475569',
                    lineWidth: 2,
                    title: `${SYMBOL} Price`,
                });
                
                const bbPriceData = data.map(d => ({
                    time: d.date,
                    value: d.price
                }));
                
                bbPriceSeries.setData(bbPriceData);
                
                // Upper band
                const bbUpperSeries = bbChart.addLineSeries({
                    color: '#ef4444',
                    lineWidth: 2,
                    lineStyle: 2,
                    title: `${bb} Upper`,
                });
                
                const bbUpperData = data
                    .filter(d => d.bb_upper !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.bb_upper
                    }));
                
                bbUpperSeries.setData(bbUpperData);
                
                // Middle band
                const bbMiddleSeries = bbChart.addLineSeries({
                    color: '#f59e0b',
                    lineWidth: 2,
                    title: `${bb} Middle`,
                });
                
                const bbMiddleData = data
                    .filter(d => d.bb_middle !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.bb_middle
                    }));
                
                bbMiddleSeries.setData(bbMiddleData);
                
                // Lower band
                const bbLowerSeries = bbChart.addLineSeries({
                    color: '#10b981',
                    lineWidth: 2,
                    lineStyle: 2,
                    title: `${bb} Lower`,
                });
                
                const bbLowerData = data
                    .filter(d => d.bb_lower !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.bb_lower
                    }));
                
                bbLowerSeries.setData(bbLowerData);
                
                // Add BUY signal markers for BB
                const bbBuySignals = data
                    .filter(d => d.bb_signal === 'BUY' && d.price !== null)
                    .map(d => ({
                        time: d.date,
                        position: 'belowBar',
                        color: '#10b981',
                        shape: 'arrowUp',
                        text: 'BUY',
                        size: 2
                    }));
                
                
                if (bbBuySignals.length > 0) {
                    bbPriceSeries.setMarkers(bbBuySignals);
                }
                
                bbChart.timeScale().fitContent();
            } else {
                bbContainer.classList.add('hidden');
                if (bbChart) {
                    bbChart.remove();
                    bbChart = null;
                }
            }
        }
        
        // ===== CHART 3: RSI =====
        const rsiContainer = document.getElementById('rsiChart');
        if (rsiContainer && typeof LightweightCharts !== 'undefined') {
            if (rsiChart) {
                rsiChart.remove();
            }
            
            if (rsi && data.some(d => d.rsi !== null)) {
                rsiContainer.classList.remove('hidden');
                
                rsiChart = LightweightCharts.createChart(rsiContainer, {
                    width: rsiContainer.clientWidth,
                    height: rsiContainer.clientHeight,
                    layout: {
                        backgroundColor: '#fafafa',
                        textColor: '#333333',
                        fontSize: 11,
                    },
                    grid: {
                        vertLines: { color: '#f0f0f0', style: 1, visible: true },
                        horzLines: { color: '#f0f0f0', style: 1, visible: true },
                    },
                    timeScale: {
                        borderColor: '#cccccc',
                        timeVisible: false,
                        secondsVisible: false,
                    },
                    rightPriceScale: {
                        borderColor: '#cccccc',
                        scaleMargins: { top: 0.05, bottom: 0.05 },
                        entireTextOnly: true,
                    },
                    crosshair: { mode: 1 },
                    handleScroll: { mouseWheel: false, pressedMouseMove: true },
                    handleScale:  { mouseWheel: false, pinch: false },
                });
                
                const rsiSeries = rsiChart.addLineSeries({
                    color: '#ef4444',
                    lineWidth: 2,
                    title: rsi,
                });
                
                const rsiData = data
                    .filter(d => d.rsi !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.rsi
                    }));
                
                rsiSeries.setData(rsiData);
                
                if (rsiData.length > 0) {
                    const overBoughtSeries = rsiChart.addLineSeries({
                        color: '#dc2626',
                        lineWidth: 1,
                        lineStyle: 2,
                        title: 'Overbought (70)',
                    });
                    
                    
                    
                    const firstTime = rsiData[0].time;
                    const lastTime = rsiData[rsiData.length - 1].time;
                    
                    overBoughtSeries.setData([
                        { time: firstTime, value: 70 },
                        { time: lastTime, value: 70 }
                    ]);
                    
                }
                
                // Add BUY signal markers for RSI
                const rsiBuySignals = data
                    .filter(d => d.rsi_signal === 'BUY' && d.rsi !== null)
                    .map(d => ({
                        time: d.date,
                        position: 'belowBar',
                        color: '#10b981',
                        shape: 'arrowUp',
                        text: 'BUY',
                        size: 2
                    }));
                
                if (rsiBuySignals.length > 0) {
                    rsiSeries.setMarkers(rsiBuySignals);
                }
                
                rsiChart.timeScale().fitContent();
            } else {
                rsiContainer.classList.add('hidden');
                if (rsiChart) {
                    rsiChart.remove();
                    rsiChart = null;
                }
            }
        }
        
        // ===== CHART 4: MACD =====
        const macdContainer = document.getElementById('macdChart');
        
        if (macdContainer && typeof LightweightCharts !== 'undefined') {
            if (macdChart) {
                macdChart.remove();
            }
            
            
            if (macd && data.some(d => d.macd_line !== null || d.macd_signal !== null || d.macd_histogram !== null)) {
                macdContainer.classList.remove('hidden');
                
                
                macdChart = LightweightCharts.createChart(macdContainer, {
                    width: macdContainer.clientWidth,
                    height: macdContainer.clientHeight,
                    layout: {
                        backgroundColor: '#ffffff',
                        textColor: '#333333',
                        fontSize: 11,
                    },
                    grid: {
                        vertLines: { color: '#f0f0f0', style: 1, visible: true },
                        horzLines: { color: '#f0f0f0', style: 1, visible: true },
                    },
                    timeScale: {
                        borderColor: '#cccccc',
                        timeVisible: true,
                        secondsVisible: false,
                    },
                    rightPriceScale: {
                        borderColor: '#cccccc',
                        scaleMargins: { top: 0.05, bottom: 0.05 },
                    },
                    crosshair: { 
                        mode: 1,
                        vertLine: {
                            width: 1,
                            color: '#758696',
                            style: 3,
                        },
                        horzLine: {
                            width: 1,
                            color: '#758696',
                            style: 3,
                        },
                    },
                    handleScroll: { mouseWheel: false, pressedMouseMove: true },
                    handleScale:  { mouseWheel: false, pinch: false },
                });
                
                // MACD Histogram (draw first, so it's in the background)
                const macdHistData = data
                    .filter(d => d.macd_histogram !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.macd_histogram,
                        color: d.macd_histogram >= 0 ? 'rgba(38, 166, 154, 0.5)' : 'rgba(239, 83, 80, 0.5)'
                    }));
                
                
                let macdHistSeries = null;
                if (macdHistData.length > 0) {
                    macdHistSeries = macdChart.addHistogramSeries({
                        priceFormat: {
                            type: 'price',
                            precision: 4,
                            minMove: 0.0001,
                        },
                        title: 'Histogram',
                    });
                    macdHistSeries.setData(macdHistData);
                }
                
                // MACD Line (blue)
                const macdLineData = data
                    .filter(d => d.macd_line !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.macd_line
                    }));
                
                
                let macdLineSeries = null;
                if (macdLineData.length > 0) {
                    macdLineSeries = macdChart.addLineSeries({
                        color: '#2962FF',
                        lineWidth: 2,
                        title: 'MACD',
                        priceFormat: {
                            type: 'price',
                            precision: 4,
                            minMove: 0.0001,
                        },
                    });
                    macdLineSeries.setData(macdLineData);
                }
                
                // MACD Signal Line (orange/red)
                const macdSignalData = data
                    .filter(d => d.macd_signal !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.macd_signal
                    }));
                
                
                if (macdSignalData.length > 0) {
                    const macdSignalSeries = macdChart.addLineSeries({
                        color: '#FF6D00',
                        lineWidth: 2,
                        title: 'Signal',
                        priceFormat: {
                            type: 'price',
                            precision: 4,
                            minMove: 0.0001,
                        },
                    });
                    macdSignalSeries.setData(macdSignalData);
                }
                
                // Add zero line for reference
                if (macdLineData.length > 0) {
                    const zeroLineSeries = macdChart.addLineSeries({
                        color: '#787B86',
                        lineWidth: 1,
                        lineStyle: 2, // dashed
                        title: 'Zero',
                        priceLineVisible: false,
                        lastValueVisible: false,
                    });
                    
                    const firstTime = macdLineData[0].time;
                    const lastTime = macdLineData[macdLineData.length - 1].time;
                    
                    zeroLineSeries.setData([
                        { time: firstTime, value: 0 },
                        { time: lastTime, value: 0 }
                    ]);
                }
                
                // Add BUY signal markers for MACD
                const macdBuySignals = data
                    .filter(d => d.macd_signal_flag === 'BUY' && d.macd_line !== null)
                    .map(d => ({
                        time: d.date,
                        position: 'belowBar',
                        color: '#10b981',
                        shape: 'arrowUp',
                        text: 'BUY',
                        size: 2
                    }));
                
                
                if (macdBuySignals.length > 0 && macdLineSeries) {
                    macdLineSeries.setMarkers(macdBuySignals);
                }
                
                macdChart.timeScale().fitContent();
            } else {
                macdContainer.classList.add('hidden');
                if (macdChart) {
                    macdChart.remove();
                    macdChart = null;
                }
            }
        }
        
        // ===== CHART 5: STOCHASTIC =====
        const stochContainer = document.getElementById('stochChart');
        
        if (stochContainer && typeof LightweightCharts !== 'undefined') {
            if (stochChart) {
                stochChart.remove();
            }
            
            if (stoch && data.some(d => d.stoch_k !== null)) {
                stochContainer.classList.remove('hidden');
                
                stochChart = LightweightCharts.createChart(stochContainer, {
                    width: stochContainer.clientWidth,
                    height: stochContainer.clientHeight,
                    layout: {
                        backgroundColor: '#fafafa',
                        textColor: '#333333',
                        fontSize: 11,
                    },
                    grid: {
                        vertLines: { color: '#f0f0f0', style: 1, visible: true },
                        horzLines: { color: '#f0f0f0', style: 1, visible: true },
                    },
                    timeScale: {
                        borderColor: '#cccccc',
                        timeVisible: false,
                        secondsVisible: false,
                    },
                    rightPriceScale: {
                        borderColor: '#cccccc',
                        scaleMargins: { top: 0.05, bottom: 0.05 },
                    },
                    crosshair: { mode: 1 },
                    handleScroll: { mouseWheel: false, pressedMouseMove: true },
                    handleScale:  { mouseWheel: false, pinch: false },
                });
                
                // %K Line
                const stochKSeries = stochChart.addLineSeries({
                    color: '#3b82f6',
                    lineWidth: 2,
                    title: '%K',
                });
                
                const stochKData = data
                    .filter(d => d.stoch_k !== null)
                    .map(d => ({
                        time: d.date,
                        value: d.stoch_k
                    }));
                
                if (stochKData.length > 0) {
                    stochKSeries.setData(stochKData);
                    
                    // %D Line
                    const stochDSeries = stochChart.addLineSeries({
                        color: '#ef4444',
                        lineWidth: 2,
                        title: '%D',
                    });
                    
                    const stochDData = data
                        .filter(d => d.stoch_d !== null)
                        .map(d => ({
                            time: d.date,
                            value: d.stoch_d
                        }));
                    
                    if (stochDData.length > 0) {
                        stochDSeries.setData(stochDData);
                    }
                    
                    // Overbought line (80)
                    const overboughtSeries = stochChart.addLineSeries({
                        color: '#dc2626',
                        lineWidth: 1,
                        lineStyle: 2,
                        title: 'Overbought (80)',
                    });
                    
                    const firstTime = stochKData[0].time;
                    const lastTime = stochKData[stochKData.length - 1].time;
                    
                    overboughtSeries.setData([
                        { time: firstTime, value: 80 },
                        { time: lastTime, value: 80 }
                    ]);
                    
                }
                
                // Add BUY signal markers for Stochastic
                const stochBuySignals = data
                    .filter(d => d.stoch_signal === 'BUY' && d.stoch_k !== null)
                    .map(d => ({
                        time: d.date,
                        position: 'belowBar',
                        color: '#10b981',
                        shape: 'arrowUp',
                        text: 'BUY',
                        size: 2
                    }));
                
                if (stochBuySignals.length > 0) {
                    stochKSeries.setMarkers(stochBuySignals);
                }
                
                stochChart.timeScale().fitContent();
            } else {
                stochContainer.classList.add('hidden');
                if (stochChart) {
                    stochChart.remove();
                    stochChart = null;
                }
            }
        }
        
    } catch (error) {
        showError('Failed to load chart data: ' + error.message);
    }
}

// ============================================
// DASHBOARD ANALYSIS FUNCTIONS
// ============================================
async function analyzeDashboard() {
    const target = document.getElementById('dashboardTarget').value;
    const days = document.getElementById('dashboardDays').value;

    if (!target || !days) {
        showNotification('Fill target and days', 'warning');
        return;
    }

    try {
        // Show loading state
        document.getElementById('loadingState').classList.remove('hidden');
        document.getElementById('resultsSection').classList.add('hidden');

        const startTime = performance.now();

        // PROGRESSIVE LOADING: Load first 50 results immediately
        let allResults = [];
        let offset = 0;
        let hasMore = true;
        let isFirstBatch = true;
        
        while (hasMore) {
            const analyzeUrl = `/api/analyze-progressive?target=${target}&days=${days}&batch_size=50&offset=${offset}`;
            const response = await fetch(analyzeUrl);
            const data = await response.json();

            if (!response.ok || data.error) {
                throw new Error(data.error || 'Analysis failed');
            }

            // Add results from this batch
            if (data.results && data.results.length > 0) {
                allResults = allResults.concat(data.results);
                
                // Show first batch immediately
                if (isFirstBatch) {
                    
                    // Show results section with first batch
                    document.getElementById('loadingState').classList.add('hidden');
                    document.getElementById('resultsSection').classList.remove('hidden');
                    
                    // Display first batch
                    displayDashboardResults(allResults, target, days, {
                        isPartial: true,
                        loaded: allResults.length,
                        total: data.total_signals
                    });
                    
                    isFirstBatch = false;
                } else {
                    // Update with accumulated results
                    displayDashboardResults(allResults, target, days, {
                        isPartial: hasMore,
                        loaded: allResults.length,
                        total: data.total_signals
                    });
                }
            }

            // Check if there are more results
            hasMore = data.has_more;
            offset = data.next_offset || 0;
            
            // Break if no more results
            if (!hasMore) {
                break;
            }
        }

        const endTime = performance.now();

        // Final update with all results
        displayDashboardResults(allResults, target, days, {
            isPartial: false,
            loaded: allResults.length,
            total: allResults.length
        });

        // Calculate average success rate
        const avgSuccessRate = allResults.length > 0 
            ? (allResults.reduce((sum, r) => sum + r.successRate, 0) / allResults.length).toFixed(2)
            : 0;

        showNotification(`✅ Analyzed ${allResults.length} signals - Avg success: ${avgSuccessRate}%`, 'success');

    } catch (error) {
        document.getElementById('loadingState').classList.add('hidden');
        showError('Dashboard analysis failed: ' + error.message);
        console.error('❌ [ERROR]', error);
    }
}

function displaySkeletonLoaders(count = 6) {
    const container = document.getElementById('resultsContainer');
    
    let html = `
        <div class="results-progress-header">
            <span class="progress-count">
                📊 <strong>Loading</strong> results...
            </span>
            <span class="progress-indicator">
                <span class="loading-dots">
                    <span class="loading-dot"></span>
                    <span class="loading-dot"></span>
                    <span class="loading-dot"></span>
                </span>
            </span>
        </div>
        
        <table class="results-table skeleton-table">
            <thead>
                <tr>
                    <th class="col-no">No.</th>
                    <th class="col-symbol">Company Symbol</th>
                    <th class="col-indicator">Indicator</th>
                    <th class="col-total">Total Signals</th>
                    <th class="col-success">Rise</th>
                    <th class="col-failure">Fall</th>
                    <th class="col-open">In Process</th>
                    <th class="col-rate">Ratio</th>
                    <th class="col-action">Action</th>
                </tr>
            </thead>
            <tbody>
    `;
    
    for (let i = 0; i < count; i++) {
        html += `
            <tr class="skeleton-row">
                <td><div class="skeleton-line short"></div></td>
                <td><div class="skeleton-line"></div></td>
                <td><div class="skeleton-line"></div></td>
                <td><div class="skeleton-line short"></div></td>
                <td><div class="skeleton-line short"></div></td>
                <td><div class="skeleton-line short"></div></td>
                <td><div class="skeleton-line short"></div></td>
                <td><div class="skeleton-line short"></div></td>
                <td><div class="skeleton-line"></div></td>
            </tr>
        `;
    }
    
    html += `
            </tbody>
        </table>
    `;
    
    container.innerHTML = html;
}

function displayDashboardResults(results, target, days, progressInfo = null) {
    const container = document.getElementById('resultsContainer');

    if (results.length === 0) {
        container.innerHTML = '<div class="empty-state">No results found</div>';
        return;
    }

    // Show progress header if loading more
    let progressHeader = '';
    if (progressInfo && progressInfo.isPartial) {
        const percentage = Math.round((progressInfo.loaded / progressInfo.total) * 100);
        progressHeader = `
            <div class="results-progress-header loading">
                <span class="progress-count">
                    📊 Loading <strong>${progressInfo.loaded}</strong> of <strong>${progressInfo.total}</strong> results...
                </span>
                <span class="progress-bar-container">
                    <span class="progress-bar" style="width: ${percentage}%"></span>
                </span>
                <span class="progress-percentage">${percentage}%</span>
            </div>
        `;
    } else {
        progressHeader = `
            <div class="results-progress-header">
                <span class="progress-count">
                    ✅ <strong>${results.length}</strong> result${results.length !== 1 ? 's' : ''} loaded
                </span>
            </div>
        `;
    }

    let html = progressHeader + `
        <table class="results-table">
            <thead>
                <tr>
                    <th class="col-no">No.</th>
                    <th class="col-symbol">Company Symbol</th>
                    <th class="col-indicator">Indicator</th>
                    <th class="col-total">Total Signals</th>
                    <th class="col-success">Rise</th>
                    <th class="col-failure">Fall</th>
                    <th class="col-open">In Process</th>
                    <th class="col-rate">Ratio</th>
                    <th class="col-action">Action</th>
                </tr>
            </thead>
            <tbody>
    `;

    results.forEach((result, index) => {
        const totalSignals = result.totalSignals || 0;
        const completedTrades = result.completedTrades || 0;
        const successful = result.successful || 0;
        const openTrades = result.openTrades || 0;
        const successRate = result.successRate || 0;
        const failureSignals = completedTrades - successful;
        const successClass = successRate >= 70 ? 'high' : successRate >= 50 ? 'medium' : 'low';
        
        html += `
            <tr>
                <td class="rank">${index + 1}</td>
                <td class="symbol"><span class="cursor-pointer" data-sym="${result.symbol.replace('NSE:', '')}">${result.symbol.replace('NSE:', '')}</span></td>
                <td class="col-indicator"><span class="indicator">${result.indicator}</span></td>
                <td class="center">${totalSignals}</td>
                <td class="center"><span class="badge badge-success">${successful}</span></td>
                <td class="center"><span class="badge badge-failure">${failureSignals}</span></td>
                <td class="center"><span class="badge badge-open">${openTrades}</span></td>
                <td class="center"><span class="badge badge-rate success-rate-${successClass}">${successRate}%</span></td>
                <td class="center">
                    <a href="/symbol?symbol=${encodeURIComponent(result.symbol)}&indicator=${encodeURIComponent(result.indicator)}" class="btn-view">
                        VIEW DETAILS
                    </a>
                </td>
            </tr>
        `;
    });

    html += `
            </tbody>
        </table>
    `;

    container.innerHTML = html;
}

// ============================================
// LOAD AND DISPLAY AVAILABLE INDICATORS
// ============================================
// LOAD AND DISPLAY AVAILABLE INDICATORS
// ============================================
// LOAD DASHBOARD SIGNALS ON PAGE LOAD
// ============================================
async function loadDashboardSignals() {
    try {
        
        // Load summary info
        const summaryResponse = await fetch(API.summary);
        const summaryData = await summaryResponse.json();
        
        // Update summary display if element exists
        const summaryDiv = document.getElementById('dashboardSummary');
        if (summaryDiv) {
            summaryDiv.innerHTML = `
                <div class="summary-card">
                    <h3>Current Signals</h3>
                    <p class="big-number">${summaryData.buy || 0}</p>
                    <p class="label">Signals</p>
                    <p class="date">Date: ${summaryData.date || 'N/A'}</p>
                </div>
            `;
        }
        
        
    } catch (error) {
        console.error('❌ [DASHBOARD] Error loading signals:', error);
    }
}

// ============================================
// LOAD AND DISPLAY AVAILABLE INDICATORS
// ============================================
async function loadAvailableIndicators() {
    // If the new static ind-pill HTML is already present, skip — no need to generate badges
    const listElement = document.getElementById('indicatorsList');
    if (!listElement) return;
    if (listElement.querySelector('.ind-pill')) return; // static HTML already in place

    try {
        // Fetch indicators that have BUY signals with their counts
        const response = await fetch('/api/signals/by-indicator');
        const data = await response.json();
        
        const countElement = document.getElementById('indicatorCount');
        
        if (!countElement || !listElement) return;
        
        const indicators = data.indicators || {};
        const indicatorNames = Object.keys(indicators);
        
        // Update count
        countElement.textContent = `${indicatorNames.length}`;
        
        // Group indicators by type
        const smaIndicators = indicatorNames.filter(i => i.startsWith('SMA')).sort();
        const rsiIndicators = indicatorNames.filter(i => i.startsWith('RSI')).sort();
        const bbIndicators = indicatorNames.filter(i => i.startsWith('BB')).sort();
        const macdIndicators = indicatorNames.filter(i => ['Short', 'Long', 'Standard'].includes(i)).sort();
        const stochIndicators = indicatorNames.filter(i => i.startsWith('STOCH')).sort();
        
        let html = '';
        
        // Add Select All / Clear All button at the top
        html += `
            <div class="indicator-controls">
                <button class="btn-select-all" id="btnSelectAllIndicators" title="Select all indicators">
                    ✓ Select All
                </button>
                <button class="btn-clear-all" id="btnClearAllIndicators" title="Clear all selections">
                    ✕ Clear All
                </button>
            </div>
            <div class="indicator-badges-container">
        `;
        
        // SMA badges
        if (smaIndicators.length > 0) {
            html += smaIndicators.map(ind => 
                `<span class="indicator-badge sma" title="${indicators[ind]}signals">${ind}</span>`
            ).join('');
        }
        
        // RSI badges
        if (rsiIndicators.length > 0) {
            html += rsiIndicators.map(ind => 
                `<span class="indicator-badge rsi" title="${indicators[ind]} signals">${ind}</span>`
            ).join('');
        }
        
        // Bollinger Bands badges (show full name like BB10_LOWER with color coding)
        if (bbIndicators.length > 0) {
            html += bbIndicators.map(ind => {
                let badgeClass = 'indicator-badge bb';
                if (ind.includes('Lower')) badgeClass += ' bb-lower';
                else if (ind.includes('Upper')) badgeClass += ' bb-upper';
                else if (ind.includes('Middle')) badgeClass += ' bb-middle';
                
                return `<span class="${badgeClass}" title="${indicators[ind]} signals">${ind}</span>`;
            }).join('');
        }
        
        // MACD badges (display as MACD_Short, MACD_Long, MACD_Standard)
        if (macdIndicators.length > 0) {
            html += macdIndicators.map(ind => 
                `<span class="indicator-badge macd" title="${indicators[ind]} signals">MACD_${ind}</span>`
            ).join('');
        }
        
        // Stochastic badges
        if (stochIndicators.length > 0) {
            html += stochIndicators.map(ind => 
                `<span class="indicator-badge stoch" title="${indicators[ind]} signals">${ind}</span>`
            ).join('');
        }
        
        html += '</div>'; // Close indicator-badges-container
        
        listElement.innerHTML = html || '<div class="empty-state">No indicators with signals</div>';
        
    } catch (error) {
        console.error('Failed to load indicators:', error);
        const listElement = document.getElementById('indicatorsList');
        if (listElement) {
            listElement.innerHTML = '<div class="error-state">Failed to load indicators</div>';
        }
    }
}

// Toggle indicators visibility
function setupIndicatorsToggle() {
    const toggle = document.getElementById('indicatorsToggle');
    const list = document.getElementById('indicatorsList');
    
    if (!toggle || !list) return;
    
    toggle.addEventListener('click', function(e) {
        e.stopPropagation();
        const isHidden = list.style.display === 'none' || list.style.display === '';
        list.style.display = isHidden ? 'block' : 'none';
    });
    
    // Close dropdown when clicking outside
    document.addEventListener('click', function(e) {
        if (!toggle.contains(e.target) && !list.contains(e.target)) {
            list.style.display = 'none';
        }
    });
}

// ============================================
// INITIALIZATION
// ============================================
document.addEventListener('DOMContentLoaded', function() {
    if (document.getElementById('dashboardAnalyzeBtn')) {
        // Dashboard page
        const analyzeBtn = document.getElementById('dashboardAnalyzeBtn');
        const groupCheckbox = document.getElementById('groupByCompany');
        const ungroupedFilter = document.getElementById('ungroupedFilter');
        const groupedFilter = document.getElementById('groupedFilter');
        const minSignalsDropdown = document.getElementById('minSignals');
        const minIndicatorsDropdown = document.getElementById('minIndicators');
        
        // Use progressive loading if available, otherwise fall back to regular
        if (typeof analyzeDashboardProgressive !== 'undefined') {
            analyzeBtn.addEventListener('click', function() {
                // Check if grouped analysis is requested
                if (groupCheckbox && groupCheckbox.checked && typeof analyzeDashboardGrouped !== 'undefined') {
                    analyzeDashboardGrouped();
                } else if (typeof analyzeDashboardFast !== 'undefined') {
                    analyzeDashboardFast();
                } else {
                    analyzeDashboardProgressive();
                }
            });
        } else {
            analyzeBtn.addEventListener('click', analyzeDashboard);
        }
        
        // Add change event listener for group by company checkbox
        if (groupCheckbox) {
            groupCheckbox.addEventListener('change', function() {
                // Toggle filter dropdowns based on checkbox state
                if (ungroupedFilter && groupedFilter) {
                    if (this.checked) {
                        // Show grouped filter, hide ungrouped filter
                        ungroupedFilter.classList.add('hidden');
                        groupedFilter.classList.remove('hidden');
                    } else {
                        // Show ungrouped filter, hide grouped filter
                        ungroupedFilter.classList.remove('hidden');
                        groupedFilter.classList.add('hidden');
                    }
                }
                
                // Re-analyze when toggle changes (if results already loaded)
                if (allResults && allResults.length > 0) {
                    // If progressive-fast.js is loaded, it handles the checkbox change via applyAllFilters()
                    // So we don't need to do anything here - the event listener in progressive-fast.js will handle it
                    if (typeof applyAllFilters !== 'undefined') {
                        // applyAllFilters() is already called by progressive-fast.js checkbox handler
                    } else if (typeof filterBySelectedIndicators !== 'undefined' && selectedIndicators && selectedIndicators.length > 0) {
                        // Fallback for old code path
                        filterBySelectedIndicators();
                    } else if (this.checked && typeof analyzeDashboardGrouped !== 'undefined') {
                        analyzeDashboardGrouped();
                    } else if (typeof analyzeDashboardFast !== 'undefined') {
                        analyzeDashboardFast();
                    }
                }
            });
        }
        
        // Add filter event listener for grouped view
        if (minIndicatorsDropdown) {
            minIndicatorsDropdown.addEventListener('change', function() {
                if (groupCheckbox && groupCheckbox.checked && allResults && allResults.length > 0) {
                    const minIndicators = parseInt(this.value);
                    const target = document.getElementById('dashboardTarget').value;
                    const days = document.getElementById('dashboardDays').value;
                    
                    // Filter grouped results by indicator count
                    const filtered = allResults.filter(r => r.indicator_count >= minIndicators);
                    // Pass original ungrouped count
                    displayGroupedResults(filtered, target, days, ungroupedResults ? ungroupedResults.length : null);
                }
            });
        }

        // ONLY load these if progressive-fast.js is NOT loaded (to prevent duplicate API calls)
        if (typeof analyzeDashboardFast === 'undefined') {
            // Load summary info
            loadSummaryInfo();
            
            // Load available indicators
            loadAvailableIndicators();
            
            // Setup indicators toggle
            setupIndicatorsToggle();
            
            // Load signals immediately on page load
            loadDashboardSignals();
        } else {
        }
    } else if (document.getElementById('totalSymbols')) {
        loadDashboardData();
        
        const refreshBtn = document.getElementById('refreshBtn');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', () => {
                loadDashboardData();
            });
        }
    }
    
    if (typeof SYMBOL !== 'undefined') {
        // Don't load indicator table on page load - it's slow
        // loadSymbolIndicators();
        
        // Fetch and apply date range constraints for this symbol
        fetchSymbolDateRange();
        
        // Load chart indicators first, then update chart with defaults
        loadChartIndicators().then(() => {
            
            // Set default indicators for initial chart display
            const smaSelect = document.getElementById('smaSelect');
            const rsiSelect = document.getElementById('rsiSelect');
            const bbSelect = document.getElementById('bbSelect');
            const macdSelect = document.getElementById('macdSelect');
            const stochSelect = document.getElementById('stochSelect');
            
            // Set default values if available
            if (smaSelect && smaSelect.options.length > 1) {
                smaSelect.selectedIndex = 3; // SMA20 (index 0 is "Select SMA", so index 3 is SMA20)
            }
            if (rsiSelect && rsiSelect.options.length > 1) {
                rsiSelect.selectedIndex = 2; // RSI14
            }
            if (bbSelect && bbSelect.options.length > 1) {
                bbSelect.selectedIndex = 2; // BB20
            }
            if (macdSelect && macdSelect.options.length > 1) {
                macdSelect.selectedIndex = 3; // Standard
            }
            if (stochSelect && stochSelect.options.length > 1) {
                stochSelect.selectedIndex = 3; // STOCH14
            }
            
            // After indicators are loaded and defaults set, update chart
            // BUT: Skip if URL has indicator parameter (auto-analysis will load chart)
            const params = new URLSearchParams(window.location.search);
            const urlIndicator = params.get('indicator');
            const urlTarget = params.get('target');
            const urlDays = params.get('days');
            
            if (!urlIndicator) {
                updateChart();
            } else {
            }
            
            // NOW check URL parameters and auto-run analysis (AFTER indicators are loaded)
            
            // Populate target and days inputs if provided in URL (overrides HTML defaults)
            const targetInput = document.getElementById('analysisTarget');
            const daysInput = document.getElementById('analysisDays');
            
            if (urlTarget && targetInput) {
                targetInput.value = urlTarget;
            }
            
            if (urlDays && daysInput) {
                daysInput.value = urlDays;
            }
            
            if (urlIndicator) {
                // URL has indicator parameter - use it
                const analysisSelect = document.getElementById('analysisIndicator');
                if (analysisSelect) {
                    // Check if this indicator exists in the dropdown
                    let found = false;
                    for (let i = 0; i < analysisSelect.options.length; i++) {
                        if (analysisSelect.options[i].value === urlIndicator) {
                            found = true;
                            break;
                        }
                    }
                    
                    if (found) {
                        analysisSelect.value = urlIndicator;
                        
                        // Auto-run analysis after a short delay
                        setTimeout(() => {
                            analyzeSymbol();
                        }, 500);
                    } else {
                        console.error(`❌ [AUTO] Indicator "${urlIndicator}" not found in dropdown`);
                        // Fall back to first indicator
                        if (analysisSelect.options.length > 1) {
                            analysisSelect.selectedIndex = 1;
                            setTimeout(() => {
                                analyzeSymbol();
                            }, 500);
                        }
                    }
                }
            } else {
                // No URL indicator - auto-select first available indicator
                const analysisSelect = document.getElementById('analysisIndicator');
                if (analysisSelect && analysisSelect.options.length > 1) {
                    // Select the first real indicator (skip the placeholder at index 0)
                    analysisSelect.selectedIndex = 1;
                    
                    // Auto-run analysis with default values
                    if (targetInput && daysInput && targetInput.value && daysInput.value) {
                        setTimeout(() => {
                            analyzeSymbol();
                        }, 500);
                    }
                } else {
                }
            }
        }).catch(error => {
            console.error('❌ [INIT] Failed to load chart indicators:', error);
        });
        
        const updateChartBtn = document.getElementById('updateChartBtn');
        if (updateChartBtn) {
            updateChartBtn.addEventListener('click', updateChart);
        }
        
        const analyzeBtn = document.getElementById('analyzeBtn');
        if (analyzeBtn) {
            analyzeBtn.addEventListener('click', analyzeSymbol);
        }
        
        // Add event listeners for date filters to auto-reanalyze
        const fromDateInput = document.getElementById('analysisFromDate');
        const toDateInput = document.getElementById('analysisToDate');
        
        // Set max date to today for both inputs
        const today = new Date().toISOString().split('T')[0];
        if (fromDateInput) {
            fromDateInput.max = today;
        }
        if (toDateInput) {
            toDateInput.max = today;
        }
        
        // Check if a date input has a valid, complete date
        function isValidDate(dateString) {
            if (!dateString) return true; // Empty is valid (means no filter)
            
            // Check format YYYY-MM-DD
            const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
            if (!dateRegex.test(dateString)) {
                return false;
            }
            
            // Check if it's a valid date
            const date = new Date(dateString);
            return date instanceof Date && !isNaN(date);
        }
        
        // Update date input constraints dynamically
        function updateDateConstraints() {
            if (fromDateInput && toDateInput) {
                // If from date is set, set it as min for to date
                if (fromDateInput.value && isValidDate(fromDateInput.value)) {
                    toDateInput.min = fromDateInput.value;
                } else {
                    toDateInput.min = '2000-01-01';
                }
                
                // If to date is set, set it as max for from date
                if (toDateInput.value && isValidDate(toDateInput.value)) {
                    fromDateInput.max = toDateInput.value;
                } else {
                    fromDateInput.max = today; // Use today as max
                }
            }
        }
        
        // Validation function for date range
        function validateDateRange() {
            const fromDate = fromDateInput.value;
            const toDate = toDateInput.value;
            const todayDate = new Date(today);
            
            // Get the min/max from the input constraints (set by fetchSymbolDateRange)
            const minDate = fromDateInput.min ? new Date(fromDateInput.min) : null;
            const maxDate = fromDateInput.max ? new Date(fromDateInput.max) : todayDate;
            
            // Check if dates are valid format
            if (fromDate && !isValidDate(fromDate)) {
                showNotification('Invalid From date format. Use YYYY-MM-DD', 'warning');
                return false;
            }
            
            if (toDate && !isValidDate(toDate)) {
                showNotification('Invalid To date format. Use YYYY-MM-DD', 'warning');
                return false;
            }
            
            // Check if dates are within available range
            if (fromDate && minDate) {
                const from = new Date(fromDate);
                if (from < minDate) {
                    showNotification(`From date cannot be before ${fromDateInput.min}. No data available before this date.`, 'warning');
                    fromDateInput.value = ''; // Clear invalid date
                    return false;
                }
            }
            
            if (toDate && maxDate) {
                const to = new Date(toDate);
                if (to > maxDate) {
                    showNotification(`To date cannot be after ${toDateInput.max}. No data available after this date.`, 'warning');
                    toDateInput.value = ''; // Clear invalid date
                    return false;
                }
            }
            
            // Check if dates are in the future
            if (fromDate) {
                const from = new Date(fromDate);
                if (from > todayDate) {
                    showNotification('From date cannot be in the future', 'warning');
                    fromDateInput.value = ''; // Clear invalid date
                    return false;
                }
            }
            
            if (toDate) {
                const to = new Date(toDate);
                if (to > todayDate) {
                    showNotification('To date cannot be in the future', 'warning');
                    toDateInput.value = ''; // Clear invalid date
                    return false;
                }
            }
            
            // If both dates are set, validate the range
            if (fromDate && toDate) {
                const from = new Date(fromDate);
                const to = new Date(toDate);
                
                if (from > to) {
                    showNotification('From date cannot be after To date', 'warning');
                    return false;
                }
            }
            
            return true;
        }
        
        if (fromDateInput) {
            // Use 'blur' event instead of 'change' to ensure complete input
            fromDateInput.addEventListener('blur', function() {
                // Only validate and analyze if there's a value
                if (this.value) {
                    updateDateConstraints();
                    
                    // Only auto-analyze if an indicator is already selected
                    const indicator = document.getElementById('analysisIndicator').value;
                    if (indicator) {
                        if (validateDateRange()) {
                            analyzeSymbol();
                        } else {
                        }
                    }
                }
            });
            
            // Also handle when date is cleared
            fromDateInput.addEventListener('change', function() {
                if (!this.value) {
                    updateDateConstraints();
                    const indicator = document.getElementById('analysisIndicator').value;
                    if (indicator) {
                        analyzeSymbol();
                    }
                }
            });
        }
        
        if (toDateInput) {
            // Use 'blur' event instead of 'change' to ensure complete input
            toDateInput.addEventListener('blur', function() {
                // Only validate and analyze if there's a value
                if (this.value) {
                    updateDateConstraints();
                    
                    // Only auto-analyze if an indicator is already selected
                    const indicator = document.getElementById('analysisIndicator').value;
                    if (indicator) {
                        if (validateDateRange()) {
                            analyzeSymbol();
                        } else {
                        }
                    }
                }
            });
            
            // Also handle when date is cleared
            toDateInput.addEventListener('change', function() {
                if (!this.value) {
                    updateDateConstraints();
                    const indicator = document.getElementById('analysisIndicator').value;
                    if (indicator) {
                        analyzeSymbol();
                    }
                }
            });
        }
        
        // Load indicators on demand
        const loadIndicatorsBtn = document.getElementById('loadIndicatorsBtn');
        if (loadIndicatorsBtn) {
            loadIndicatorsBtn.addEventListener('click', function() {
                loadIndicatorsBtn.style.display = 'none';
                document.getElementById('indicatorsTableWrapper').style.display = 'block';
                loadSymbolIndicators();
            });
        }
    }
    
});

window.addEventListener('resize', function() {
    if (priceChart) {
        priceChart.applyOptions({
            width: document.getElementById('priceChart').clientWidth
        });
    }
    if (bbChart) {
        bbChart.applyOptions({
            width: document.getElementById('bbChart').clientWidth
        });
    }
    if (rsiChart) {
        rsiChart.applyOptions({
            width: document.getElementById('rsiChart').clientWidth
        });
    }
    if (macdChart) {
        macdChart.applyOptions({
            width: document.getElementById('macdChart').clientWidth
        });
    }
    if (stochChart) {
        stochChart.applyOptions({
            width: document.getElementById('stochChart').clientWidth
        });
    }
});

const style = document.createElement('style');
style.textContent = `
    body.no-animation * {
        animation: none !important;
        transition: none !important;
    }
`;
document.head.appendChild(style);


// ============================================
// ADVANCED SCANNER BUTTON
// ============================================
document.addEventListener('DOMContentLoaded', function() {
    const advancedScannerBtn = document.getElementById('advancedScannerBtn');
    const advancedScannerBtnSidebar = document.getElementById('advancedScannerBtnSidebar');
    
    const openScanner = function() {
        window.open('/advanced-scanner', '_blank');
    };

    if (advancedScannerBtn) {
        advancedScannerBtn.addEventListener('click', openScanner);
    }
    if (advancedScannerBtnSidebar) {
        advancedScannerBtnSidebar.addEventListener('click', openScanner);
    }
});
// ============================================
// NEWS FUNCTIONALITY
// ============================================

class NewsManager {
    constructor() {
        this.newsContainer = document.getElementById('newsContainer');
        this.newsLoading = document.getElementById('newsLoading');
        this.loadNewsBtn = document.getElementById('loadNewsBtn');
        
        
        this.initEventListeners();
    }
    
    initEventListeners() {
        
        if (this.loadNewsBtn) {
            this.loadNewsBtn.addEventListener('click', () => {
                this.loadNews();
            });
        } else {
        }
    }
    
    async loadNews() {
        if (!window.SYMBOL) {
            console.error('Symbol not defined');
            return;
        }
        
        this.showLoading(true);
        
        try {
            const response = await fetch(`/api/news/symbol?symbol=${encodeURIComponent(window.SYMBOL)}`);
            const data = await response.json();
            
            if (data.success) {
                this.displayNews(data.news);
            } else {
                this.showError('Failed to load news');
            }
        } catch (error) {
            console.error('Error loading news:', error);
            this.showError('Error loading news. Please try again.');
        } finally {
            this.showLoading(false);
        }
    }
    
    displayNews(newsList) {
        if (!this.newsContainer) return;
        
        if (!newsList || newsList.length === 0) {
            this.newsContainer.innerHTML = `
                <div style="text-align: center; padding: 50px 20px; color: #94a3b8;">
                    <div style="font-size: 2.5rem; margin-bottom: 12px;">📰</div>
                    <p style="font-size: 1rem; font-weight: 500; margin: 0;">No recent news found for this stock.</p>
                </div>
            `;
            return;
        }
        
        const newsHTML = newsList.map((news, index) => this.createNewsCard(news, index)).join('');
        
        this.newsContainer.innerHTML = `<div class="news-feed">${newsHTML}</div>`;
    }
    
    createNewsCard(news, index) {
        const timeAgo = this.formatNewsDate(news.published_date);
        
        // Strip any HTML tags from RSS content
        const stripHtml = (html) => {
            if (!html) return '';
            return html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').trim();
        };
        
        const title = stripHtml(news.title);
        const rawSummary = stripHtml(news.summary);
        const summary = rawSummary.substring(0, 200);
        const sourceColor = this.getSourceColor(news.source);
        
        return `
            <a href="${news.url}" target="_blank" rel="noopener noreferrer" style="text-decoration: none; color: inherit;">
                <div class="news-card" style="
                    display: flex;
                    gap: 16px;
                    padding: 18px 0;
                    border-bottom: 1px solid #f1f5f9;
                    cursor: pointer;
                    transition: background 0.15s ease;
                " onmouseover="this.style.backgroundColor='#f8fafc'; this.style.paddingLeft='8px'" onmouseout="this.style.backgroundColor='transparent'; this.style.paddingLeft='0'">
                    
                    <!-- Left: Text Content -->
                    <div style="flex: 1; min-width: 0;">
                        <!-- Source + Time badge row -->
                        <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap;">
                            <span style="
                                font-size: 0.7rem;
                                font-weight: 700;
                                letter-spacing: 0.06em;
                                text-transform: uppercase;
                                padding: 3px 9px;
                                border-radius: 4px;
                                background: ${sourceColor.bg};
                                color: ${sourceColor.text};
                            ">${news.source || 'Market News'}</span>
                            <span style="font-size: 0.78rem; color: #94a3b8; font-weight: 500;">${timeAgo}</span>
                        </div>
                        
                        <!-- Headline -->
                        <h3 style="
                            margin: 0 0 6px 0;
                            font-size: 0.98rem;
                            font-weight: 600;
                            color: #0f172a;
                            line-height: 1.45;
                            display: -webkit-box;
                            -webkit-line-clamp: 2;
                            -webkit-box-orient: vertical;
                            overflow: hidden;
                        ">${title}</h3>
                        
                        <!-- Summary -->
                        ${summary ? `<p style="
                            margin: 0;
                            font-size: 0.85rem;
                            color: #64748b;
                            line-height: 1.55;
                            display: -webkit-box;
                            -webkit-line-clamp: 2;
                            -webkit-box-orient: vertical;
                            overflow: hidden;
                        ">${summary}</p>` : ''}
                    </div>
                    
                    <!-- Right: Arrow icon -->
                    <div style="flex-shrink: 0; display: flex; align-items: center; padding-left: 4px;">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="9 18 15 12 9 6"></polyline>
                        </svg>
                    </div>
                </div>
            </a>
        `;
    }
    
    getSourceColor(source) {
        const s = (source || '').toLowerCase();
        if (s.includes('moneycontrol'))                    return { bg: '#fff4e5', text: '#b45309' };
        if (s.includes('economic times') || s.includes('et ')) return { bg: '#eff6ff', text: '#2563eb' };
        if (s.includes('mint') || s.includes('livemint')) return { bg: '#f0fdf4', text: '#16a34a' };
        if (s.includes('business standard'))               return { bg: '#fdf4ff', text: '#9333ea' };
        if (s.includes('hindu'))                           return { bg: '#fef9c3', text: '#854d0e' };
        if (s.includes('ndtv'))                            return { bg: '#fee2e2', text: '#b91c1c' };
        if (s.includes('reuters'))                         return { bg: '#fff1f2', text: '#e11d48' };
        if (s.includes('bloomberg'))                       return { bg: '#eff6ff', text: '#1d4ed8' };
        if (s.includes('zeebiz') || s.includes('zee'))    return { bg: '#f0fdf4', text: '#15803d' };
        if (s.includes('cnbc'))                            return { bg: '#fdf4ff', text: '#7e22ce' };
        return { bg: '#f1f5f9', text: '#475569' };
    }
    
    formatNewsDate(dateString) {
        if (!dateString) return 'Today';
        
        try {
            const date = new Date(dateString);
            const now = new Date();
            const diffMs = now - date;
            const diffMins = Math.floor(diffMs / 60000);
            const diffHours = Math.floor(diffMs / 3600000);
            const diffDays = Math.floor(diffMs / 86400000);
            
            if (diffMins < 60) return diffMins <= 1 ? 'Just now' : `${diffMins} mins ago`;
            if (diffHours < 24) return `${diffHours} hrs ago`;
            if (diffDays === 1) return 'Yesterday';
            if (diffDays < 7) return `${diffDays} days ago`;
            if (diffDays < 30) return `${Math.ceil(diffDays / 7)} weeks ago`;
            
            return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
        } catch (error) {
            return 'Recent';
        }
    }
    
    showLoading(show) {
        if (this.newsLoading) {
            this.newsLoading.style.display = show ? 'flex' : 'none';
        }
        if (this.loadNewsBtn) {
            this.loadNewsBtn.disabled = show;
            this.loadNewsBtn.textContent = show ? 'Loading...' : 'Refresh';
        }
    }
    
    showError(message) {
        if (this.newsContainer) {
            this.newsContainer.innerHTML = `
                <div style="text-align: center; padding: 40px; color: #94a3b8;">
                    <div style="font-size: 2rem; margin-bottom: 10px;">⚠️</div>
                    <p style="margin: 0; font-size: 0.9rem;">${message}</p>
                </div>
            `;
        }
    }
}

// Initialize news manager when DOM is loaded
document.addEventListener('DOMContentLoaded', function() {
    
    // Initialize news manager if we're on a symbol page
    const newsContainer = document.getElementById('newsContainer');
    if (window.SYMBOL && newsContainer) {
        window.newsManager = new NewsManager();
        
        // Auto-load news after a short delay so chart loads first
        setTimeout(() => {
            if (window.newsManager) window.newsManager.loadNews();
        }, 1500);
    }
});


