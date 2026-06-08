async function fetchCommonSignals() {
    const target = document.getElementById('scannerTarget').value;
    const days = document.getElementById('holdingDays').value;
    
    const loading = document.getElementById('scannerLoading');
    const results = document.getElementById('scannerResults');
    const tbody = document.getElementById('resultsTableBody');
    const noResults = document.getElementById('noResults');

    loading.style.display = 'flex';
    results.style.display = 'none';
    tbody.innerHTML = '';
    noResults.classList.add('hidden');

    try {
        const response = await fetch(`/api/common-signals?target=${target}&days=${days}`);
        const data = await response.json();

        if (data.results && data.results.length > 0) {
            document.getElementById('totalSignalsCount').textContent = data.results.length;
            document.getElementById('totalSignalsBadge').classList.remove('hidden');

            data.results.forEach((row, index) => {
                const buyIndsHtml = row.buy_indicators.map(ind => `
                    <span class="ind-chip buy-chip" title="${ind.hits} hits / ${ind.total} trades">
                        ${ind.display} <span class="sr-val">${ind.success_rate}%</span>
                    </span>
                `).join(' ');

                const sellIndsHtml = row.sell_indicators.map(ind => `
                    <span class="ind-chip sell-chip" title="${ind.hits} hits / ${ind.total} trades">
                        ${ind.display} <span class="sr-val">${ind.success_rate}%</span>
                    </span>
                `).join(' ');

                // Row 1: Buy Signal Header
                const trBuy = document.createElement('tr');
                trBuy.className = 'hover:bg-slate-50 transition-colors';
                trBuy.innerHTML = `
                    <td class="text-slate-400 font-bold">#${index + 1}</td>
                    <td><span class="font-black text-slate-900">${row.symbol}</span></td>
                    <td class="text-right font-black text-slate-700">₹${row.price ? row.price.toFixed(2) : '—'}</td>
                    <td class="text-center"><span class="signal-badge sb-buy">PICK</span></td>
                    <td><div class="flex flex-wrap gap-0.5">${buyIndsHtml || '<span class="text-slate-300 text-[9px]">None</span>'}</div></td>
                    <td class="text-right">
                        <a href="/common-detail?symbol=${encodeURIComponent(row.symbol)}&type=BUY" target="_blank" class="inline-block px-2 py-1 bg-slate-900 text-white rounded text-[8px] font-black uppercase tracking-widest hover:bg-primary transition-all">Detail</a>
                    </td>
                `;
                tbody.appendChild(trBuy);

                // Row 2: Sell Signal (Grouped)
                const trSell = document.createElement('tr');
                trSell.className = 'hover:bg-slate-50 transition-colors border-b border-slate-100';
                trSell.innerHTML = `
                    <td class="opacity-0">#${index + 1}</td>
                    <td></td>
                    <td></td>
                    <td class="text-center"><span class="signal-badge sb-sell">LEAVE</span></td>
                    <td><div class="flex flex-wrap gap-0.5">${sellIndsHtml || '<span class="text-slate-300 text-[9px]">None</span>'}</div></td>
                    <td class="text-right">
                        <a href="/common-detail?symbol=${encodeURIComponent(row.symbol)}&type=SELL" target="_blank" class="inline-block px-2 py-1 bg-slate-900 text-white rounded text-[8px] font-black uppercase tracking-widest hover:bg-primary transition-all">Detail</a>
                    </td>
                `;
                tbody.appendChild(trSell);
            });
            results.style.display = 'block';
        } else {
            document.getElementById('totalSignalsBadge').classList.add('hidden');
            results.style.display = 'block';
            noResults.classList.remove('hidden');
        }
    } catch (e) {
        console.error(e);
        // alert('Failed to fetch common signals');
    } finally {
        loading.style.display = 'none';
    }
}

// Initial fetch
document.addEventListener('DOMContentLoaded', fetchCommonSignals);
