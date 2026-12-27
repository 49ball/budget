const byId = id => document.getElementById(id);
const won = value => Number(value).toLocaleString('ko-KR') + '원';
const dayKey = date => getMonthKey(date) + '-' + String(date.getDate()).padStart(2, '0');
const parseDay = key => new Date(key + 'T12:00:00');
const desktop = matchMedia('(min-width: 992px)');
const drawer = bootstrap.Offcanvas.getOrCreateInstance(byId('composer'));
const dateInput = byId('date');
const search = byId('searchEntries');
let page = 'ledger';
let typeFilter = 'all';
let busy = false;
let noticeTimer;
let settingsQueue = Promise.resolve();
let settingsPending = 0;
let settingsFailed = false;

function escapeText(text) {
    const span = document.createElement('span');
    span.textContent = text;
    return span.innerHTML;
}

function csvCell(value) {
    const text = String(value ?? '');
    const prefix = /^\s*[=+@-]/.test(text) ? "'" : '';
    return '"' + prefix + text.replaceAll('"', '""') + '"';
}

function notify(message, undo) {
    const notice = byId('notice');
    clearTimeout(noticeTimer);
    notice.firstElementChild.textContent = message;
    const button = notice.lastElementChild;
    button.hidden = !undo;
    button.onclick = () => {
        notice.hidden = true;
        undo();
    };
    notice.hidden = false;
    noticeTimer = setTimeout(() => notice.hidden = true, undo ? 8500 : 3500);
}

function updateSync() {
    const state = byId('syncState');
    state.textContent = busy || settingsPending ? '동기화 중…' :
        settingsFailed ? '설정 저장 실패' : currentBookTab === 'partner' ? '읽기 전용' : '동기화 완료';
    state.classList.toggle('error', settingsFailed);
}

function queueSettings(settings) {
    if (currentBookTab !== 'mine' || !ownBookLoaded) return Promise.reject(new Error('내 가계부에서 저장해 주세요.'));
    settingsPending++;
    updateSync();
    const snapshot = structuredClone(settings);
    const pending = settingsQueue.then(() => pushSettings(snapshot));
    settingsQueue = pending.catch(() => {});
    return pending.then(() => {
        settingsFailed = false;
    }).finally(() => {
        settingsPending--;
        updateSync();
    });
}

function showSaveFailure(error) {
    settingsFailed = true;
    updateSync();
    notify('설정 저장 실패 · ' + error.message);
}

function loadBook(book, tab) {
    if (!book.settings) throw new Error('연결된 가계부가 없어요.');
    transactions = book.transactions;
    ({ accounts, categories, monthlyBudgets, fixedExpenses, monthlyGoals, monthlyAssetsData,
        categoryRoles = {}, annualSavingsGoals = {}, title: appTitle } = book.settings);
    currentBookTab = tab;
    document.body.classList.toggle('read-only-mode', tab === 'partner');
    byId('tabMine').classList.toggle('active', tab === 'mine');
    byId('tabPartner').classList.toggle('active', tab === 'partner');
    byId('priceUpdateStatus').textContent = tab === 'mine' && localStorage.getItem('budget_last_price_update')
        ? '최근 업데이트 ' + localStorage.getItem('budget_last_price_update') : '';
    updateTitleUI();
    renderCategoryOptions();
    resetEditor();
    byId('manualAssetAmount').value = '';
    clearSearch();
    updateSync();
}

async function startBook(code) {
    byId('loginForm').hidden = true;
    byId('loadingBook').hidden = false;
    try {
        await loginWithCode(code);
        const book = await fetchOwnBook();
        ownBookLoaded = true;
        loadBook(book, 'mine');
        const session = getSyncSession();
        byId('bookTabBar').hidden = !session.partnerId;
        byId('tabPartner').textContent = session.partnerName || '상대방';
        updateAccountSwitchUI();
        const requested = new URLSearchParams(location.search).get('savings');
        const month = getMonthKey(new Date());
        const latest = transactions.map(tx => tx.date.slice(0, 7)).filter(key => key <= month).sort().pop();
        const initial = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : latest || month;
        byId('welcome').hidden = true;
        byId('workspace').hidden = false;
        byId('memberCode').value = '';
        showMonth(initial);
        if (requested) openCategoryModal(requested);
        else if (new URLSearchParams(location.search).get('view') === 'assets') selectPage('assets');
    } catch (error) {
        byId('workspace').hidden = true;
        byId('welcome').hidden = false;
        byId('loadingBook').hidden = true;
        byId('loginForm').hidden = false;
        byId('loginError').textContent = error.status === 401 ? '가계부 코드를 확인해 주세요.' : '연결에 실패했어요. 다시 시도해 주세요.';
        if (error.status === 401) localStorage.removeItem('couple_member_code');
        byId('memberCode').focus();
        console.error(error.message);
    }
}

byId('loginForm').onsubmit = event => {
    event.preventDefault();
    const code = byId('memberCode').value.trim();
    if (code) startBook(code);
};

