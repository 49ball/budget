export async function findMemberByCode(db, code) {
    const row = await db.prepare('SELECT id, couple_id, name FROM members WHERE code = ?').bind(code).first();
    return row || null;
}

export async function findPartner(db, coupleId, memberId) {
    const row = await db.prepare('SELECT id, name FROM members WHERE couple_id = ? AND id != ?').bind(coupleId, memberId).first();
    return row || null;
}

export async function memberExistsInCouple(db, memberId, coupleId) {
    const row = await db.prepare('SELECT id FROM members WHERE id = ? AND couple_id = ?').bind(memberId, coupleId).first();
    return !!row;
}

export async function getTransactions(db, memberId) {
    const { results } = await db.prepare(
        'SELECT id, date, type, category, amount, memo, exclude_from_budget, is_savings FROM transactions WHERE member_id = ? ORDER BY date DESC, id DESC'
    ).bind(memberId).all();

    return results.map(row => ({
        id: Number(row.id),
        date: row.date,
        type: row.type,
        category: row.category,
        amount: row.amount,
        desc: row.memo,
        excludeFromBudget: !!row.exclude_from_budget,
        isSavings: !!row.is_savings
    }));
}

function transactionInsert(db, memberId, tx, now) {
    return db.prepare(
        `INSERT INTO transactions (id, member_id, date, type, category, amount, memo, exclude_from_budget, created_at, is_savings)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
        String(tx.id), memberId, tx.date, tx.type, tx.category, tx.amount,
        tx.desc || '', tx.excludeFromBudget ? 1 : 0, now, tx.isSavings === true ? 1 : 0
    );
}

export async function insertTransaction(db, memberId, tx) {
    await transactionInsert(db, memberId, tx, new Date().toISOString()).run();
}

export async function insertTransactions(db, memberId, entries) {
    const now = new Date().toISOString();
    await db.batch(entries.map(tx => transactionInsert(db, memberId, tx, now)));
}

export async function updateTransaction(db, memberId, id, tx) {
    const result = await db.prepare(
        `UPDATE transactions SET date = ?, type = ?, category = ?, amount = ?, memo = ?, exclude_from_budget = ?,
         is_savings = COALESCE(?, is_savings)
         WHERE id = ? AND member_id = ?`
    ).bind(tx.date, tx.type, tx.category, tx.amount, tx.desc || '', tx.excludeFromBudget ? 1 : 0,
        tx.isSavings === undefined ? null : Number(tx.isSavings), id, memberId).run();
    return result.meta.changes > 0;
}

export async function updateTransactionSavings(db, memberId, id, isSavings) {
    const result = await db.prepare(
        'UPDATE transactions SET is_savings = ? WHERE id = ? AND member_id = ?'
    ).bind(Number(isSavings), id, memberId).run();
    return result.meta.changes > 0;
}

export async function deleteTransaction(db, memberId, txId) {
    await db.prepare('DELETE FROM transactions WHERE id = ? AND member_id = ?').bind(String(txId), memberId).run();
}

const DEFAULT_CATEGORIES = ['식비', '교통', '쇼핑', '주거/통신', '투자', '월급', '기타', '투자손익'];

export async function getSettings(db, memberId) {
    const row = await db.prepare(
        'SELECT title, accounts_json, categories_json, category_roles_json, monthly_budgets_json, fixed_expenses_json, monthly_goals_json, monthly_assets_json, annual_savings_goals_json FROM settings WHERE member_id = ?'
    ).bind(memberId).first();

    if (!row) {
        return {
            title: '커플 가계부',
            accounts: [],
            categories: DEFAULT_CATEGORIES,
            categoryRoles: {},
            monthlyBudgets: {},
            fixedExpenses: [],
            monthlyGoals: {},
            monthlyAssetsData: {},
            annualSavingsGoals: {}
        };
    }

    return {
        title: row.title,
        accounts: JSON.parse(row.accounts_json),
        categories: JSON.parse(row.categories_json),
        categoryRoles: JSON.parse(row.category_roles_json),
        monthlyBudgets: JSON.parse(row.monthly_budgets_json),
        fixedExpenses: JSON.parse(row.fixed_expenses_json),
        monthlyGoals: JSON.parse(row.monthly_goals_json),
        monthlyAssetsData: JSON.parse(row.monthly_assets_json),
        annualSavingsGoals: JSON.parse(row.annual_savings_goals_json)
    };
}

function settingsUpsert(db, memberId, settings) {
    return db.prepare(
        `INSERT INTO settings (member_id, title, accounts_json, categories_json, monthly_budgets_json, fixed_expenses_json, monthly_goals_json, monthly_assets_json, annual_savings_goals_json, updated_at, category_roles_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?11, '{}'))
         ON CONFLICT(member_id) DO UPDATE SET
             title = excluded.title,
             accounts_json = excluded.accounts_json,
             categories_json = excluded.categories_json,
             category_roles_json = COALESCE(?11, settings.category_roles_json),
             monthly_budgets_json = excluded.monthly_budgets_json,
             fixed_expenses_json = excluded.fixed_expenses_json,
             monthly_goals_json = excluded.monthly_goals_json,
             monthly_assets_json = excluded.monthly_assets_json,
             annual_savings_goals_json = excluded.annual_savings_goals_json,
             updated_at = excluded.updated_at`
    ).bind(
        memberId,
        settings.title || '커플 가계부',
        JSON.stringify(settings.accounts || []),
        JSON.stringify(settings.categories || DEFAULT_CATEGORIES),
        JSON.stringify(settings.monthlyBudgets || {}),
        JSON.stringify(settings.fixedExpenses || []),
        JSON.stringify(settings.monthlyGoals || {}),
        JSON.stringify(settings.monthlyAssetsData || {}),
        JSON.stringify(settings.annualSavingsGoals || {}),
        new Date().toISOString(),
        // 구버전 앱이 다른 설정을 저장해도 기존 분류를 유지한다.
        settings.categoryRoles == null ? null : JSON.stringify(settings.categoryRoles)
    );
}

export async function putSettings(db, memberId, settings) {
    await settingsUpsert(db, memberId, settings).run();
}

export async function importBook(db, memberId, backup) {
    const now = new Date().toISOString();
    const transactions = backup.transactions || [];

    const statements = [
        db.prepare('DELETE FROM transactions WHERE member_id = ?').bind(memberId),
        ...transactions.map(tx => transactionInsert(db, memberId, tx, now))
    ];

    statements.push(settingsUpsert(db, memberId, {
        title: backup.appTitle,
        accounts: backup.accounts,
        categories: backup.categories,
        categoryRoles: backup.categoryRoles || {},
        monthlyBudgets: backup.monthlyBudgets,
        fixedExpenses: backup.fixedExpenses,
        monthlyGoals: backup.monthlyGoals,
        monthlyAssetsData: backup.monthlyAssetsData,
        annualSavingsGoals: backup.annualSavingsGoals
    }));
    await db.batch(statements);

    return transactions.length;
}
