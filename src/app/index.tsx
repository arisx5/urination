import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { supabase } from '../../lib/supabase';
import {
  addLog,
  deleteLog,
  getLocalDateKey,
  loadLocalLogs,
  PeeLogEntry,
  PeeVolume,
  syncWithSupabase,
  updateLog,
} from '../../lib/storage';

const DAY_START_HOUR = 6; // 06:00
const NIGHT_START_HOUR = 22; // 22:00

function isNightTime(iso: string): boolean {
  const hour = new Date(iso).getHours();
  return hour >= NIGHT_START_HOUR || hour < DAY_START_HOUR;
}

function formatDuration(ms: number): string {
  if (ms < 0) return '0m';
  const totalSec = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function formatGap(ms: number): string {
  const totalMin = Math.round(ms / 60000);
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

function formatTime(iso: string, use24h: boolean): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: !use24h,
  });
}

export default function TodayScreen() {
  const insets = useSafeAreaInsets();
  const [logs, setLogs] = useState<PeeLogEntry[]>([]);
  const [nowMs, setNowMs] = useState(Date.now());
  const [use24h, setUse24h] = useState(true);
  const [lastLoggedId, setLastLoggedId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Auth state
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('Aris Setiawan');
  const [authVisible, setAuthVisible] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  const todayKey = getLocalDateKey(new Date(nowMs));

  const refreshData = useCallback(async () => {
    const local = await loadLocalLogs();
    setLogs(local);
    setSyncing(true);
    try {
      const synced = await syncWithSupabase();
      setLogs(synced);
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  useEffect(() => {
    let mounted = true;

    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      const user = data.session?.user;
      setUserEmail(user?.email ?? null);
      const metaName =
        (user?.user_metadata?.full_name as string | undefined) ||
        (user?.user_metadata?.name as string | undefined);
      setDisplayName(metaName?.trim() || 'Aris Setiawan');
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      const user = session?.user;
      setUserEmail(user?.email ?? null);
      const metaName =
        (user?.user_metadata?.full_name as string | undefined) ||
        (user?.user_metadata?.name as string | undefined);
      setDisplayName(metaName?.trim() || 'Aris Setiawan');
      if (event === 'SIGNED_IN' && user) {
        void refreshData();
      }
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
    };
  }, [refreshData]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const todayLogs = useMemo(
    () => logs.filter((item) => getLocalDateKey(item.logged_at) === todayKey),
    [logs, todayKey]
  );

  const latestOverall = logs[0] ?? null;
  const timeSinceLast = latestOverall
    ? formatDuration(nowMs - new Date(latestOverall.logged_at).getTime())
    : '--';

  const summary = useMemo(() => {
    const total = todayLogs.length;
    const night = todayLogs.filter((l) => isNightTime(l.logged_at)).length;
    const day = total - night;

    let avgGapMs: number | null = null;
    if (todayLogs.length >= 2) {
      const newest = new Date(todayLogs[0].logged_at).getTime();
      const oldest = new Date(todayLogs[todayLogs.length - 1].logged_at).getTime();
      avgGapMs = (newest - oldest) / (todayLogs.length - 1);
    }

    return {
      total,
      day,
      night,
      avgGapLabel: avgGapMs !== null ? formatGap(avgGapMs) : '--',
    };
  }, [todayLogs]);

  const handleLogPee = async () => {
    const updated = await addLog(new Date());
    setLogs(updated);
    if (updated[0]) {
      setLastLoggedId(updated[0].id);
    }
  };

  const handleTagUpdate = async (
    id: string,
    patch: Partial<Pick<PeeLogEntry, 'volume' | 'urgent'>>
  ) => {
    const updated = await updateLog(id, patch);
    setLogs(updated);
  };

  const handleDeleteRow = (item: PeeLogEntry) => {
    Alert.alert(
      'Delete Entry',
      `Remove log from ${formatTime(item.logged_at, use24h)}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const updated = await deleteLog(item.id);
            setLogs(updated);
          },
        },
      ]
    );
  };

  const handleAuthSubmit = async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      Alert.alert('Missing info', 'Enter both email and password.');
      return;
    }

    setAuthLoading(true);
    try {
      const result =
        authMode === 'signin'
          ? await supabase.auth.signInWithPassword({
              email: trimmedEmail,
              password,
            })
          : await supabase.auth.signUp({
              email: trimmedEmail,
              password,
            });

      if (result.error) {
        Alert.alert('Auth failed', result.error.message);
        return;
      }

      if (authMode === 'signup' && !result.data.session) {
        Alert.alert(
          'Check email',
          'Email confirmation is enabled in Supabase. Turn off Confirm email for quick testing or verify your inbox.'
        );
        return;
      }

      setPassword('');
      setAuthVisible(false);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) {
      Alert.alert('Sign out failed', error.message);
      return;
    }
    setUserEmail(null);
  };

  const lastEntry = lastLoggedId
    ? todayLogs.find((item) => item.id === lastLoggedId) ?? null
    : null;

  return (
    <View
      style={[
        styles.container,
        {
          paddingTop: Math.max(insets.top + 8, 16),
          paddingBottom: Math.max(insets.bottom + 4, 10),
        },
      ]}
    >
      {/* Brand Title Bar */}
      <View style={styles.brandBar}>
        <Text style={styles.brandTitle}>urination</Text>
        <View style={styles.headerActions}>
          <Pressable
            style={styles.authPill}
            onPress={() => {
              if (userEmail) {
                Alert.alert('Account', `Signed in as ${userEmail}`, [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Sign Out',
                    style: 'destructive',
                    onPress: () => void handleSignOut(),
                  },
                ]);
              } else {
                setAuthMode('signin');
                setAuthVisible(true);
              }
            }}
          >
            <Text style={styles.authPillText}>
              {userEmail ? 'Account' : 'Sign In'}
            </Text>
          </Pressable>
          <Pressable
            style={styles.formatPill}
            onPress={() => setUse24h((prev) => !prev)}
          >
            <Text style={styles.formatPillText}>{use24h ? '24h' : '12h'}</Text>
          </Pressable>
        </View>
      </View>

      {/* Profile + Date Row (Strava-inspired) */}
      <View style={styles.profileRow}>
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>
            {(userEmail ? displayName : 'LG').slice(0, 2).toUpperCase()}
          </Text>
        </View>
        <View style={styles.headerLeft}>
          <Text style={styles.profileName} numberOfLines={1}>
            {userEmail ? displayName : 'Local Guest'}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {new Date(nowMs).toLocaleDateString([], {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
            })}{' '}
            ·{' '}
            {syncing
              ? 'Syncing…'
              : userEmail
                ? `Synced · ${userEmail}`
                : 'Local only · Time since last pee'}
          </Text>
        </View>
      </View>

      {/* Timer + Primary Log Row */}
      <View style={styles.actionRow}>
        <View style={styles.timerCard}>
          <Text style={styles.timerValue} numberOfLines={1}>
            {timeSinceLast}
          </Text>
          <Text style={styles.timerMeta} numberOfLines={1}>
            {latestOverall
              ? `Last at ${formatTime(latestOverall.logged_at, use24h)}`
              : 'No entries yet'}
          </Text>
        </View>

        <Pressable
          style={({ pressed }) => [
            styles.logButton,
            pressed && styles.logButtonPressed,
          ]}
          onPress={handleLogPee}
        >
          <Text style={styles.logButtonText}>+ Log Pee</Text>
        </Pressable>
      </View>

      {/* Optional Quick Tags */}
      {lastEntry && (
        <View style={styles.tagBar}>
          <Text style={styles.tagTitle}>Optional tag:</Text>
          <View style={styles.tagRow}>
            {(['small', 'normal', 'large'] as PeeVolume[]).map((vol) => {
              const active = lastEntry.volume === vol;
              return (
                <Pressable
                  key={vol}
                  style={[styles.tagChip, active && styles.tagChipActive]}
                  onPress={() =>
                    handleTagUpdate(lastEntry.id, {
                      volume: active ? null : vol,
                    })
                  }
                >
                  <Text
                    style={[
                      styles.tagChipText,
                      active && styles.tagChipTextActive,
                    ]}
                  >
                    {vol}
                  </Text>
                </Pressable>
              );
            })}
            <Pressable
              style={[
                styles.tagChip,
                lastEntry.urgent && styles.tagChipUrgent,
              ]}
              onPress={() =>
                handleTagUpdate(lastEntry.id, { urgent: !lastEntry.urgent })
              }
            >
              <Text
                style={[
                  styles.tagChipText,
                  lastEntry.urgent && styles.tagChipTextActive,
                ]}
              >
                Urgent
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* Chronological List */}
      <View style={styles.listHeader}>
        <Text style={styles.sectionTitle}>Today&apos;s Log</Text>
        <Text style={styles.listHint}>Long-press row to delete</Text>
      </View>

      <FlatList
        data={todayLogs}
        keyExtractor={(item) => item.id}
        style={styles.list}
        contentContainerStyle={
          todayLogs.length === 0 ? styles.emptyContainer : styles.listContent
        }
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            No entries yet today. Tap &quot;+ Log Pee&quot; above.
          </Text>
        }
        renderItem={({ item, index }) => {
          const entryNumber = todayLogs.length - index;
          const prevItem = todayLogs[index + 1];
          const gapLabel = prevItem
            ? formatGap(
                new Date(item.logged_at).getTime() -
                  new Date(prevItem.logged_at).getTime()
              )
            : 'First';
          const night = isNightTime(item.logged_at);

          return (
            <Pressable
              style={styles.row}
              onLongPress={() => handleDeleteRow(item)}
            >
              <View style={styles.rowLeft}>
                <Text style={styles.rowNum}>#{entryNumber}</Text>
                <Text style={styles.rowTime}>
                  {formatTime(item.logged_at, use24h)}
                </Text>
                <View
                  style={[
                    styles.periodBadge,
                    night ? styles.nightBadge : styles.dayBadge,
                  ]}
                >
                  <Text
                    style={[
                      styles.periodText,
                      night ? styles.nightText : styles.dayText,
                    ]}
                  >
                    {night ? 'Night' : 'Day'}
                  </Text>
                </View>
                {item.volume && (
                  <Text style={styles.metaTag}>{item.volume}</Text>
                )}
                {item.urgent && (
                  <Text style={[styles.metaTag, styles.urgentTag]}>
                    urgent
                  </Text>
                )}
              </View>
              <Text style={styles.rowGap}>{gapLabel}</Text>
            </Pressable>
          );
        }}
      />

      {/* Bottom Summary Card */}
      <View style={styles.summaryCard}>
        <View style={styles.summaryCol}>
          <Text style={styles.summaryValue}>{summary.total}</Text>
          <Text style={styles.summaryLabel}>Total</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.summaryCol}>
          <Text style={styles.summaryValue}>
            {summary.day} / {summary.night}
          </Text>
          <Text style={styles.summaryLabel}>Day / Night</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.summaryCol}>
          <Text style={styles.summaryValue}>{summary.avgGapLabel}</Text>
          <Text style={styles.summaryLabel}>Avg Gap</Text>
        </View>
      </View>

      {/* Sign In / Sign Up Modal */}
      <Modal
        visible={authVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setAuthVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {authMode === 'signin' ? 'Sign In to Sync' : 'Create Sync Account'}
            </Text>
            <Text style={styles.modalSubtitle}>
              Your local logs stay on this device and sync to Supabase once signed in.
            </Text>

            <TextInput
              style={styles.input}
              placeholder="Email"
              autoCapitalize="none"
              keyboardType="email-address"
              value={email}
              onChangeText={setEmail}
            />
            <TextInput
              style={styles.input}
              placeholder="Password"
              secureTextEntry
              value={password}
              onChangeText={setPassword}
            />

            <Pressable
              style={styles.modalPrimaryBtn}
              onPress={() => void handleAuthSubmit()}
              disabled={authLoading}
            >
              {authLoading ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.modalPrimaryText}>
                  {authMode === 'signin' ? 'Sign In' : 'Sign Up'}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() =>
                setAuthMode((prev) => (prev === 'signin' ? 'signup' : 'signin'))
              }
            >
              <Text style={styles.modalSwitchText}>
                {authMode === 'signin'
                  ? 'Need an account? Sign up'
                  : 'Already have an account? Sign in'}
              </Text>
            </Pressable>

            <Pressable onPress={() => setAuthVisible(false)}>
              <Text style={styles.modalCancelText}>Continue Local Only</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    paddingHorizontal: 16,
  },
  brandBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
    gap: 8,
  },
  brandTitle: {
    fontSize: 40,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.8,
    lineHeight: 42,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: '#0F172A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  profileName: {
    fontSize: 22,
    fontWeight: '700',
    color: '#0F172A',
    letterSpacing: -0.3,
    lineHeight: 26,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  subtitle: {
    fontSize: 13,
    fontWeight: '400',
    color: '#64748B',
    marginTop: 1,
    lineHeight: 18,
  },
  authPill: {
    backgroundColor: '#E0F2FE',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  authPillText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0369A1',
    letterSpacing: -0.1,
  },
  formatPill: {
    backgroundColor: '#E2E8F0',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  formatPillText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#334155',
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 10,
    marginBottom: 10,
  },
  timerCard: {
    flex: 1,
    minWidth: 0,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  timerValue: {
    fontSize: 28,
    fontWeight: '700',
    color: '#0284C7',
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.5,
  },
  timerMeta: {
    fontSize: 12,
    fontWeight: '400',
    color: '#64748B',
    marginTop: 2,
  },
  logButton: {
    backgroundColor: '#0284C7',
    paddingHorizontal: 20,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logButtonPressed: {
    opacity: 0.88,
    transform: [{ scale: 0.98 }],
  },
  logButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  tagBar: {
    backgroundColor: '#F1F5F9',
    borderRadius: 12,
    padding: 10,
    marginBottom: 8,
  },
  tagTitle: {
    fontSize: 11,
    fontWeight: '600',
    color: '#64748B',
    marginBottom: 6,
  },
  tagRow: {
    flexDirection: 'row',
    gap: 8,
  },
  tagChip: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  tagChipActive: {
    backgroundColor: '#0284C7',
    borderColor: '#0284C7',
  },
  tagChipUrgent: {
    backgroundColor: '#DC2626',
    borderColor: '#DC2626',
  },
  tagChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#334155',
    textTransform: 'capitalize',
  },
  tagChipTextActive: {
    color: '#FFFFFF',
  },
  listHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    marginTop: 4,
    marginBottom: 6,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
    letterSpacing: -0.2,
  },
  listHint: {
    fontSize: 12,
    fontWeight: '400',
    color: '#94A3B8',
  },
  list: {
    flex: 1,
  },
  listContent: {
    paddingBottom: 12,
  },
  emptyContainer: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emptyText: {
    color: '#94A3B8',
    fontSize: 14,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    marginBottom: 7,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  rowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  rowNum: {
    fontSize: 12,
    fontWeight: '700',
    color: '#94A3B8',
    width: 24,
  },
  rowTime: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    fontVariant: ['tabular-nums'],
  },
  periodBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  dayBadge: {
    backgroundColor: '#E0F2FE',
  },
  nightBadge: {
    backgroundColor: '#1E293B',
  },
  periodText: {
    fontSize: 10,
    fontWeight: '700',
  },
  dayText: {
    color: '#0369A1',
  },
  nightText: {
    color: '#F8FAFC',
  },
  metaTag: {
    fontSize: 11,
    color: '#475569',
    textTransform: 'capitalize',
  },
  urgentTag: {
    color: '#DC2626',
    fontWeight: '700',
  },
  rowGap: {
    fontSize: 13,
    fontWeight: '500',
    color: '#64748B',
    fontVariant: ['tabular-nums'],
  },
  summaryCard: {
    flexDirection: 'row',
    backgroundColor: '#0F172A',
    borderRadius: 16,
    paddingVertical: 14,
    marginTop: 8,
  },
  summaryCol: {
    flex: 1,
    alignItems: 'center',
  },
  summaryValue: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.3,
  },
  summaryLabel: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '400',
    marginTop: 2,
  },
  divider: {
    width: 1,
    backgroundColor: '#334155',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 18,
    gap: 12,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#0F172A',
  },
  modalSubtitle: {
    fontSize: 13,
    color: '#64748B',
  },
  input: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: '#0F172A',
  },
  modalPrimaryBtn: {
    backgroundColor: '#0284C7',
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  modalPrimaryText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 15,
  },
  modalSwitchText: {
    color: '#0284C7',
    textAlign: 'center',
    fontWeight: '600',
    fontSize: 13,
  },
  modalCancelText: {
    color: '#64748B',
    textAlign: 'center',
    fontSize: 13,
  },
});