async function switchBookTab(tab) {
    if (busy || tab === currentBookTab) return;
    if ((byId('manualAssetAmount').value || byId('amount').value || byId('desc').value || settingsFailed) &&
        !confirm('저장하지 않은 변경사항을 닫고 전환할까요?')) return;
    busy = true;
    byId('workspace').inert = true;
    byId('notice').hidden = true;
    updateSync();
    try {
        await settingsQueue;
        const book = await (tab === 'mine' ? fetchOwnBook() : fetchPartnerBook());
        settingsFailed = false;
        loadBook(book, tab);
        showMonth(getMonthKey(currentDate));
    } catch (error) {
        notify('전환 실패 · ' + error.message);
    } finally {
        busy = false;
        byId('workspace').inert = false;
        updateSync();
    }
}

function showMonth(key) {
    if (!key) return;
    if (editingId !== null && !confirm('수정을 취소하고 월을 이동할까요?')) {
        byId('viewMonth').value = getMonthKey(currentDate);
        return;
    }
    if (editingId !== null) resetEditor();
    currentDate = parseDay(key + '-01');
    const today = new Date();
    const last = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 0);
    dateInput.value = dayKey(key === getMonthKey(today) ? today : last);
    if (!byId('manualAssetAmount').value) byId('saveAssetMonth').value = key;
    clearSearch();
    renderAll();
}

function changeMonth(offset) {
    showMonth(getMonthKey(new Date(currentDate.getFullYear(), currentDate.getMonth() + offset, 1)));
}

function selectPage(name) {
    page = name;
    document.querySelectorAll('[data-page]').forEach(button => {
        button.classList.toggle('active', button.dataset.page === name);
        button.setAttribute('aria-pressed', button.dataset.page === name);
    });
    byId('ledgerPage').hidden = name === 'assets';
    byId('assetsPage').hidden = name !== 'assets';
    byId('monthlyOverview').hidden = name === 'assets';
    byId('savingsSettings').hidden = name === 'assets';
    byId('refreshPrices').hidden = name !== 'assets';
    renderAll();
    window.scrollTo(0, 0);
}

byId('viewMonth').onchange = event => showMonth(event.target.value);
byId('todayBtn').onclick = () => showMonth(getMonthKey(new Date()));
document.querySelectorAll('[data-page]').forEach(button => button.onclick = () => selectPage(button.dataset.page));

function jumpToSection(id) {
    const section = byId(id);
    section.focus({ preventScroll: true });
    section.scrollIntoView({ block: 'start' });
}

document.querySelectorAll('[data-jump]').forEach(button => {
    button.onclick = () => jumpToSection(button.dataset.jump);
});

function renderAll() {
    const key = getMonthKey(currentDate);
    const entries = transactions.filter(t => t.date.startsWith(key));
    byId('currentMonthDisplay').textContent = `${currentDate.getFullYear()}년 ${currentDate.getMonth() + 1}월`;
    byId('viewMonth').value = key;
    const summary = summarizeSavings(entries);
    byId('savingsCount').textContent = '· 체크 ' + summary.marked.length + '건';
    byId('netSaved').textContent = won(summary.savings);
    renderSavingPlan(key, summary.savings);
    byId('netRate').textContent = summary.rate === null ? '—' : summary.rate.toFixed(1) + '%';
    byId('rateDial').style.setProperty('--rate', Math.max(0, Math.min(100, summary.rate || 0)) + '%');
    byId('netIncome').textContent = won(summary.totalIncome);
    byId('netSpent').textContent = won(summary.totalConsumption);
    updateSummary(entries);
    if (page === 'assets') renderAssets();
    updateGoalUI();
    if (page === 'ledger') {
        document.querySelectorAll('.section-month').forEach(label => {
            label.textContent = byId('currentMonthDisplay').textContent;
        });
        updateMonthlySummary();
        renderHistory();
        renderCharts(entries);
        renderCalendar(entries);
        renderList();
        renderDayReview();
    }
}

// 월별 메모(YYYY-MM)와 저축 목표 금액을 구분해 기존 설정과 백업에 함께 보관한다.
const targetKey = month => 'savings:' + month;
function renderSavingPlan(month, saved) {
    const year = month.slice(0, 4);
    const annual = transactions.reduce((sum, tx) =>
        tx.isSavings === true && tx.date.startsWith(year + '-') ? sum + Number(tx.amount) : sum, 0);
    byId('savingYear').textContent = year + '년 누적 저축액';
    byId('yearSaved').textContent = won(annual);
    const goal = monthlyGoals[targetKey(month)];
    byId('targetMonth').textContent = Number(month.slice(-2)) + '월 저축 목표';
    byId('targetValue').textContent = goal ? won(goal) : '미설정';
    byId('editTarget').textContent = goal ? '수정' : '설정';
    byId('targetProgress').hidden = !goal;
    if (!goal) return;
    const percent = Math.floor(saved * 1000 / goal) / 10;
    byId('targetPercent').textContent = percent.toLocaleString('ko-KR') + '% 달성';
    byId('targetFill').style.width = Math.min(100, percent) + '%';
    byId('targetRemaining').textContent = saved < goal ? won(goal - saved) + ' 남았어요' :
        saved === goal ? '목표를 달성했어요!' : won(saved - goal) + ' 초과 달성';
}

