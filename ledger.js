const byId = id => document.getElementById(id);
const won = value => Number(value).toLocaleString('ko-KR') + '원';
const dayKey = date => getMonthKey(date) + '-' + String(date.getDate()).padStart(2, '0');
const parseDay = key => new Date(key + 'T12:00:00');
const desktop = matchMedia('(min-width: 992px)');
const drawer = bootstrap.Offcanvas.getOrCreateInstance(byId('composer'));
const quickText = byId('quickText');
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
    if ((quickText.value || byId('amount').value || byId('desc').value || settingsFailed) &&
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
    if (editingId !== null) cancelEdit();
    currentDate = parseDay(key + '-01');
    const today = new Date();
    const last = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 0);
    dateInput.value = dayKey(key === getMonthKey(today) ? today : last);
    byId('saveAssetMonth').value = key;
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
    byId('ledgerPage').hidden = name === 'analysis' || name === 'assets';
    byId('analysisPage').hidden = name !== 'analysis';
    byId('assetsPage').hidden = name !== 'assets';
    byId('calendarPanel').hidden = name !== 'calendar';
    if (name !== 'calendar') selectedDate = null;
    renderAll();
    window.scrollTo(0, 0);
}

byId('viewMonth').onchange = event => showMonth(event.target.value);
byId('todayBtn').onclick = () => showMonth(getMonthKey(new Date()));
document.querySelectorAll('[data-page]').forEach(button => button.onclick = () => selectPage(button.dataset.page));

