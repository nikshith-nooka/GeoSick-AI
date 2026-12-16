/**
 * On-device account store for GeoSick, kept in localStorage.
 *
 * ponytail: this separates people who share a browser, it does not protect data from someone who
 * controls the device (localStorage is readable in dev tools). Configure Supabase for real accounts.
 */

import type { User, MunicipalTicket } from '../types';
import { 
    sanitizeInput, 
    checkRateLimit, 
    recordFailedAttempt, 
    resetRateLimit, 
    isSessionExpired 
} from './securityService';

export interface ProfileRecord {
    id: string;
    full_name: string;
    email: string;
    phone: string;
    dob: string;
    place: string;
    gender: string;
    password_hash: string;
    is_admin: boolean;
    created_at: string;
    last_login_at: string;
}

const PROFILES_TABLE_KEY = 'geosick_sql_table_profiles';
const TICKETS_TABLE_KEY = 'geosick_sql_table_tickets';
const CURRENT_SESSION_KEY = 'geosick_sql_active_session';

const toHex = (buf: ArrayBuffer | Uint8Array) =>
    Array.from(new Uint8Array(buf as ArrayBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

const PBKDF2_ITERATIONS = 310_000;

/** PBKDF2-SHA-256 with a random salt per user, stored as `pbkdf2$iterations$salt$hash`. */
async function hashPassword(password: string, saltHex?: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
    if (typeof crypto === 'undefined' || !crypto.subtle) {
        throw new Error('Accounts need a secure page. Open GeoSick over https or on localhost.');
    }
    const salt = saltHex
        ? Uint8Array.from(saltHex.match(/../g) || [], h => parseInt(h, 16))
        : crypto.getRandomValues(new Uint8Array(16));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
    return `pbkdf2$${iterations}$${toHex(salt)}$${toHex(bits)}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
    if (!stored) return false;
    if (stored.startsWith('pbkdf2$')) {
        const [, iterations, salt] = stored.split('$');
        return (await hashPassword(password, salt, Number(iterations))) === stored;
    }
    // Accounts created before PBKDF2: SHA-256 with one shared salt. Upgraded at the next sign-in.
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(password + '_geosick_salt'));
    return toHex(digest) === stored;
}

const toUser = (r: ProfileRecord): User => ({
    id: r.id,
    name: r.full_name,
    email: r.email,
    phone: r.phone,
    date_of_birth: r.dob,
    gender: r.gender,
    place: r.place,
    created_at: r.created_at,
    last_login_at: r.last_login_at,
    isAdmin: r.is_admin
});

const readArray = (key: string): any[] => {
    try {
        const value = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(value) ? value : [];
    } catch {
        return [];
    }
};

/** Key that ties history and reports to one account. Phone is optional, so fall back to the id. */
export const ownerKey = (user: Pick<User, 'id' | 'phone'>): string => user.phone || user.id || '';

class LocalSqlDatabase {
    constructor() {
        if (typeof window === 'undefined') return;
        // Older builds put two admin accounts with public passwords in every browser. Remove them.
        const profiles = this.getProfilesTable();
        const kept = profiles.filter(p => p.id !== 'admin-001' && p.id !== 'admin-002');
        if (kept.length !== profiles.length) this.saveProfilesTable(kept);
        if (/^admin-00[12]$/.test(this.getSession()?.id || '')) this.signOut();
    }

    private getProfilesTable(): ProfileRecord[] {
        return readArray(PROFILES_TABLE_KEY);
    }

    private saveProfilesTable(profiles: ProfileRecord[]) {
        localStorage.setItem(PROFILES_TABLE_KEY, JSON.stringify(profiles));
    }

    // --- Authentication Operations ---

    public async signUp(params: {
        name: string;
        email?: string;
        phone?: string;
        dob: string;
        gender?: string;
        place?: string;
        password: string;
    }): Promise<{ user: User | null; error: Error | null }> {
        try {
            const profiles = this.getProfilesTable();
            const cleanName = sanitizeInput(params.name || '');
            const cleanEmail = sanitizeInput(params.email || '').trim().toLowerCase();
            const cleanPhone = sanitizeInput(params.phone || '').trim();
            const cleanPlace = sanitizeInput(params.place || '').trim();
            const cleanGender = sanitizeInput(params.gender || '').trim();

            if (!cleanName) {
                return { user: null, error: new Error("Please provide your name.") };
            }

            if (cleanEmail && profiles.some(p => p.email.toLowerCase() === cleanEmail)) {
                return { user: null, error: new Error("An account with this email address already exists.") };
            }
            if (cleanPhone && profiles.some(p => p.phone === cleanPhone)) {
                return { user: null, error: new Error("An account with this phone number already exists.") };
            }

            const passwordHash = await hashPassword(params.password);
            const newId = 'usr_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6);
            const now = new Date().toISOString();

            const newRecord: ProfileRecord = {
                id: newId,
                full_name: cleanName,
                email: cleanEmail || `${cleanPhone}@geosick.local`,
                phone: cleanPhone,
                dob: params.dob,
                place: cleanPlace,
                gender: cleanGender,
                password_hash: passwordHash,
                is_admin: false,
                created_at: now,
                last_login_at: now
            };

            profiles.push(newRecord);
            this.saveProfilesTable(profiles);

            const userObj = toUser(newRecord);

            this.setSession(userObj);
            return { user: userObj, error: null };
        } catch (err: any) {
            return { user: null, error: new Error(err.message || "Failed to create account.") };
        }
    }

    public async signIn(identifier: string, password: string): Promise<{ user: User | null; error: Error | null }> {
        try {
            const cleanId = sanitizeInput(identifier || '').trim().toLowerCase();

            // 1. Defense Guard: Check Rate-Limiting Lockout
            const rateLimit = checkRateLimit(cleanId);
            if (!rateLimit.allowed) {
                return {
                    user: null,
                    error: new Error(`Security Lockout: Too many failed login attempts. Please wait ${rateLimit.remainingSeconds} seconds before retrying.`)
                };
            }

            const profiles = this.getProfilesTable();
            const record = profiles.find(p => p.email.toLowerCase() === cleanId || p.phone === cleanId);

            if (!record) {
                recordFailedAttempt(cleanId);
                return { user: null, error: new Error("Account not found. Please check your email/phone or sign up.") };
            }

            const isMatch = await verifyPassword(password, record.password_hash);

            if (!isMatch) {
                const failStatus = recordFailedAttempt(cleanId);
                const remaining = Math.max(0, 5 - failStatus.attempts);
                if (!failStatus.allowed) {
                    return {
                        user: null,
                        error: new Error(`Account locked for ${failStatus.remainingSeconds} seconds due to 5 failed attempts.`)
                    };
                }
                return { 
                    user: null, 
                    error: new Error(`Incorrect password. ${remaining > 0 ? `${remaining} attempts remaining.` : ''}`) 
                };
            }

            // 2. Successful Login: Clear Rate-Limiter
            resetRateLimit(cleanId);

            if (!record.password_hash.startsWith('pbkdf2$')) record.password_hash = await hashPassword(password);
            record.last_login_at = new Date().toISOString();
            this.saveProfilesTable(profiles);

            const userObj = toUser(record);

            this.setSession(userObj);
            return { user: userObj, error: null };
        } catch (err: any) {
            return { user: null, error: new Error(err.message || "Login failed.") };
        }
    }

    public signOut(): void {
        if (typeof window !== 'undefined') {
            localStorage.removeItem(CURRENT_SESSION_KEY);
        }
    }

    public getSession(): User | null {
        if (typeof window === 'undefined') return null;
        try {
            const sess = localStorage.getItem(CURRENT_SESSION_KEY);
            if (!sess) return null;
            const parsed = JSON.parse(sess);
            
            // Inactivity Expiry (24 hours)
            if (parsed._sessionTimestamp && isSessionExpired(parsed._sessionTimestamp, 24)) {
                localStorage.removeItem(CURRENT_SESSION_KEY);
                return null;
            }
            return parsed;
        } catch {
            return null;
        }
    }

    public setSession(user: User): void {
        if (typeof window !== 'undefined') {
            const sessionPayload = {
                ...user,
                _sessionTimestamp: Date.now()
            };
            localStorage.setItem(CURRENT_SESSION_KEY, JSON.stringify(sessionPayload));
        }
    }

    public updateProfile(userId: string, updates: Partial<User>): boolean {
        const profiles = this.getProfilesTable();
        const index = profiles.findIndex(p => p.id === userId);
        if (index === -1) return false;

        if (updates.name !== undefined) profiles[index].full_name = updates.name;
        if (updates.email !== undefined) profiles[index].email = updates.email;
        if (updates.place !== undefined) profiles[index].place = updates.place;
        if (updates.gender !== undefined) profiles[index].gender = updates.gender;
        if (updates.phone !== undefined) profiles[index].phone = updates.phone;

        this.saveProfilesTable(profiles);

        const current = this.getSession();
        if (current && current.id === userId) {
            this.setSession({ ...current, ...updates });
        }
        return true;
    }

    public getUserById(userId: string): User | null {
        const profiles = this.getProfilesTable();
        const record = profiles.find(p => p.id === userId);
        return record ? toUser(record) : null;
    }

    public listUsers(): User[] {
        return this.getProfilesTable().map(toUser);
    }

    /** Signs in an account that Supabase has already checked. No password is kept on this device. */
    public saveCloudUser(user: User): void {
        const record: ProfileRecord = {
            id: user.id!, full_name: user.name, email: user.email || '', phone: user.phone || '',
            dob: user.date_of_birth || '', place: user.place || '', gender: user.gender || '', password_hash: '',
            is_admin: !!user.isAdmin, created_at: user.created_at || '', last_login_at: new Date().toISOString()
        };
        this.saveProfilesTable([...this.getProfilesTable().filter(p => p.id !== user.id), record]);
        this.setSession(user);
    }

    public async changePassword(userId: string, current: string, next: string): Promise<boolean> {
        const profiles = this.getProfilesTable();
        const record = profiles.find(p => p.id === userId);
        if (!record || !(await verifyPassword(current, record.password_hash))) return false;
        record.password_hash = await hashPassword(next);
        this.saveProfilesTable(profiles);
        return true;
    }

    // --- Municipal Ticket Incident Operations ---

    public getTickets(): MunicipalTicket[] {
        // Older builds added two invented tickets
        return readArray(TICKETS_TABLE_KEY)
            .filter(t => t.id !== 'tkt-001' && t.id !== 'tkt-002')
            .map(t => t.status === 'Dispatched' ? { ...t, status: 'Open' } : t);
    }

    public createTicket(ticket: Omit<MunicipalTicket, 'id'>): MunicipalTicket {
        const tickets = this.getTickets();
        const newTicket: MunicipalTicket = {
            ...ticket,
            id: 'tkt_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 6)
        };
        tickets.unshift(newTicket);
        if (typeof window !== 'undefined') {
            localStorage.setItem(TICKETS_TABLE_KEY, JSON.stringify(tickets));
        }
        return newTicket;
    }

    public updateTicketStatus(
        ticketId: string, 
        status: MunicipalTicket['status'], 
        resolutionNotes?: string,
        assignedTeam?: string
    ): boolean {
        const tickets = this.getTickets();
        const index = tickets.findIndex(t => t.ticket_id === ticketId || t.id === ticketId);
        if (index === -1) return false;

        tickets[index].status = status;
        tickets[index].updated_at = new Date().toISOString();
        if (resolutionNotes) tickets[index].resolution_notes = resolutionNotes;
        if (assignedTeam) tickets[index].assigned_team = assignedTeam;

        if (typeof window !== 'undefined') {
            localStorage.setItem(TICKETS_TABLE_KEY, JSON.stringify(tickets));
        }
        return true;
    }

    public deleteTicket(ticketId: string): boolean {
        let tickets = this.getTickets();
        tickets = tickets.filter(t => t.ticket_id !== ticketId && t.id !== ticketId);
        if (typeof window !== 'undefined') {
            localStorage.setItem(TICKETS_TABLE_KEY, JSON.stringify(tickets));
        }
        return true;
    }

    /** Removes the account and everything this browser stores for it. */
    public purgeUserData(user: User): boolean {
        try {
            const owner = ownerKey(user);
            this.saveProfilesTable(this.getProfilesTable().filter(p => p.id !== user.id));
            for (const key of ['geosick_activity_history', 'geosick_global_activity_history', 'geosick_feedback']) {
                localStorage.setItem(key, JSON.stringify(readArray(key).filter(h => h.userPhone && h.userPhone !== owner)));
            }
            localStorage.setItem(TICKETS_TABLE_KEY, JSON.stringify(this.getTickets().filter(t => t.user_phone !== owner)));
            // ponytail: one water log per browser, not per account
            for (const key of ['geosick_waterlog_today', 'geosick_waterlog_settings', 'geosick_water_logs']) localStorage.removeItem(key);
            localStorage.removeItem('geosick_users');
            this.signOut();
            return true;
        } catch (error) {
            console.error("Failed to purge user data:", error);
            return false;
        }
    }
}

export const localDb = new LocalSqlDatabase();