function renderHistory() {
    const months = new Map();
    for (const tx of transactions) {
        const key = tx.date.slice(0, 7);
        if (!months.has(key)) months.set(key, []);
        months.get(key).push(tx);
    }
    const host = byId('historyRows');
    host.innerHTML = '<div class="history-title"><span>월</span><span>소득</span><span>소비</span><span>저축액</span><span>저축률</span></div>';
    for (const key of [...months.keys()].sort().reverse()) {
        const { totalIncome, totalConsumption, savings, rate } = summarizeSavings(months.get(key));
        const row = document.createElement('button');
        row.className = key === getMonthKey(currentDate) ? 'active' : '';
        row.innerHTML = `<span>${escapeText(key)}</span><span>${won(totalIncome)}</span><span>${won(totalConsumption)}</span>
            <span>${won(savings)}</span><b>${rate === null ? '—' : rate.toFixed(1) + '%'}</b>`;
        row.onclick = () => openMonthlyReport(key);
        host.append(row);
    }
    if (!months.size) host.textContent = '첫 거래를 입력하면 월별 결산을 볼 수 있어요.';
}

function renderCalendar(entries) {
    const grid = byId('calendarGrid');
    grid.replaceChildren();
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();
    const last = new Date(year, month + 1, 0).getDate();
    const today = dayKey(new Date());
    let quiet = 0;
    const days = Array.from({ length: last }, (_, i) => ({
        date: dayKey(new Date(year, month, i + 1)), income: 0, expense: 0, spent: false
    }));
    for (const tx of entries) {
        const day = days[Number(tx.date.slice(-2)) - 1];
        if (!day || !isCashFlow(tx)) continue;
        day[tx.type] += Number(tx.amount);
        if (tx.type === 'expense' && transactionRole(tx) === 'consumption') day.spent = true;
    }
    const peak = Math.max(...days.map(day => day.expense));
    for (const day of '일월화수목금토') {
        const label = document.createElement('small');
        label.textContent = day;
        grid.append(label);
    }
    for (let n = 1; n <= last; n++) {
        const { date, expense, income, spent } = days[n - 1];
        const cell = document.createElement('button');
        if (n === 1) cell.style.gridColumnStart = new Date(year, month, 1).getDay() + 1;
        cell.classList.toggle('active', selectedDate === date);
        cell.classList.toggle('today', today === date);
        const noSpend = date <= today && !spent;
        if (noSpend) quiet++;
        const ratio = peak > 0 ? expense / peak : 0;
        if (ratio >= 0.6) cell.classList.add('day-heavy');
        else if (ratio >= 0.25) cell.classList.add('day-medium');
        const brief = value => value >= 10000 ? Number((value / 10000).toFixed(1)) + '만' : value.toLocaleString();
        cell.innerHTML = `<b>${n}</b><span class="income-text">${income ? '+' + brief(income) : ''}</span>
            <span class="expense-text">${expense ? '−' + brief(expense) : ''}</span>`;
        if (noSpend && !expense) {
            const stamp = document.createElement('span');
            stamp.className = 'praise-stamp';
            stamp.textContent = '참\n잘했어요';
            cell.lastElementChild.replaceWith(stamp);
            if (!income) cell.querySelector('.income-text').remove();
        }
        cell.title = `${date} · 수입 ${won(income)} · 지출 ${won(expense)}`;
        cell.onclick = () => {
            const nextDate = selectedDate === date ? null : date;
            clearSearch();
            selectedDate = nextDate;
            if (!editingId) dateInput.value = date;
            renderList();
            renderDayReview();
            renderCalendar(entries);
            jumpToSection('entries');
        };
        grid.append(cell);
    }
    const badge = byId('noSpendBadge');
    badge.hidden = quiet === 0;
    badge.textContent = `무지출 ${quiet}일\n참 잘했어요`;
    badge.title = '오늘까지 소비성 지출이 없는 날';
}

function clearSearch() {
    selectedDate = null;
    typeFilter = 'all';
    search.value = '';
}

function rowIcon(tx) {
    if (transactionRole(tx) === 'asset') return ['graph-up-arrow', 'purple'];
    if (tx.type === 'income') return ['arrow-down-left', 'mint'];
    if (/식비|외식|커피/.test(tx.category)) return ['cup-hot', 'sand'];
    if (/교통|차량/.test(tx.category)) return ['bus-front', 'blue'];
    if (/주거|생활|고정/.test(tx.category)) return ['house-door', 'blue'];
    if (/쇼핑|의류/.test(tx.category)) return ['bag', 'pink'];
    if (/문화|여행/.test(tx.category)) return ['ticket-perforated', 'purple'];
    if (/의료/.test(tx.category)) return ['heart-pulse', 'pink'];
    return ['wallet2', 'neutral'];
}

