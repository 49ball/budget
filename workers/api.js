import * as db from './db.js';

export const API_CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Member-Code'
};

function json(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...API_CORS_HEADERS, 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' }
    });
}

async function parseJsonBody(request) {
    try {
        const body = await request.json();
        return { body };
    } catch (e) {
        return { error: json({ success: false, message: '잘못된 요청 본문입니다.' }, 400) };
    }
}

function validEntry(tx) {
    if (!tx || !/^\d{4}-\d{2}-\d{2}$/.test(tx.date)) return false;
    const date = new Date(tx.date);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === tx.date
        && ['expense', 'income'].includes(tx.type)
        && Number.isSafeInteger(tx.amount) && tx.amount > 0
        && (tx.isSavings === undefined || typeof tx.isSavings === 'boolean')
        && typeof tx.category === 'string' && tx.category.trim().length > 0
        && (tx.desc == null || typeof tx.desc === 'string');
}

async function requireMember(request, env) {
    const code = request.headers.get('X-Member-Code');
    if (!code) {
        return { error: json({ success: false, message: '로그인 코드가 필요합니다.' }, 401) };
    }
    const member = await db.findMemberByCode(env.DB, code);
    if (!member) {
        return { error: json({ success: false, message: '올바르지 않은 코드입니다.' }, 401) };
    }
    return { member };
}

export async function handleApiRequest(request, env) {
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);

    if (parts[0] !== 'api') return null;

    if (parts[1] === 'login' && request.method === 'POST') {
        const { member, error } = await requireMember(request, env);
        if (error) return error;
        const partner = await db.findPartner(env.DB, member.couple_id, member.id);
        return json({
            success: true,
            memberId: member.id,
            memberName: member.name,
            partner: partner ? { memberId: partner.id, memberName: partner.name } : null
        });
    }

    if (parts[1] === 'books' && parts[2]) {
        const targetMemberId = parts[2];
        const { member, error } = await requireMember(request, env);
        if (error) return error;

        if (parts.length === 3 && request.method === 'GET') {
            const allowed = targetMemberId === member.id || await db.memberExistsInCouple(env.DB, targetMemberId, member.couple_id);
            if (!allowed) return json({ success: false, message: '접근 권한이 없습니다.' }, 403);

            const [transactions, settings] = await Promise.all([
                db.getTransactions(env.DB, targetMemberId),
                db.getSettings(env.DB, targetMemberId)
            ]);
            return json({ success: true, transactions, settings });
        }

        if (targetMemberId !== member.id) {
            return json({ success: false, message: '본인 가계부만 수정할 수 있습니다.' }, 403);
        }

        if (parts.length === 4 && parts[3] === 'transactions' && request.method === 'POST') {
            const { body, error: parseError } = await parseJsonBody(request);
            if (parseError) return parseError;
            if (Array.isArray(body?.transactions)) {
                const entries = body.transactions;
                if (!entries.length || entries.length > 100 || entries.some(tx => !validEntry(tx) || !Number.isSafeInteger(tx.id))) {
                    return json({ success: false, message: '한 번에 1~100건의 올바른 거래를 입력해 주세요.' }, 400);
                }
                try {
                    await db.insertTransactions(env.DB, member.id, entries);
                } catch (error) {
                    if (!String(error).includes('UNIQUE constraint')) throw error;
                    return json({ success: false, message: '이미 저장된 거래가 있어요. 새로고침 후 확인해 주세요.' }, 409);
                }
                return json({ success: true, count: entries.length }, 201);
            }
            if (!validEntry(body?.transaction) || !Number.isFinite(body.transaction.id)) {
                return json({ success: false, message: '거래 날짜, 분류, 금액을 확인해 주세요.' }, 400);
            }
            await db.insertTransaction(env.DB, targetMemberId, body.transaction);
            return json({ success: true }, 201);
        }

        if (parts.length === 6 && parts[3] === 'transactions' && parts[5] === 'savings' && request.method === 'PUT') {
            const { body, error } = await parseJsonBody(request);
            if (error) return error;
            if (typeof body?.isSavings !== 'boolean') return json({ success: false, message: '저축 여부를 선택해 주세요.' }, 400);
            const updated = await db.updateTransactionSavings(env.DB, member.id, parts[4], body.isSavings);
            if (!updated) return json({ success: false, message: '거래를 찾지 못했어요. 새로고침해 주세요.' }, 404);
            return json({ success: true });
        }

        if (parts.length === 5 && parts[3] === 'transactions' && request.method === 'PUT') {
            const { body, error } = await parseJsonBody(request);
            if (error) return error;
            if (!validEntry(body?.transaction)) return json({ success: false, message: '거래 내용을 확인해 주세요.' }, 400);
            const updated = await db.updateTransaction(env.DB, member.id, parts[4], body.transaction);
            if (!updated) return json({ success: false, message: '수정할 거래를 찾지 못했어요.' }, 404);
            return json({ success: true });
        }

        if (parts.length === 5 && parts[3] === 'transactions' && request.method === 'DELETE') {
            await db.deleteTransaction(env.DB, targetMemberId, parts[4]);
            return json({ success: true });
        }

        if (parts.length === 4 && parts[3] === 'settings' && request.method === 'PUT') {
            const { body, error: parseError } = await parseJsonBody(request);
            if (parseError) return parseError;
            await db.putSettings(env.DB, targetMemberId, body.settings);
            return json({ success: true });
        }

        if (parts.length === 4 && parts[3] === 'import' && request.method === 'POST') {
            const { body, error: parseError } = await parseJsonBody(request);
            if (parseError) return parseError;
            const importedCount = await db.importBook(env.DB, targetMemberId, body.backup);
            return json({ success: true, importedCount });
        }
    }

    return json({ success: false, message: 'Not found' }, 404);
}
