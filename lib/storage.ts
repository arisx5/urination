import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { supabase } from './supabase';

export type PeeVolume = 'small' | 'normal' | 'large' | null;

export interface PeeLogEntry {
  id: string;
  logged_at: string; // ISO-8601 timestamp
  volume: PeeVolume;
  urgent: boolean;
  synced?: boolean;
}

const STORAGE_KEY = 'urination_logs_v1';

/** Returns local YYYY-MM-DD string for grouping logs by day */
export function getLocalDateKey(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Load all locally cached entries sorted newest-first */
export async function loadLocalLogs(): Promise<PeeLogEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: PeeLogEntry[] = JSON.parse(raw);
    return parsed.sort(
      (a, b) => new Date(b.logged_at).getTime() - new Date(a.logged_at).getTime()
    );
  } catch (err) {
    console.warn('Failed to load local logs:', err);
    return [];
  }
}

/** Save entries to local cache */
export async function saveLocalLogs(logs: PeeLogEntry[]): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(logs));
  } catch (err) {
    console.warn('Failed to save local logs:', err);
  }
}

/** Create a new log entry locally and push to Supabase if signed in */
export async function addLog(
  loggedAt: Date = new Date(),
  options?: { volume?: PeeVolume; urgent?: boolean }
): Promise<PeeLogEntry[]> {
  const newEntry: PeeLogEntry = {
    id: Crypto.randomUUID(),
    logged_at: loggedAt.toISOString(),
    volume: options?.volume ?? null,
    urgent: options?.urgent ?? false,
    synced: false,
  };

  const current = await loadLocalLogs();
  const updated = [newEntry, ...current].sort(
    (a, b) => new Date(b.logged_at).getTime() - new Date(a.logged_at).getTime()
  );
  await saveLocalLogs(updated);

  // Attempt background Supabase sync
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (userId) {
    const { error } = await supabase.from('pee_logs').insert({
      id: newEntry.id,
      user_id: userId,
      logged_at: newEntry.logged_at,
      volume: newEntry.volume,
      urgent: newEntry.urgent,
    });

    if (error) {
      console.error('Insert error:', error);
    } else {
      const syncedList = updated.map((item) =>
        item.id === newEntry.id ? { ...item, synced: true } : item
      );
      await saveLocalLogs(syncedList);
      return syncedList;
    }
  }

  return updated;
}

/** Update tags (volume / urgent) or backdated time for an existing entry */
export async function updateLog(
  id: string,
  patch: Partial<Pick<PeeLogEntry, 'volume' | 'urgent' | 'logged_at'>>
): Promise<PeeLogEntry[]> {
  const current = await loadLocalLogs();
  const updated = current
    .map((item) => (item.id === id ? { ...item, ...patch, synced: false } : item))
    .sort((a, b) => new Date(b.logged_at).getTime() - new Date(a.logged_at).getTime());
  await saveLocalLogs(updated);

  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (userId) {
    const { error } = await supabase
      .from('pee_logs')
      .update(patch)
      .eq('id', id)
      .eq('user_id', userId);

    if (error) {
      console.error('Update error:', error);
    } else {
      const syncedList = updated.map((item) =>
        item.id === id ? { ...item, synced: true } : item
      );
      await saveLocalLogs(syncedList);
      return syncedList;
    }
  }

  return updated;
}

/** Delete an entry locally and from Supabase */
export async function deleteLog(id: string): Promise<PeeLogEntry[]> {
  const current = await loadLocalLogs();
  const updated = current.filter((item) => item.id !== id);
  await saveLocalLogs(updated);

  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (userId) {
    const { error } = await supabase
      .from('pee_logs')
      .delete()
      .eq('id', id)
      .eq('user_id', userId);
    if (error) {
      console.error('Delete error:', error);
    }
  }

  return updated;
}

/**
 * Push any unsynced local entries to Supabase, then pull the latest remote
 * logs so all devices stay in sync.
 */
export async function syncWithSupabase(): Promise<PeeLogEntry[]> {
  const local = await loadLocalLogs();
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user?.id;
  if (!userId) return local;

  // 1. Upload unsynced local items
  const unsynced = local.filter((item) => !item.synced);
  if (unsynced.length > 0) {
    const rows = unsynced.map((item) => ({
      id: item.id,
      user_id: userId,
      logged_at: item.logged_at,
      volume: item.volume,
      urgent: item.urgent,
    }));
    const { error: upsertError } = await supabase
      .from('pee_logs')
      .upsert(rows, { onConflict: 'id' });
    if (upsertError) {
      console.error('Upsert error:', upsertError);
    }
  }

  // 2. Fetch all remote rows for this user
  const { data: remote, error } = await supabase
    .from('pee_logs')
    .select('id, logged_at, volume, urgent')
    .order('logged_at', { ascending: false });

  if (error) {
    console.error('Fetch error:', error);
    return local;
  }
  if (!remote) return local;

  const merged: PeeLogEntry[] = remote.map((r) => ({
    id: r.id,
    logged_at: r.logged_at,
    volume: (r.volume as PeeVolume) ?? null,
    urgent: Boolean(r.urgent),
    synced: true,
  }));

  await saveLocalLogs(merged);
  return merged;
}