function renderList() {
    const term = search.value.toLowerCase().trim();
    const month = getMonthKey(currentDate);
    const matches = transactions.filter(tx => {
        if (!tx.date.startsWith(month) || (selectedDate && selectedDate !== tx.date)) return false;
        if (typeFilter === 'savings') {
            if (!tx.isSavings) return false;
        } else if (typeFilter === 'asset') {
            if (transactionRole(tx) !== 'asset') return false;
        } else if (typeFilter !== 'all' && typeFilter !== tx.type) return false;
        return !term || [tx.desc, tx.category, tx.date, won(tx.amount), String(tx.amount)].some(v => v?.toLowerCase().includes(term));
    });
    const order = byId('sortEntries').value;
    matches.sort((a, b) => {
        if (order === 'high') return b.amount - a.amount;
        const diff = b.date.localeCompare(a.date) || b.id - a.id;
        return order === 'old' ? -diff : diff;
    });
    document.querySelectorAll('[data-filter]').forEach(button => {
        button.classList.toggle('active', button.dataset.filter === typeFilter);
        button.setAttribute('aria-pressed', button.dataset.filter === typeFilter);
    });
    byId('entryCount').textContent = matches.length + '건';
    byId('dayFilter').hidden = !selectedDate;
    byId('dayFilter').textContent = selectedDate + ' ×';
    const list = byId('transactionList');
    const view = JSON.stringify([currentBookTab, month, selectedDate, typeFilter, term, order]);
    if (list.dataset.view !== view) list.scrollTop = 0;
    list.dataset.view = view;
    list.replaceChildren();
    let date = '';
    for (const tx of matches) {
        if (date !== tx.date && order !== 'high') {
            date = tx.date;
            const group = document.createElement('div');
            group.className = 'date-group';
            const day = parseDay(date);
            group.textContent = `${day.getMonth()+1}월 ${day.getDate()}일 ${'일월화수목금토'[day.getDay()]}요일`;
            list.append(group);
        }
        const row = document.createElement('div');
        row.className = 'entry-row';
        const [icon, color] = rowIcon(tx);
        const label = tx.desc || tx.category;
        const editable = currentBookTab === 'mine';
        const main = document.createElement(editable ? 'button' : 'div');
        main.className = 'row-data';
        if (editable) {
            main.onclick = () => editTransaction(tx);
            main.title = '거래 수정';
        }
        const sub = [order === 'high' && tx.date, tx.category].filter(Boolean);
        main.innerHTML = `<i class="category-icon bi bi-${icon} ${color}"></i>
            <span class="memo">${escapeText(label)}<small>${escapeText(sub.join(' · '))}</small></span>
            <strong class="${tx.type === 'income' ? 'income-text' : ''}">${tx.type === 'income' ? '+' : '−'}${won(tx.amount)}</strong>`;
        row.append(main);
        if (editable) {
            const saving = document.createElement('label');
            saving.className = 'saving-check saving-row';
            const check = document.createElement('input');
            check.type = 'checkbox';
            check.checked = tx.isSavings === true;
            check.setAttribute('aria-label', tx.date + ' ' + label + ' ' + won(tx.amount) + ' 저축으로 계산');
            check.onchange = () => toggleSavings(tx, check);
            saving.append(check, '저축');
            row.append(saving);
            const actions = document.createElement('div');
            actions.className = 'dropdown';
            actions.innerHTML = `<button class="icon-btn" data-bs-toggle="dropdown" aria-label="거래 관리"><i class="bi bi-three-dots"></i></button>
                <div class="dropdown-menu dropdown-menu-end"><button class="dropdown-item">수정</button>
                <button class="dropdown-item">복사해서 입력</button><button class="dropdown-item text-danger">삭제</button></div>`;
            const [edit, copy, remove] = actions.querySelectorAll('.dropdown-item');
            edit.onclick = () => editTransaction(tx);
            copy.onclick = () => editTransaction(tx, true);
            remove.onclick = () => removeEntry(tx);
            row.append(actions);
        } else if (tx.isSavings) {
            const badge = document.createElement('span');
            badge.className = 'saving-check saving-badge';
            badge.textContent = '저축';
            row.append(badge);
        }
        list.append(row);
    }
    if (!matches.length) {
        const filtered = term || selectedDate || typeFilter !== 'all';
        list.innerHTML = `<div class="empty-list"><i class="bi bi-${filtered ? 'search' : 'journal-plus'}"></i>
            <strong>${filtered ? '조건에 맞는 내역이 없어요' : '이달에 기록한 내역이 없어요'}</strong>
            <button class="small-action">${filtered ? '전체 보기' : '이번 달로 이동'}</button></div>`;
        const action = list.querySelector('button');
        if (filtered) action.onclick = () => { clearSearch(); renderAll(); };
        else if (month !== getMonthKey(new Date())) action.onclick = () => showMonth(getMonthKey(new Date()));
        else action.remove();
    }
}

search.oninput = renderList;
byId('sortEntries').onchange = renderList;
byId('dayFilter').onclick = () => { selectedDate = null; renderAll(); };
document.querySelectorAll('[data-filter]').forEach(button => {
    button.onclick = () => { typeFilter = button.dataset.filter; renderList(); };
});

let retryBatch;

function parseAmount(text) {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)원?$/.test(text)) return 0;
    const amount = Number(text.replace(/[,원]/g, ''));
    return Number.isSafeInteger(amount) ? amount : 0;
}

function renderDayReview() {
    const date = dateInput.value;
    const host = byId('dayReview');
    host.replaceChildren();
    if (!date) return;
    const items = transactions.filter(tx => tx.date === date);
    const total = items.filter(tx => tx.type === 'expense' && isCashFlow(tx)).reduce((sum, tx) => sum + Number(tx.amount), 0);
    const header = document.createElement('div');
    header.textContent = `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일 · ${items.length}건`;
    const amount = document.createElement('strong');
    amount.textContent = '지출 ' + won(total);
    header.append(amount);
    host.append(header);
    for (const tx of items.slice(0, 3)) {
        const row = document.createElement('button');
        row.innerHTML = `<span>${escapeText(tx.desc || tx.category)}</span><span>${tx.type === 'expense' ? '−' : '+'}${won(tx.amount)}</span>`;
        row.onclick = () => editTransaction(tx);
        host.append(row);
    }
}

