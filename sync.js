const DEFAULT_COUPLE_API_URL = 'https://budget-price-worker.49ball.workers.dev';

function getApiBaseUrl() {
    const url = localStorage.getItem('couple_api_base_url') || DEFAULT_COUPLE_API_URL;
    return url.replace(/\/$/, '');
}

async function apiRequest(path, { method = 'GET', code, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (code) headers['X-Member-Code'] = code;

    const response = await fetch(`${getApiBaseUrl()}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30000)
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success) {
        const error = new Error(data?.message || `요청에 실패했습니다 (${response.status})`);
        error.status = response.status;
        throw error;
    }
    return data;
}

function apiLogin(code) {
    return apiRequest('/api/login', { method: 'POST', code });
}

function apiGetBook(memberId, code) {
    return apiRequest(`/api/books/${memberId}`, { method: 'GET', code });
}

function apiDeleteTransaction(memberId, code, transactionId) {
    return apiRequest(`/api/books/${memberId}/transactions/${transactionId}`, { method: 'DELETE', code });
}

function apiPutSettings(memberId, code, settings) {
    return apiRequest(`/api/books/${memberId}/settings`, { method: 'PUT', code, body: { settings } });
}

function apiImportBackup(memberId, code, backup) {
    return apiRequest(`/api/books/${memberId}/import`, { method: 'POST', code, body: { backup } });
}

let syncSession = null;

function getSyncSession() {
    return syncSession;
}

async function loginWithCode(code) {
    const result = await apiLogin(code);
    syncSession = {
        code,
        memberId: result.memberId,
        memberName: result.memberName,
        partnerId: result.partner ? result.partner.memberId : null,
        partnerName: result.partner ? result.partner.memberName : null
    };
    localStorage.setItem('couple_member_code', code);
    return syncSession;
}

async function ensureLoggedIn() {
    if (syncSession) return syncSession;

    const savedCode = localStorage.getItem('couple_member_code');
    if (!savedCode) throw new Error('가계부 코드를 입력해 주세요.');
    return loginWithCode(savedCode);
}

async function fetchOwnBook() {
    const session = await ensureLoggedIn();
    return apiGetBook(session.memberId, session.code);
}

async function fetchPartnerBook() {
    const session = await ensureLoggedIn();
    if (!session.partnerId) {
        return { transactions: [], settings: null };
    }
    return apiGetBook(session.partnerId, session.code);
}

async function pushEntries(transactions) {
    const { memberId, code } = await ensureLoggedIn();
    return apiRequest(`/api/books/${memberId}/transactions`, { method: 'POST', code, body: { transactions } });
}

async function pushEdit(transaction) {
    const { memberId, code } = await ensureLoggedIn();
    return apiRequest(`/api/books/${memberId}/transactions/${transaction.id}`, { method: 'PUT', code, body: { transaction } });
}

async function pushSavingsFlag(id, isSavings) {
    const { memberId, code } = await ensureLoggedIn();
    return apiRequest(`/api/books/${memberId}/transactions/${id}/savings`, { method: 'PUT', code, body: { isSavings } });
}

async function pushDeleteTransaction(transactionId) {
    const session = await ensureLoggedIn();
    return apiDeleteTransaction(session.memberId, session.code, transactionId);
}

async function pushSettings(settings) {
    const session = await ensureLoggedIn();
    return apiPutSettings(session.memberId, session.code, settings);
}

async function pushImportBackup(backup) {
    const session = await ensureLoggedIn();
    return apiImportBackup(session.memberId, session.code, backup);
}
