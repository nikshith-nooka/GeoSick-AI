/**
 * Account access. With Supabase keys, Supabase is the source of truth for accounts and this device
 * keeps a copy of the profile. Without keys, or when Supabase cannot be reached, accounts live only
 * in this browser (`localDb`). History, tickets and water logs are never uploaded.
 */

import { localDb } from './localSqlDb';
import { getSupabaseClient } from './supabaseRealClient';
import type { User } from '../types';

type AuthResult = { user: User | null; error: Error | null };

const isNetworkError = (error: { name?: string }) => error.name === 'AuthRetryableFetchError';

const toUser = (row: any): User => ({
    id: row.id,
    name: row.full_name || '',
    email: row.email || '',
    phone: row.phone || '',
    date_of_birth: row.dob || '',
    place: row.place || '',
    gender: row.gender || '',
    isAdmin: row.is_admin === true,
    created_at: row.created_at
});

class HybridDatabase {
    private cloud() {
        return typeof navigator === 'undefined' || navigator.onLine ? getSupabaseClient() : null;
    }

    /** True for accounts checked by Supabase: their ids are UUIDs, local ids start with `usr_`. */
    private isCloudUser(userId?: string): boolean {
        return !!userId && !userId.startsWith('usr_');
    }

    public async signUp(params: {
        email?: string;
        password: string;
        name: string;
        phone?: string;
        date_of_birth: string;
        place?: string;
        gender?: string;
    }): Promise<AuthResult> {
        const supabase = this.cloud();
        if (supabase && params.email) {
            // The profiles row is created by a database trigger from this metadata
            const { data, error } = await supabase.auth.signUp({
                email: params.email,
                password: params.password,
                options: {
                    data: {
                        full_name: params.name,
                        phone: params.phone,
                        dob: params.date_of_birth,
                        place: params.place,
                        gender: params.gender
                    }
                }
            });
            if (error && !isNetworkError(error)) return { user: null, error };
            if (!error && data.user) {
                if (!data.session) return { user: null, error: new Error('Check your email and confirm the account, then log in.') };
                return { user: await this.storeCloudUser(data.user), error: null };
            }
        }
        return localDb.signUp({ ...params, dob: params.date_of_birth });
    }

    public async signIn(identifier: string, password: string): Promise<AuthResult> {
        const supabase = this.cloud();
        if (supabase && identifier.includes('@')) {
            const { data, error } = await supabase.auth.signInWithPassword({ email: identifier, password });
            if (!error && data.user) return { user: await this.storeCloudUser(data.user), error: null };
        }
        // Also covers accounts that were created on this device only
        return localDb.signIn(identifier, password);
    }

    private async storeCloudUser(authUser: { id: string; email?: string; created_at: string; user_metadata?: any }): Promise<User> {
        const { data: profile } = await getSupabaseClient()!.from('profiles').select('*').eq('id', authUser.id).maybeSingle();
        // Admin rights come only from the profiles row, which users cannot change themselves
        const user = toUser(profile || { ...authUser.user_metadata, is_admin: false, id: authUser.id, email: authUser.email, created_at: authUser.created_at });
        localDb.saveCloudUser(user);
        return user;
    }

    public signOut(): void {
        this.cloud()?.auth.signOut().catch(e => console.warn('Supabase sign out failed:', e));
        localDb.signOut();
    }

    public getSession(): User | null {
        return localDb.getSession();
    }

    public getUserById(id: string): User | null {
        return localDb.getUserById(id);
    }

    public async updateProfile(userId: string, updates: Partial<User>): Promise<boolean> {
        if (this.isCloudUser(userId)) {
            const supabase = this.cloud();
            if (!supabase) return false;
            const { error } = await supabase.from('profiles').update({
                full_name: updates.name,
                place: updates.place,
                gender: updates.gender
            }).eq('id', userId);
            if (error) {
                console.warn('Could not update the cloud profile:', error.message);
                return false;
            }
            updates = { ...updates, email: undefined }; // the sign-in email is not changed here
        }
        return localDb.updateProfile(userId, updates);
    }

    /** Returns an error message, or null when the password was changed. */
    public async changePassword(user: User, current: string, next: string): Promise<string | null> {
        if (!this.isCloudUser(user.id)) {
            return (await localDb.changePassword(user.id!, current, next)) ? null : 'Current password is incorrect.';
        }
        const supabase = this.cloud();
        if (!supabase) return 'You are offline. Connect to the internet and try again.';
        const check = await supabase.auth.signInWithPassword({ email: user.email!, password: current });
        if (check.error) return isNetworkError(check.error) ? 'Could not reach the server. Try again.' : 'Current password is incorrect.';
        const { error } = await supabase.auth.updateUser({ password: next });
        return error ? error.message : null;
    }

    /** Accounts the signed-in admin may see. Row level security decides what Supabase returns. */
    public async listUsers(): Promise<User[]> {
        const supabase = this.cloud();
        if (!supabase) return localDb.listUsers();
        const { data, error } = await supabase.from('profiles').select('*').order('created_at', { ascending: false });
        if (error) throw new Error(error.message);
        return data.map(toUser);
    }

    /** Deletes the account. Local data is kept if the cloud delete fails, so the user can retry. */
    public async purgeUserData(user: User): Promise<boolean> {
        if (this.isCloudUser(user.id)) {
            const supabase = this.cloud();
            if (!supabase) return false;
            const { error } = await supabase.rpc('delete_own_account');
            if (error) {
                console.warn('Could not delete the cloud account:', error.message);
                return false;
            }
            await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        }
        return localDb.purgeUserData(user);
    }
}

export const hybridDb = new HybridDatabase();