function resetEditor() {
    editingId = null;
    retryBatch = null;
    byId('accountForm').reset();
    byId('editorTitle').textContent = '내역 입력';
    byId('saveBtn').textContent = '저장하고 계속 입력';
    byId('cancelEditBtn').hidden = true;
    renderCategoryOptions();
    entryError('');
}

function focusEntry() {
    const input = byId('amount');
    if (desktop.matches || byId('composer').classList.contains('show')) {
        input.focus();
    } else {
        byId('composer').addEventListener('shown.bs.offcanvas', () => input.focus(), { once: true });
        drawer.show();
    }
}

function editTransaction(tx, copy = false) {
    if (busy || currentBookTab !== 'mine') return;
    if ((byId('amount').value || byId('desc').value) && !confirm('입력 중인 내역을 바꿀까요?')) return;
    entryError('');
    editingId = copy ? null : tx.id;
    byId('editorTitle').textContent = copy ? '내역 복사' : '내역 수정';
    byId('saveBtn').textContent = copy ? '새 내역으로 저장' : '수정 완료';
    byId('cancelEditBtn').hidden = false;
    byId('cancelEditBtn').textContent = '취소';
    if (!copy) dateInput.value = tx.date;
    byId('type').value = tx.type;
    byId('isSavings').checked = tx.isSavings === true;
    renderCategoryOptions();
    if (!categories.includes(tx.category)) byId('category').add(new Option(tx.category, tx.category));
    byId('category').value = tx.category;
    byId('amount').value = tx.amount.toLocaleString();
    byId('desc').value = tx.desc || '';
    renderDayReview();
    focusEntry();
}

function setEntryDay(date) {
    if (!date) return;
    dateInput.value = date;
    if (!editingId && !date.startsWith(getMonthKey(currentDate))) {
        currentDate = parseDay(date);
        if (!byId('manualAssetAmount').value) byId('saveAssetMonth').value = getMonthKey(currentDate);
        clearSearch();
    }
    if (selectedDate && !editingId) selectedDate = date;
    renderAll();
}

function stepDay(step) {
    const day = dateInput.value ? parseDay(dateInput.value) : new Date();
    day.setDate(day.getDate() + step);
    setEntryDay(dayKey(day));
}

function entryError(message) {
    byId('entryStatus').textContent = message;
}

function sameEntry(a, b) {
    return a.date === b.date && a.amount === b.amount && a.type === b.type &&
        a.category === b.category && a.desc === b.desc;
}

async function runWrite(task) {
    if (busy || currentBookTab !== 'mine' || !ownBookLoaded) return false;
    busy = true;
    byId('editorFields').disabled = true;
    byId('workspace').inert = true;
    entryError('');
    updateSync();
    try {
        await task();
        saveData();
        return true;
    } catch (error) {
        entryError('저장 실패 · ' + error.message);
        notify('저장하지 못했어요. ' + error.message);
        return false;
    } finally {
        byId('editorFields').disabled = false;
        byId('workspace').inert = false;
        busy = false;
        updateSync();
    }
}

async function saveEntries(entries, editId = null) {
    if (!entries.length || busy) return false;
    if (entries.some((entry, index) => transactions.some(tx => tx.id !== editId && sameEntry(tx, entry)) ||
        entries.slice(0, index).some(tx => sameEntry(tx, entry)))) {
        if (!confirm('날짜, 금액, 내용, 분류가 같은 내역이 있어요. 그래도 저장할까요?')) return false;
    }
    const signature = JSON.stringify(entries);
    if (editId === null && retryBatch?.signature !== signature) {
        const start = Date.now() * 1000 + Math.floor(Math.random() * 900);
        retryBatch = { signature, rows: entries.map((row, i) => ({ ...row, id: start + i })) };
    }
    const saved = await runWrite(async () => {
        if (editId !== null) {
            const updated = { ...entries[0], id: editId };
            await pushEdit(updated);
            transactions = transactions.map(tx => tx.id === editId ? updated : tx);
        } else {
            const rows = retryBatch.rows;
            await pushEntries(rows);
            transactions.unshift(...rows.slice().reverse());
            retryBatch = null;
        }
    });
    if (saved) notify(editId !== null ? '수정했어요.' : entries.length + '건을 저장했어요.');
    return saved;
}

async function toggleSavings(tx, check) {
    const checked = check.checked;
    const restoreFocus = document.activeElement === check;
    const saved = await runWrite(async () => {
        await pushSavingsFlag(tx.id, checked);
        tx.isSavings = checked;
        if (editingId === tx.id) byId('isSavings').checked = checked;
    });
    if (!saved) {
        check.checked = tx.isSavings === true;
        return;
    }
    const index = [...document.querySelectorAll('.saving-row input')].indexOf(check);
    renderAll();
    if (restoreFocus) {
        const inputs = document.querySelectorAll('.saving-row input');
        (inputs[index] || inputs[index - 1] || byId('searchEntries')).focus({ preventScroll: true });
    }
    byId('savingsFeedback').textContent = won(tx.amount) + (checked ? ' 저축에 포함했어요.' : ' 저축에서 뺐어요.');
}