function renderAll() {
    const key = getMonthKey(currentDate);
    const entries = transactions.filter(t => t.date.startsWith(key));
    byId('currentMonthDisplay').textContent = `${currentDate.getFullYear()}년 ${currentDate.getMonth() + 1}월`;
    byId('viewMonth').value = key;
    const summary = summarizeSavings(entries);
    byId('netSaved').textContent = won(summary.savings);
    byId('netRate').textContent = summary.rate === null ? '—' : summary.rate.toFixed(1) + '%';
    byId('rateDial').style.setProperty('--rate', Math.max(0, Math.min(100, summary.rate || 0)) + '%');
    byId('netIncome').textContent = won(summary.totalIncome);
    byId('netSpent').textContent = won(summary.totalConsumption);
    byId('invested').textContent = won(entries.filter(t => transactionRole(t) === 'asset' && t.type === 'expense')
        .reduce((sum, t) => sum + Number(t.amount), 0));
    updateSummary(entries);
    updateGoalUI();
    if (page === 'analysis') {
        updateMonthlySummary();
        renderHistory();
        renderCharts(entries);
    }
    if (page === 'calendar') renderCalendar(entries);
    if (page === 'ledger' || page === 'calendar') {
        renderList();
        renderDayReview();
        renderRecent();
        renderQuick();
    }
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
    for (const day of '일월화수목금토') {
        const label = document.createElement('small');
        label.textContent = day;
        grid.append(label);
    }
    for (let n = 1; n <= last; n++) {
        const date = dayKey(new Date(year, month, n));
        const day = entries.filter(t => t.date === date);
        const amount = type => day.filter(t => t.type === type && isCashFlow(t)).reduce((sum, t) => sum + Number(t.amount), 0);
        const expense = amount('expense');
        const income = amount('income');
        const cell = document.createElement('button');
        if (n === 1) cell.style.gridColumnStart = new Date(year, month, 1).getDay() + 1;
        cell.classList.toggle('active', selectedDate === date);
        cell.classList.toggle('today', today === date);
        const noSpend = date <= today && !day.some(t => t.type === 'expense' && transactionRole(t) === 'consumption');
        if (noSpend) quiet++;
        const brief = value => value >= 10000 ? Number((value / 10000).toFixed(1)) + '만' : value.toLocaleString();
        cell.innerHTML = `<b>${n}</b><span class="income-text">${income ? '+' + brief(income) : ''}</span>
            <span class="expense-text">${expense ? '−' + brief(expense) : ''}</span>`;
        if (noSpend) cell.classList.add('quiet');
        cell.title = `${date} · 수입 ${won(income)} · 지출 ${won(expense)}`;
        cell.onclick = () => {
            selectedDate = selectedDate === date ? null : date;
            if (!editingId) dateInput.value = date;
            renderAll();
        };
        grid.append(cell);
    }
    byId('noSpendBadge').textContent = '무지출 ' + quiet + '일';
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
        if (typeFilter === 'asset') {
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
        const sub = [order === 'high' && tx.date, tx.category, tx.excludeFromBudget && '배분 제외'].filter(Boolean);
        main.innerHTML = `<i class="category-icon bi bi-${icon} ${color}"></i>
            <span class="memo">${escapeText(label)}<small>${escapeText(sub.join(' · '))}</small></span>
            <strong class="${tx.type === 'income' ? 'income-text' : ''}">${tx.type === 'income' ? '+' : '−'}${won(tx.amount)}</strong>`;
        row.append(main);
        if (editable) {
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

// 빠른 입력은 내 가계부의 같은 메모를 우선 사용한다. 추천 결과는 저장 전에 바꿀 수 있다.
const suggestions = [
    [/식사|커피|카페|아침|점심|저녁|편의점|배달|맥도날드|스타벅스/, '식비'],
    [/택시|교통|주유|버스|지하철/, '교통'],
    [/병원|약국/, '의료비'],
    [/영화|공연|전시/, '문화생활비'],
    [/급여|월급/, '월급']
];
let overrides = new Map();
let quickMode = true;
let retryBatch;

function recommend(desc, type) {
    const match = transactions.find(tx => tx.type === type && tx.desc?.trim() === desc && categories.includes(tx.category));
    if (match) return match.category;
    const category = suggestions.find(([pattern]) => pattern.test(desc))?.[1];
    if (categories.includes(category)) return category;
    return categories.includes('기타') ? '기타' : '';
}

function parseAmount(text) {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)원?$/.test(text)) return 0;
    const amount = Number(text.replace(/[,원]/g, ''));
    return Number.isSafeInteger(amount) ? amount : 0;
}

function parseQuick() {
    const entries = [];
    let date = dateInput.value;
    if (!date) return { error: '날짜를 선택해 주세요.' };
    const lines = quickText.value.trim().split('\n');
    for (const [i, raw] of lines.entries()) {
        let line = raw.trim();
        if (!line) continue;
        if (/^\d{1,2}$/.test(line)) {
            date = date.slice(0, 8) + line.padStart(2, '0');
            if (dayKey(parseDay(date)) !== date) return { error: `${i + 1}번째 줄의 날짜를 확인해 주세요.` };
            continue;
        }
        const type = line.startsWith('+') ? 'income' : 'expense';
        line = line.replace(/^[+-]\s*/, '');
        const words = line.split(/\s+/);
        const amount = parseAmount(words.at(-1)) ? parseAmount(words.pop()) : parseAmount(words.shift());
        const desc = words.join(' ');
        if (!desc || !amount) return { error: `${i + 1}번째 줄에 내용과 금액을 입력해 주세요. 예) 점심 9500` };
        const key = `${i}:${type}:${desc}`;
        const choice = overrides.get(key);
        const category = choice === undefined ? recommend(desc, type) : categories.includes(choice) ? choice : '';
        entries.push({ date, amount, desc, category, type, key });
        if (entries.length > 100) return { error: '한 번에 최대 100건까지 입력할 수 있어요.' };
    }
    return { entries, date };
}

function renderQuick() {
    const host = byId('quickPreview');
    host.replaceChildren();
    const { entries, date, error } = parseQuick();
    const label = byId('quickSave').firstElementChild;
    label.textContent = '저장하고 계속 입력';
    if (error || !quickText.value.trim()) return;
    if (!entries.length) {
        label.textContent = Number(date.slice(-2)) + '일로 이동';
        return;
    }
    if (entries.length > 1) label.textContent = entries.length + '건 함께 저장';
    const nextOverrides = new Map();
    for (const entry of entries) {
        const row = document.createElement('div');
        const text = document.createElement('span');
        text.textContent = Number(entry.date.slice(-2)) + '일 · ' + entry.desc;
        const total = document.createElement('b');
        total.textContent = (entry.type === 'income' ? '+' : '−') + won(entry.amount);
        text.append(total);
        const picker = document.createElement('select');
        picker.className = 'form-select';
        picker.setAttribute('aria-label', entry.desc + ' 분류');
        picker.add(new Option('분류 선택', ''));
        for (const name of categories) picker.add(new Option(name, name));
        picker.value = entry.category;
        if (overrides.has(entry.key)) nextOverrides.set(entry.key, entry.category);
        picker.onchange = () => overrides.set(entry.key, picker.value);
        row.append(text, picker);
        host.append(row);
    }
    overrides = nextOverrides;
}

function renderRecent() {
    const host = byId('recentChoices');
    host.replaceChildren();
    const used = new Set();
    for (const tx of transactions) {
        const desc = tx.desc?.trim();
        if (!desc || tx.type !== 'expense' || desc.length > 10 || /^[+\-\d]/.test(desc) || used.has(desc) || desc.startsWith('[고정]')) continue;
        used.add(desc);
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = desc;
        button.onclick = () => {
            quickText.value = (quickText.value.trim() ? quickText.value.trimEnd() + '\n' : '') + desc + ' ';
            quickText.focus();
            renderQuick();
        };
        host.append(button);
        if (used.size === 3) break;
    }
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

function setMode(quick) {
    quickMode = quick;
    byId('quickForm').hidden = !quick;
    byId('accountForm').hidden = quick;
    byId('entryStatus').textContent = '';
    document.querySelectorAll('[data-mode]').forEach(button => {
        const active = (button.dataset.mode === 'quick') === quick;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active);
    });
}

function resetEditor() {
    editingId = null;
    overrides.clear();
    retryBatch = null;
    quickText.value = '';
    byId('accountForm').reset();
    byId('excludeBudgetArea').hidden = false;
    byId('entryModes').hidden = false;
    byId('editorTitle').textContent = '내역 입력';
    byId('saveBtn').textContent = '저장하고 계속 입력';
    byId('cancelEditBtn').hidden = true;
    renderCategoryOptions();
    setMode(true);
    renderQuick();
}

function focusEntry() {
    const input = quickMode ? quickText : byId('amount');
    if (desktop.matches || byId('composer').classList.contains('show')) {
        input.focus();
    } else {
        byId('composer').addEventListener('shown.bs.offcanvas', () => input.focus(), { once: true });
        drawer.show();
    }
}

function editTransaction(tx, copy = false) {
    if (busy || currentBookTab !== 'mine') return;
    if ((byId('amount').value || byId('desc').value) && !confirm('입력 중인 상세 내역을 바꿀까요?')) return;
    setMode(false);
    editingId = copy ? null : tx.id;
    byId('entryModes').hidden = true;
    byId('editorTitle').textContent = copy ? '내역 복사' : '내역 수정';
    byId('saveBtn').textContent = copy ? '새 내역으로 저장' : '수정 완료';
    byId('cancelEditBtn').hidden = false;
    byId('cancelEditBtn').textContent = '취소';
    if (!copy) dateInput.value = tx.date;
    byId('type').value = tx.type;
    byId('excludeBudgetArea').hidden = tx.type !== 'expense';
    byId('excludeFromBudget').checked = !!tx.excludeFromBudget;
    renderCategoryOptions();
    if (!categories.includes(tx.category)) byId('category').add(new Option(tx.category, tx.category));
    byId('category').value = tx.category;
    byId('amount').value = tx.amount.toLocaleString();
    byId('desc').value = tx.desc || '';
    renderDayReview();
    focusEntry();
}

function cancelEdit() {
    const draft = quickText.value;
    resetEditor();
    quickText.value = draft;
    renderQuick();
}

function setEntryDay(date) {
    if (!date) return;
    dateInput.value = date;
    if (!editingId && !date.startsWith(getMonthKey(currentDate))) {
        currentDate = parseDay(date);
        byId('saveAssetMonth').value = getMonthKey(currentDate);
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
            desc: '[고정] ' + item.desc, excludeFromBudget: false };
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

byId('quickForm').onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const { entries, error, date } = parseQuick();
    if (error) return entryError(error);
    if (entries.some(row => !row.category)) return entryError('각 내역의 분류를 선택해 주세요.');
    if (entries.length) {
        const payload = entries.map(({ key, ...entry }) => entry);
        if (!await saveEntries(payload)) return;
        clearSearch();
    }
    quickText.value = '';
    overrides.clear();
    entryError('');
    setEntryDay(date);
    quickText.focus();
};

byId('accountForm').onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const amount = parseAmount(byId('amount').value.trim());
    if (!amount || !dateInput.value) return entryError('날짜와 양수 금액을 확인해 주세요.');
    const type = byId('type').value;
    const tx = { type, amount, date: dateInput.value, category: byId('category').value, desc: byId('desc').value.trim(),
        excludeFromBudget: type === 'expense' && byId('excludeFromBudget').checked };
    if (!await saveEntries([tx], editingId)) return;
    const wasEditing = byId('entryModes').hidden;
    if (wasEditing) cancelEdit();
    else {
        byId('amount').value = '';
        byId('desc').value = '';
        byId('excludeFromBudget').checked = false;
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
byId('type').onchange = event => byId('excludeBudgetArea').hidden = event.target.value !== 'expense';
byId('mobileEntry').onclick = () => {
    if (byId('ledgerPage').hidden) selectPage('ledger');
    focusEntry();
};
byId('prevDay').onclick = () => stepDay(-1);
byId('nextDay').onclick = () => stepDay(1);
dateInput.onchange = () => setEntryDay(dateInput.value);
document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => {
    setMode(button.dataset.mode === 'quick');
    focusEntry();
});
quickText.oninput = () => { entryError(''); renderQuick(); };
quickText.onkeydown = event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !event.repeat && desktop.matches) {
        event.preventDefault();
        byId('quickForm').requestSubmit();
    }
};
window.addEventListener('beforeunload', event => {
    if (busy || settingsPending) {
        event.preventDefault();
        event.returnValue = '';
    }
});

const savedCode = localStorage.getItem('couple_member_code');
if (savedCode) startBook(savedCode);
