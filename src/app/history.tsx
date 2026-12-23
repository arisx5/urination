import React, { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  deleteLog,
  getLocalDateKey,
  loadLocalLogs,
  PeeLogEntry,
  syncWithSupabase,
} from '../../lib/storage';

const DAY_START_HOUR = 6; // 06:00
const NIGHT_START_HOUR = 22; // 22:00
const SHORT_GAP_MS = 30 * 60 * 1000; // 30 minutes

function isNightTime(iso: string): boolean {
  const hour = new Date(iso).getHours();
  return hour >= NIGHT_START_HOUR || hour < DAY_START_HOUR;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatShortDayLabel(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString([], { weekday: 'short' }).slice(0, 2);
}

function formatHeaderDate(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function formatGap(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60000));
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

type DayBucket = {
  dateKey: string;
  dayCount: number;
  nightCount: number;
  total: number;
  entries: PeeLogEntry[];
};

export default function HistoryScreen() {
  const insets = useSafeAreaInsets();
  const [logs, setLogs] = useState<PeeLogEntry[]>([]);
  const [range, setRange] = useState<7 | 30>(7);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadData = useCallback(async (pullRemote = false) => {
    const local = await loadLocalLogs();
    setLogs(local);
    if (pullRemote) {
      setRefreshing(true);
      try {
        const synced = await syncWithSupabase();
        setLogs(synced);
      } finally {
        setRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadData(true);
    }, [loadData])
  );

  // Consecutive day buckets for the selected range (oldest -> newest for chart)
  const chartBuckets = useMemo<DayBucket[]>(() => {
    const grouped = new Map<string, PeeLogEntry[]>();
    for (const entry of logs) {
      const key = getLocalDateKey(entry.logged_at);
      const list = grouped.get(key) ?? [];
      list.push(entry);
      grouped.set(key, list);
    }

    const result: DayBucket[] = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let i = range - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const key = getLocalDateKey(d);
      const entries = (grouped.get(key) ?? []).sort(
        (a, b) => new Date(b.logged_at).getTime() - new Date(a.logged_at).getTime()
      );
      const nightCount = entries.filter((e) => isNightTime(e.logged_at)).length;
      const dayCount = entries.length - nightCount;

      result.push({
        dateKey: key,
        dayCount,
        nightCount,
        total: entries.length,
        entries,
      });
    }

    return result;
  }, [logs, range]);

  const rangeLabel = useMemo(() => {
    if (chartBuckets.length === 0) return `Last ${range} days`;
    const first = formatHeaderDate(chartBuckets[0].dateKey).replace(/^[A-Za-z]+,\s*/, '');
    const last = formatHeaderDate(chartBuckets[chartBuckets.length - 1].dateKey).replace(
      /^[A-Za-z]+,\s*/,
      ''
    );
    return `${first} – ${last} · Day (${String(DAY_START_HOUR).padStart(2, '0')}–${NIGHT_START_HOUR}) vs Night`;
  }, [chartBuckets, range]);

  const maxTotal = useMemo(
    () => Math.max(1, ...chartBuckets.map((b) => b.total)),
    [chartBuckets]
  );

  const stats = useMemo(() => {
    const entriesInRange = chartBuckets.flatMap((b) => b.entries);
    const total = entriesInRange.length;
    const night = entriesInRange.filter((e) => isNightTime(e.logged_at)).length;
    const day = total - night;

    const activeBuckets = chartBuckets.filter((b) => b.total > 0);
    const activeDaysCount = activeBuckets.length;
    const activeAvg =
      activeDaysCount > 0 ? (total / activeDaysCount).toFixed(1) : '0.0';
    const calendarAvg = (total / range).toFixed(1);

    const avgNight =
      activeDaysCount > 0 ? (night / activeDaysCount).toFixed(1) : '0.0';
    const zeroNightDays = activeBuckets.filter((b) => b.nightCount === 0).length;
    const zeroNightPct =
      activeDaysCount > 0
        ? `${Math.round((zeroNightDays / activeDaysCount) * 100)}%`
        : '--';

    const urgentCount = entriesInRange.filter((e) => e.urgent).length;
    const urgentPct =
      total > 0 ? `${Math.round((urgentCount / total) * 100)}%` : '0%';

    // Consecutive gaps across chronological entries
    const sorted = [...entriesInRange].sort(
      (a, b) => new Date(a.logged_at).getTime() - new Date(b.logged_at).getTime()
    );
    let gapSum = 0;
    let gapCount = 0;
    let shortGaps = 0;
    for (let i = 1; i < sorted.length; i++) {
      const gap =
        new Date(sorted[i].logged_at).getTime() -
        new Date(sorted[i - 1].logged_at).getTime();
      if (gap >= 0 && gap <= 24 * 60 * 60 * 1000) {
        gapSum += gap;
        gapCount += 1;
        if (gap < SHORT_GAP_MS) shortGaps += 1;
      }
    }
    const avgGap = gapCount > 0 ? formatGap(gapSum / gapCount) : '--';

    // Peak day
    let peakBucket: DayBucket | null = null;
    for (const b of activeBuckets) {
      if (!peakBucket || b.total > peakBucket.total) peakBucket = b;
    }
    const peakLabel = peakBucket
      ? `${formatHeaderDate(peakBucket.dateKey).replace(/^[A-Za-z]+,\s*/, '')} (${peakBucket.total})`
      : '--';

    // Volume mix
    let small = 0;
    let normal = 0;
    let large = 0;
    for (const e of entriesInRange) {
      if (e.volume === 'small') small += 1;
      else if (e.volume === 'normal') normal += 1;
      else if (e.volume === 'large') large += 1;
    }
    const taggedTotal = small + normal + large;

    return {
      total,
      day,
      night,
      activeDaysCount,
      activeAvg,
      calendarAvg,
      avgNight,
      zeroNightPct,
      urgentCount,
      urgentPct,
      avgGap,
      shortGaps,
      peakLabel,
      small,
      normal,
      large,
      taggedTotal,
    };
  }, [chartBuckets, range]);

  const selectedBucket = useMemo(
    () =>
      selectedKey
        ? chartBuckets.find((b) => b.dateKey === selectedKey) ?? null
        : null,
    [chartBuckets, selectedKey]
  );

  const handleDeleteEntry = (entry: PeeLogEntry) => {
    Alert.alert(
      'Delete Entry',
      `Remove log from ${formatTime(entry.logged_at)}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const updated = await deleteLog(entry.id);
            setLogs(updated);
          },
        },
      ]
    );
  };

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
      </View>

      {/* Header + Range Toggle */}
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>History &amp; Insights</Text>
          <Text style={styles.subtitle}>{rangeLabel}</Text>
        </View>
        <View style={styles.segment}>
          {([7, 30] as const).map((r) => {
            const active = range === r;
            return (
              <Pressable
                key={r}
                style={[styles.segmentBtn, active && styles.segmentBtnActive]}
                onPress={() => {
                  setRange(r);
                  setSelectedKey(null);
                }}
              >
                <Text
                  style={[
                    styles.segmentText,
                    active && styles.segmentTextActive,
                  ]}
                >
                  {r}D
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Summary Strip */}
      <View style={styles.summaryCard}>
        <View style={styles.summaryCol}>
          <Text style={styles.summaryValue}>{stats.total}</Text>
          <Text style={styles.summaryLabel}>Total ({range}D)</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.summaryCol}>
          <Text style={styles.summaryValue}>{stats.activeAvg}</Text>
          <Text style={styles.summaryLabel}>
            Avg / Active ({stats.activeDaysCount}d)
          </Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.summaryCol}>
          <Text style={styles.summaryValue}>
            {stats.day} / {stats.night}
          </Text>
          <Text style={styles.summaryLabel}>Day / Night</Text>
        </View>
      </View>

      <FlatList
        data={selectedBucket ? selectedBucket.entries : []}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void loadData(true)}
          />
        }
        contentContainerStyle={{ paddingBottom: 20 }}
        ListHeaderComponent={
          <>
            {/* Stacked Bar Chart */}
            <View style={styles.chartCard}>
              <View style={styles.legendRow}>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: '#0284C7' }]} />
                  <Text style={styles.legendText}>Day</Text>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: '#1E293B' }]} />
                  <Text style={styles.legendText}>Night</Text>
                </View>
                <Text style={styles.maxLabel}>Max {maxTotal}/day</Text>
              </View>

              <View style={styles.barsArea}>
                {chartBuckets.map((bucket) => {
                  const barHeightPct = (bucket.total / maxTotal) * 100;
                  const dayPct =
                    bucket.total > 0 ? (bucket.dayCount / bucket.total) * 100 : 0;
                  const nightPct =
                    bucket.total > 0 ? (bucket.nightCount / bucket.total) * 100 : 0;
                  const isSelected = selectedKey === bucket.dateKey;
                  const showLabel =
                    range === 7 ||
                    Number(bucket.dateKey.slice(-2)) % 5 === 0 ||
                    isSelected;

                  return (
                    <Pressable
                      key={bucket.dateKey}
                      style={styles.barCol}
                      onPress={() =>
                        setSelectedKey((prev) =>
                          prev === bucket.dateKey ? null : bucket.dateKey
                        )
                      }
                    >
                      <View style={styles.barTrack}>
                        {bucket.total > 0 && (
                          <View
                            style={[
                              styles.barStack,
                              { height: `${Math.max(barHeightPct, 6)}%` },
                              isSelected && styles.barSelected,
                            ]}
                          >
                            {bucket.nightCount > 0 && (
                              <View
                                style={{
                                  flex: nightPct,
                                  backgroundColor: '#1E293B',
                                }}
                              />
                            )}
                            {bucket.dayCount > 0 && (
                              <View
                                style={{
                                  flex: dayPct,
                                  backgroundColor: '#0284C7',
                                }}
                              />
                            )}
                          </View>
                        )}
                      </View>
                      <Text style={styles.barLabel}>
                        {showLabel
                          ? range === 7
                            ? formatShortDayLabel(bucket.dateKey)
                            : bucket.dateKey.slice(-2)
                          : ''}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Text style={styles.chartHint}>
                Tap a bar to inspect that day&apos;s logs
              </Text>
            </View>

            {/* Statistics Grid (2x2) */}
            <Text style={styles.sectionTitle}>{range}-Day Statistics</Text>
            <View style={styles.statsGrid}>
              <View style={styles.statRow}>
                <View style={styles.statTile}>
                  <Text style={styles.statLabel}>Avg Gap</Text>
                  <Text style={styles.statValue}>{stats.avgGap}</Text>
                  <Text style={styles.statSub} numberOfLines={1}>
                    Calendar avg: {stats.calendarAvg}/d
                  </Text>
                </View>
                <View style={styles.statTile}>
                  <Text style={styles.statLabel}>Night Trips</Text>
                  <Text style={styles.statValue}>{stats.avgNight}/night</Text>
                  <Text style={styles.statSub} numberOfLines={1}>
                    0-night days: {stats.zeroNightPct}
                  </Text>
                </View>
              </View>

              <View style={styles.statRow}>
                <View style={styles.statTile}>
                  <Text style={styles.statLabel}>Urgent Rate</Text>
                  <Text style={styles.statValue}>{stats.urgentPct}</Text>
                  <Text style={styles.statSub} numberOfLines={1}>
                    {stats.urgentCount} tagged urgent
                  </Text>
                </View>
                <View style={styles.statTile}>
                  <Text style={styles.statLabel}>Short Gaps (&lt;30m)</Text>
                  <Text style={styles.statValue}>{stats.shortGaps}</Text>
                  <Text style={styles.statSub} numberOfLines={1}>
                    Peak: {stats.peakLabel}
                  </Text>
                </View>
              </View>
            </View>

            {/* Volume Breakdown */}
            <View style={styles.volumeCard}>
              <View style={styles.volumeHeader}>
                <Text style={styles.statLabel}>Volume Breakdown</Text>
                <Text style={styles.statSub}>{stats.taggedTotal} tagged</Text>
              </View>
              <View style={styles.volumeRow}>
                <Text style={styles.volumePill}>Small: {stats.small}</Text>
                <Text style={styles.volumePill}>Normal: {stats.normal}</Text>
                <Text style={styles.volumePill}>Large: {stats.large}</Text>
              </View>
            </View>

            {/* Selected Day Header (only when a bar is tapped) */}
            {selectedBucket && (
              <View style={styles.selectedHeader}>
                <Text style={styles.sectionTitle}>
                  {formatHeaderDate(selectedBucket.dateKey)} ({selectedBucket.total})
                </Text>
                <Pressable onPress={() => setSelectedKey(null)}>
                  <Text style={styles.clearText}>Hide</Text>
                </Pressable>
              </View>
            )}
          </>
        }
        ListEmptyComponent={
          selectedBucket ? (
            <Text style={styles.emptyText}>No entries on this day.</Text>
          ) : null
        }
        renderItem={({ item }) => {
          const night = isNightTime(item.logged_at);
          return (
            <Pressable
              style={styles.entryRow}
              onLongPress={() => handleDeleteEntry(item)}
            >
              <Text style={styles.entryTime}>{formatTime(item.logged_at)}</Text>
              <Text style={[styles.entryPeriod, night ? styles.nightText : styles.dayText]}>
                {night ? 'Night' : 'Day'}
              </Text>
              {item.volume && <Text style={styles.entryMeta}>{item.volume}</Text>}
              {item.urgent && <Text style={styles.entryUrgent}>Urgent</Text>}
            </Pressable>
          );
        }}
      />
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
    marginBottom: 6,
  },
  brandTitle: {
    fontSize: 40,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.8,
    lineHeight: 42,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    gap: 8,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    color: '#0F172A',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 13,
    fontWeight: '400',
    color: '#64748B',
    marginTop: 2,
  },
  segment: {
    flexDirection: 'row',
    backgroundColor: '#E2E8F0',
    borderRadius: 999,
    padding: 3,
  },
  segmentBtn: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  segmentBtnActive: {
    backgroundColor: '#FFFFFF',
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#64748B',
  },
  segmentTextActive: {
    color: '#0F172A',
  },
  summaryCard: {
    flexDirection: 'row',
    backgroundColor: '#0F172A',
    borderRadius: 16,
    paddingVertical: 12,
    marginBottom: 12,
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
    fontSize: 11,
    fontWeight: '400',
    marginTop: 2,
  },
  divider: {
    width: 1,
    backgroundColor: '#334155',
  },
  chartCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 14,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 10,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 9,
    height: 9,
    borderRadius: 999,
  },
  legendText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#475569',
  },
  maxLabel: {
    marginLeft: 'auto',
    fontSize: 11,
    color: '#94A3B8',
  },
  barsArea: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    height: 120,
    gap: 3,
  },
  barCol: {
    flex: 1,
    height: '100%',
    alignItems: 'center',
  },
  barTrack: {
    flex: 1,
    width: '100%',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  barStack: {
    width: '80%',
    maxWidth: 24,
    borderRadius: 4,
    overflow: 'hidden',
  },
  barSelected: {
    borderWidth: 2,
    borderColor: '#0F172A',
  },
  barLabel: {
    fontSize: 10,
    color: '#64748B',
    marginTop: 4,
    height: 14,
  },
  chartHint: {
    fontSize: 11,
    color: '#94A3B8',
    marginTop: 6,
    textAlign: 'center',
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#0F172A',
    letterSpacing: -0.2,
    marginBottom: 8,
  },
  statsGrid: {
    gap: 8,
    marginBottom: 8,
  },
  statRow: {
    flexDirection: 'row',
    gap: 8,
  },
  statTile: {
    flex: 1,
    minWidth: 0,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  statLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748B',
  },
  statValue: {
    fontSize: 20,
    fontWeight: '700',
    color: '#0F172A',
    fontVariant: ['tabular-nums'],
    marginTop: 3,
  },
  statSub: {
    fontSize: 11,
    color: '#94A3B8',
    marginTop: 2,
  },
  volumeCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 14,
  },
  volumeHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  volumeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  volumePill: {
    flex: 1,
    textAlign: 'center',
    backgroundColor: '#F1F5F9',
    color: '#0F172A',
    fontSize: 12,
    fontWeight: '600',
    paddingVertical: 6,
    borderRadius: 10,
    fontVariant: ['tabular-nums'],
  },
  selectedHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  clearText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0284C7',
  },
  emptyText: {
    color: '#94A3B8',
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: 16,
  },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  entryTime: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    fontVariant: ['tabular-nums'],
    width: 50,
  },
  entryPeriod: {
    fontSize: 11,
    fontWeight: '700',
  },
  dayText: {
    color: '#0369A1',
  },
  nightText: {
    color: '#1E293B',
  },
  entryMeta: {
    fontSize: 12,
    color: '#475569',
    textTransform: 'capitalize',
  },
  entryUrgent: {
    fontSize: 11,
    fontWeight: '700',
    color: '#DC2626',
  },
});