async function removeEntry(tx) {
    if (tx.id === editingId) return notify('수정을 먼저 마치거나 취소해 주세요.');
    if (!confirm(`${tx.desc || tx.category} · ${won(tx.amount)} 내역을 삭제할까요?`)) return;
    if (!await runWrite(async () => {
        await pushDeleteTransaction(tx.id);
        transactions = transactions.filter(item => item.id !== tx.id);
    })) return;
    renderAll();
    notify('내역을 삭제했어요.', async () => {
        if (await runWrite(async () => {
            const { memberId, code } = await ensureLoggedIn();
            await apiRequest(`/api/books/${memberId}/transactions`, { method: 'POST', code, body: { transaction: tx } });
            transactions.unshift(tx);
        })) {
            renderAll();
            notify('삭제를 취소했어요.');
        }
    });
}

async function applyFixedExpensesToCurrentMonth() {
    if (busy) return;
    const month = getMonthKey(currentDate);
    const last = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 0).getDate();
    const missing = [];
    for (const item of fixedExpenses) {
        const day = String(Math.min(item.day, last)).padStart(2, '0');
        const entry = { date: month + '-' + day, type: 'expense', category: '고정', amount: Number(item.amount),
            desc: '[고정] ' + item.desc };
        if (![...transactions, ...missing].some(tx => sameEntry(tx, entry))) missing.push(entry);
    }
    if (!missing.length) return notify('추가할 고정 지출이 없어요.');
    if (!confirm(`${month}에 빠진 고정 지출 ${missing.length}건을 추가할까요?`)) return;
    if (!await saveEntries(missing)) return;
    if (!categories.includes('고정')) {
        categories.push('고정');
        saveCategories();
        renderCategoryOptions();
    }
    fixedExpenseModal.hide();
    renderAll();
}

byId('accountForm').onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const amount = parseAmount(byId('amount').value.trim());
    if (!amount || !dateInput.value) return entryError('날짜와 양수 금액을 확인해 주세요.');
    const type = byId('type').value;
    const tx = { type, amount, date: dateInput.value, category: byId('category').value, desc: byId('desc').value.trim(),
        isSavings: byId('isSavings').checked };
    if (!await saveEntries([tx], editingId)) return;
    const wasEditing = !byId('cancelEditBtn').hidden;
    if (wasEditing) resetEditor();
    else {
        byId('amount').value = '';
        byId('desc').value = '';
        byId('isSavings').checked = false;
    }
    clearSearch();
    setEntryDay(tx.date);
    if (wasEditing && !desktop.matches) drawer.hide();
    else focusEntry();
};

byId('amount').oninput = event => {
    const input = event.target;
    const digits = input.value.replaceAll(',', '');
    if (/^\d+$/.test(digits) && Number.isSafeInteger(Number(digits))) input.value = Number(digits).toLocaleString('ko-KR');
};
byId('mobileEntry').onclick = () => {
    if (byId('ledgerPage').hidden) selectPage('ledger');
    focusEntry();
};
byId('prevDay').onclick = () => stepDay(-1);
byId('nextDay').onclick = () => stepDay(1);
dateInput.onchange = () => setEntryDay(dateInput.value);
window.addEventListener('beforeunload', event => {
    if (busy || settingsPending) {
        event.preventDefault();
        event.returnValue = '';
    }
});

// 현재 계좌와 월별로 기록한 잔액은 별도로 집계한다.
const signedWon = amount => (amount > 0 ? '+' : '') + won(amount);
const assetBalance = account => Math.trunc(Number(account.balance) || 0);
const principalOf = account => account.type === 'stock' && account.detailType === 'asset' &&
    account.quantity > 0 && account.avgPrice > 0 ? Math.round(account.quantity * account.avgPrice) : 0;
const balanceOf = list => list.reduce((sum, account) => sum + assetBalance(account), 0);
const profitText = (profit, principal) =>
    `${signedWon(profit)} (${profit > 0 ? '+' : ''}${(100 * profit / principal).toFixed(2)}%)`;

function renderHoldings(type, list, total) {
    byId(type + 'AccountCount').textContent = list.length + '개';
    const rows = byId(type + 'Rows');
    rows.replaceChildren();
    rows.classList.toggle('split', type === 'stock' && list.length >= 8);
    if (!list.length) rows.textContent = '등록된 계좌가 없어요.';
    for (const account of list.sort((a, b) => assetBalance(b) - assetBalance(a))) {
        const row = document.createElement('div');
        row.className = 'holding';
        const amount = assetBalance(account);
        const principal = principalOf(account);
        const desc = account.detailType === 'deposit' ? '예수금' :
            account.quantity > 0 ? Number(account.quantity).toLocaleString('ko-KR', { maximumFractionDigits: 8 }) + '주' : '';
        const profit = amount - principal;
        row.innerHTML = `<span>${escapeText(account.name)}<small>${desc}</small></span>
            <span><b>${won(amount)}</b><small class="${principal ? profit < 0 ? 'expense-text' : 'income-text' : ''}">${
                principal ? profitText(profit, principal) : total > 0 ? '총자산의 ' + (100 * amount / total).toFixed(1) + '%' : ''
            }</small></span>`;
        rows.append(row);
    }
}

