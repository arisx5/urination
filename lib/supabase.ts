import { Alert } from 'react-native';
import 'react-native-url-polyfill/auto';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const supabaseKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';

export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});

// Keep the auth session fresh whenever the app comes back to the foreground
AppState.addEventListener('change', (state) => {
  if (state === 'active') {
    supabase.auth.startAutoRefresh();
  } else {
    supabase.auth.stopAutoRefresh();
  }
});

// --- Pee Log Database Helpers ---

export async function insertPeeLog(
  userId: string,
  isNight: boolean,
  selectedTag: 'Small' | 'Normal' | 'Large' | 'Urgent' | null
) {
  return supabase
    .from('pee_logs')
    .insert({
      user_id: userId,
      logged_at: new Date().toISOString(),
      period: isNight ? 'Night' : 'Day',
      tag: selectedTag,
    })
    .select()
    .single();
}

export async function deletePeeLog(entryId: string) {
  return supabase.from('pee_logs').delete().eq('id', entryId);
}

export async function fetchTodayPeeLogs(startOfTodayIso: string) {
  return supabase
    .from('pee_logs')
    .select('*')
    .gte('logged_at', startOfTodayIso)
    .order('logged_at', { ascending: false });
}