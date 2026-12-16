import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
Object.assign(globalThis, {
    window: globalThis,
    localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, String(v)),
        removeItem: (k: string) => void store.delete(k)
    }
});
// Accounts that older builds planted in every browser
store.set('geosick_sql_table_profiles', JSON.stringify([{ id: 'admin-001', email: 'a@example.com', phone: '', is_admin: true, password_hash: 'x' }]));

const { detectRedFlags } = await import('../services/redFlags');
const { localDb } = await import('../services/localSqlDb');
const { findPlaceOffline } = await import('../services/geoResolverService');

test('emergency wording is caught', () => {
    for (const text of ['I have crushing chest pain', "I can’t breathe", 'my chest feels tight', 'she fainted and is unresponsive',
        'one side of my face is drooping', 'vomiting blood since morning', 'my throat is swelling', 'bitten by a snake', 'my chest hurts', 'unable to breathe properly', 'सीने में दर्द']) {
        assert.ok(detectRedFlags(text).medical.length > 0, text);
    }
    for (const text of ['I want to kill myself', 'I keep thinking about suicide', "I don't want to live", 'i want to die']) {
        assert.ok(detectRedFlags(text).selfHarm, text);
    }
});

test('ordinary wording is not an emergency', () => {
    for (const text of ['mild cold and runny nose', 'headache since yesterday', 'fever and body ache', 'food poisoning from lunch', 'open the water log']) {
        assert.deepEqual(detectRedFlags(text), { medical: [], selfHarm: false }, text);
    }
});

test('planted admin accounts are removed and nobody becomes admin locally', async () => {
    assert.equal(localDb.listUsers().length, 0);
    const { user } = await localDb.signUp({ name: 'Admin', email: 'admin@example.com', dob: '1990-01-01', password: ' Passw0rd! ' });
    assert.equal(user?.isAdmin, false);
});

test('passwords are salted, checked exactly and can be changed', async () => {
    const saved = store.get('geosick_sql_table_profiles')!;
    assert.match(JSON.parse(saved)[0].password_hash, /^pbkdf2\$310000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    assert.ok((await localDb.signIn('admin@example.com', 'Passw0rd!')).error);
    const { user } = await localDb.signIn('admin@example.com', ' Passw0rd! ');
    assert.ok(user);
    assert.equal(await localDb.changePassword(user.id!, 'wrong', 'N3w-password'), false);
    assert.equal(await localDb.changePassword(user.id!, ' Passw0rd! ', 'N3w-password'), true);
    assert.ok((await localDb.signIn('admin@example.com', 'N3w-password')).user);
});

test('old password hashes still work and are upgraded', async () => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('Old-pass1_geosick_salt'));
    const hash = Buffer.from(digest).toString('hex');
    const rows = JSON.parse(store.get('geosick_sql_table_profiles')!);
    rows.push({ id: 'usr_old', full_name: 'Old', email: 'old@example.com', phone: '', password_hash: hash });
    store.set('geosick_sql_table_profiles', JSON.stringify(rows));
    assert.ok((await localDb.signIn('old@example.com', 'Old-pass1')).user);
    assert.match(JSON.parse(store.get('geosick_sql_table_profiles')!)[1].password_hash, /^pbkdf2/);
});

test('deleting an account removes its data and keeps other people\'s', async () => {
    const { user } = await localDb.signIn('admin@example.com', 'N3w-password');
    store.set('geosick_activity_history', JSON.stringify([{ id: 1, userPhone: user!.id }, { id: 2, userPhone: 'usr_old' }]));
    store.set('geosick_global_activity_history', store.get('geosick_activity_history')!);
    assert.equal(localDb.purgeUserData(user!), true);
    assert.deepEqual(localDb.listUsers().map(u => u.id), ['usr_old']);
    for (const key of ['geosick_activity_history', 'geosick_global_activity_history']) {
        assert.deepEqual(JSON.parse(store.get(key)!).map((h: any) => h.id), [2]);
    }
    assert.equal(localDb.getSession(), null);
});

test('unknown places are not guessed', () => {
    assert.equal(findPlaceOffline('Hyderabad, India')?.lat, 17.385);
    assert.equal(findPlaceOffline('Delhi')?.country, 'India');
    assert.equal(findPlaceOffline('a'), null);
    assert.equal(findPlaceOffline('Xyzzyville'), null);
});