function renderAssets() {
    const stocks = accounts.filter(a => a.type === 'stock');
    const deposits = accounts.filter(a => a.type === 'savings');
    const stock = balanceOf(stocks);
    const savings = balanceOf(deposits);
    const total = stock + savings;
    byId('totalAsset').textContent = won(total);
    const share = total > 0 && stock >= 0 && savings >= 0 ? Math.round(stock * 1000 / total) / 10 : null;
    byId('assetMix').hidden = share === null;
    byId('assetMix').firstElementChild.style.width = (share ?? 0) + '%';
    byId('stockShare').textContent = share === null ? '—' : share.toFixed(1) + '%';
    byId('savingsShare').textContent = share === null ? '—' : (100 - share).toFixed(1) + '%';
    byId('stockAssetDisplay').textContent = won(stock);
    byId('savingsAssetDisplay').textContent = won(savings);
    const invested = stocks.filter(principalOf);
    const principal = invested.reduce((sum, account) => sum + principalOf(account), 0);
    byId('investReturnInfo').hidden = !principal;
    if (principal) {
        const profit = balanceOf(invested) - principal;
        byId('investPrincipal').textContent = won(principal);
        byId('investProfit').textContent = profitText(profit, principal);
        byId('investProfit').className = profit < 0 ? 'expense-text' : 'income-text';
    }
    byId('holdings').classList.toggle('wide-stocks', stocks.length >= 8);
    renderHoldings('stock', stocks, total);
    renderHoldings('savings', deposits, total);
    updateAnnualSavingsGoalUI(total);
    renderAssetHistory();
}

let assetChart;
function renderAssetHistory() {
    const months = Array.from({ length: 12 }, (_, i) =>
        getMonthKey(new Date(currentDate.getFullYear(), currentDate.getMonth() - 11 + i, 1)));
    const records = Object.keys(monthlyAssetsData).filter(key => /^\d{4}-(0[1-9]|1[0-2])$/.test(key)).sort();
    const values = months.map(key => monthlyAssetsData[key] ?? null);
    const last = months.findLastIndex(key => monthlyAssetsData[key] != null);
    const shortMonth = key => key.replace('-', '.');
    byId('assetPeriod').textContent = shortMonth(months[0]) + ' – ' + shortMonth(months.at(-1));
    const change = byId('assetChange');
    change.replaceChildren();
    const canvas = byId('assetTrendChart');
    assetChart?.destroy();
    assetChart = null;
    byId('noRecords').hidden = last !== -1;
    byId('noRecords').textContent = records.length ? '이 기간에는 기록된 총자산이 없어요.' :
        '아래에서 월별 총자산을 기록하면 여기에 변화가 표시돼요.';
    canvas.hidden = last === -1;
    if (last !== -1) {
        const key = months[last];
        const prev = records[records.indexOf(key) - 1];
        change.textContent = shortMonth(key) + ' · ' + won(values[last]);
        if (prev) {
            const diff = values[last] - monthlyAssetsData[prev];
            const badge = document.createElement('span');
            badge.className = diff < 0 ? 'expense-text' : 'income-text';
            badge.textContent = shortMonth(prev) + ' 대비 ' + signedWon(diff);
            change.append(badge);
        }
        assetChart = new Chart(canvas, {
            type: 'line',
            data: {
                labels: months.map(key => Number(key.slice(-2)) + '월'),
                datasets: [{ data: values, borderColor: '#087859', backgroundColor: '#0a956614',
                    borderWidth: 2.5, pointRadius: 3.5, pointBackgroundColor: '#087859', pointBorderColor: '#fff',
                    pointBorderWidth: 1.5, fill: true, spanGaps: false, tension: 0.15 }]
            },
            options: {
                animation: false, responsive: true, maintainAspectRatio: false,
                interaction: { intersect: false, mode: 'index' },
                plugins: { legend: { display: false }, tooltip: { callbacks: {
                    title: items => shortMonth(months[items[0].dataIndex]),
                    label: item => won(item.parsed.y)
                } } },
                scales: {
                    x: { grid: { display: false }, ticks: { maxRotation: 0, maxTicksLimit: 12 } },
                    y: { border: { display: false }, grace: '10%', grid: { color: '#e9eee9' },
                        ticks: { maxTicksLimit: 5, callback: value => Math.abs(value) >= 10000 ?
                            (value / 10000).toLocaleString('ko-KR') + '만' : value.toLocaleString('ko-KR') } }
                }
            }
        });
    }
    const cash = new Map();
    for (const tx of transactions) {
        if (!isCashFlow(tx)) continue;
        const key = tx.date.slice(0, 7);
        if (!cash.has(key)) cash.set(key, { income: 0, expense: 0 });
        cash.get(key)[tx.type] += Number(tx.amount);
    }
    const list = byId('monthlyAssetRecordList');
    list.innerHTML = '<div class="record-line"><span>월</span><span>총자산</span><span>전월 대비</span><span>수입</span><span>지출</span></div>';
    const keys = [...new Set([...records, ...cash.keys()])].sort().reverse();
    for (const key of keys) {
        const row = document.createElement('div');
        row.className = 'record-line';
        const amount = monthlyAssetsData[key];
        const day = parseDay(key + '-01');
        const prev = monthlyAssetsData[getMonthKey(new Date(day.getFullYear(), day.getMonth() - 1, 1))];
        const diff = amount != null && prev != null ? amount - prev : null;
        const flow = cash.get(key);
        row.innerHTML = `<span>${escapeText(shortMonth(key))}</span><b>${amount == null ? '—' : won(amount)}</b>
            <span class="${diff == null ? '' : diff < 0 ? 'expense-text' : 'income-text'}">${diff == null ? '—' : signedWon(diff)}</span>
            <span>${flow ? won(flow.income) : '—'}</span><span>${flow ? won(flow.expense) : '—'}</span>`;
        if (amount != null && currentBookTab === 'mine') {
            const remove = document.createElement('button');
            remove.className = 'link-action';
            remove.textContent = '삭제';
            remove.setAttribute('aria-label', key + ' 자산 기록 삭제');
            remove.onclick = () => saveAssetRecord(key, null);
            row.append(remove);
        }
        list.append(row);
    }
}

async function saveAssetRecord(key, amount) {
    if (busy || currentBookTab !== 'mine') return;
    const next = { ...monthlyAssetsData };
    if (amount === null) {
        if (!confirm(`${key} 자산 기록 ${won(next[key])}을 삭제할까요?`)) return;
        delete next[key];
    } else {
        if (next[key] != null && !confirm(`${key} 자산 기록을 ${won(next[key])}에서 ${won(amount)}으로 바꿀까요?`)) return;
        next[key] = amount;
    }
    busy = true;
    byId('workspace').inert = true;
    try {
        await queueSettings({ ...getSettingsSnapshot(), monthlyAssetsData: next });
        monthlyAssetsData = next;
        localStorage.setItem('couple_monthly_assets', JSON.stringify(next));
        if (amount !== null) byId('manualAssetAmount').value = '';
        renderAssets();
        notify(key + (amount === null ? ' 기록을 삭제했어요.' : ' 총자산을 기록했어요.'));
    } catch (error) {
        notify('기록 실패 · ' + error.message);
    } finally {
        byId('workspace').inert = false;
        busy = false;
        updateSync();
    }
}

byId('jumpToRecords').onclick = () => {
    byId('records').focus({ preventScroll: true });
    byId('records').scrollIntoView({ block: 'start' });
};
byId('useBalance').onclick = () => {
    byId('manualAssetAmount').value = balanceOf(accounts.filter(a => ['stock','savings'].includes(a.type))).toLocaleString('ko-KR');
};
byId('manualAssetAmount').oninput = byId('amount').oninput;
byId('recordAsset').onsubmit = event => {
    event.preventDefault();
    const raw = byId('manualAssetAmount').value.trim();
    const amount = parseAmount(raw);
    if (!amount && raw !== '0') return notify('기록할 총자산을 원 단위로 입력해 주세요.');
    saveAssetRecord(byId('saveAssetMonth').value, amount);
};

const targetDialog = byId('targetDialog');
const targetAmount = byId('targetAmount');
byId('editTarget').onclick = () => {
    if (currentBookTab !== 'mine' || busy) return;
    const month = getMonthKey(currentDate);
    const goal = monthlyGoals[targetKey(month)];
    byId('targetTitle').textContent = byId('currentMonthDisplay').textContent + ' 저축 목표';
    byId('targetHint').textContent = '이 달에 저축으로 체크한 금액은 ' + byId('netSaved').textContent + '이에요.';
    byId('targetError').textContent = '';
    byId('removeTarget').hidden = !goal;
    targetAmount.value = goal ? goal.toLocaleString('ko-KR') : '';
    targetDialog.showModal();
    targetAmount.select();
};
byId('closeTarget').onclick = () => targetDialog.close();
targetDialog.oncancel = event => { if (busy) event.preventDefault(); };
targetAmount.oninput = byId('amount').oninput;
byId('targetForm').onsubmit = event => {
    event.preventDefault();
    const value = parseAmount(targetAmount.value.trim());
    if (!value) {
        byId('targetError').textContent = '1원 이상의 금액을 입력해 주세요.';
        return targetAmount.focus();
    }
    saveMonthlyTarget(value);
};
byId('removeTarget').onclick = () => {
    if (confirm('선택한 달의 저축 목표를 삭제할까요?')) saveMonthlyTarget(null);
};
async function saveMonthlyTarget(value) {
    if (busy || currentBookTab !== 'mine') return;
    const key = targetKey(getMonthKey(currentDate));
    const next = { ...monthlyGoals };
    if (value === null) delete next[key];
    else next[key] = value;
    busy = true;
    byId('targetForm').inert = true;
    try {
        await queueSettings({ ...getSettingsSnapshot(), monthlyGoals: next });
        monthlyGoals = next;
        targetDialog.close();
        renderAll();
        notify(value === null ? '저축 목표를 삭제했어요.' : '저축 목표를 저장했어요.');
        localStorage.setItem('couple_monthly_goals', JSON.stringify(next));
    } catch (error) {
        if (targetDialog.open) byId('targetError').textContent = '저장 실패 · ' + error.message;
        else notify('서버에 저장했어요. 화면을 새로고침해 주세요.');
    } finally {
        busy = false;
        byId('targetForm').inert = false;
        updateSync();
    }
}

const savedCode = localStorage.getItem('couple_member_code');
if (savedCode) startBook(savedCode);
