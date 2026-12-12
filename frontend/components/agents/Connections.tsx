import React, { useEffect, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { agentsApi, type Connection, type Page, type Permissions, type Proposal } from '../../services/agents';
import { displayTime, instant } from '../../services/agentTime';
import { formatDistanceKm, formatDurationHms } from '../../services/walkLocationTracker';
import { Action, ProposalSwitches, styles } from './Controls';

export function ConnectionCard({ connection: c, disabled, reads, proposals, change }: {
  connection: Connection;
  disabled: boolean;
  reads: boolean;
  proposals: boolean;
  change: (id: string, permission?: Partial<Permissions>) => void;
}) {
  const expired = instant(c.expires_at) <= Date.now();
  const active = !expired && !c.revoked_at;
  function confirm(message: string, label: string, permission?: Partial<Permissions>) {
    Alert.alert(`${label} for ${c.name}?`, message, [
      { text: 'Cancel', style: 'cancel' },
      { text: label, style: 'destructive', onPress: () => change(c.id, permission) },
    ]);
  }
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>{c.name} · {c.time_zone}</Text>
      <Text style={styles.body}>
        {c.revoked_at ? `Disconnected ${displayTime(c.revoked_at)}`
          : `${expired ? 'Expired' : 'Expires'} ${displayTime(c.expires_at)}`}
      </Text>
      <Text style={styles.note}>
        {c.last_used_at ? `Last successful use: ${displayTime(c.last_used_at)}`
          : active ? 'Waiting for first request' : 'No successful requests'}
      </Text>
      {active && (
        <>
          <Text style={styles.body}>{reads ? 'Read access' : 'Read access paused'} · {c.pending_count} pending</Text>
          <ProposalSwitches
            value={c} disabled={disabled || !proposals}
            onChange={(key, value) => {
              const permission = { [key]: value };
              if (value || !c.pending_count) change(c.id, permission);
              else confirm(`This cancels pending ${key === 'propose_runs' ? 'run' : 'walk'} proposals.`, 'Turn off', permission);
            }}
          />
          <Action label="Disconnect" destructive disabled={disabled} onPress={() => confirm(
            'This stops access and cancels pending proposals. Saved activities stay in your journal. The provider may keep past answers.',
            'Disconnect',
          )} />
        </>
      )}
    </View>
  );
}

export function PagedList<T>({ first, load, render, empty }: {
  first?: Page<T>;
  load: (cursor?: string) => Promise<Page<T>>;
  render: (item: T, index: number) => React.ReactNode;
  empty: string;
}) {
  const [page, setPage] = useState(first);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [cursor, setCursor] = useState<string>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (first && !cursor) return;
    let current = true;
    setLoading(true);
    setFailed(false);
    load(cursor).then(result => {
      if (current) setPage(prev => ({
        ...result, items: [...(cursor && prev ? prev.items : []), ...result.items],
      }));
    }).catch(() => {
      if (current) setFailed(true);
    }).finally(() => {
      if (current) setLoading(false);
    });
    return () => { current = false; };
  }, [cursor, first, load, retry]);

  return (
    <>
      {page?.items.map(render)}
      {page?.items.length === 0 && <Text style={styles.note}>{empty}</Text>}
      {loading ? <Text style={styles.note}>Loading…</Text>
        : failed ? <Action label="Could not load. Retry" onPress={() => setRetry(n => n + 1)} />
        : page?.next_cursor && <Action label="Load more" onPress={() => setCursor(page.next_cursor!)} />}
    </>
  );
}

const recent = (cursor?: string) => agentsApi.proposals('recent', cursor);

export function AgentHistory({ open, revision }: { open: (item: Proposal) => void; revision: number }) {
  const [tab, setTab] = useState<'recent' | 'events'>('recent');
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Action label="Recent decisions" selected={tab === 'recent'} onPress={() => setTab('recent')} />
        <Action label="Access history" selected={tab === 'events'} onPress={() => setTab('events')} />
      </View>
      {tab === 'recent' ? (
        <PagedList key={`recent:${revision}`} load={recent} empty="No recent decisions." render={p => (
          <View key={p.proposal_id}>
            <Text style={styles.title}>{p.connection_name} · {p.kind} · {p.status}</Text>
            <Text style={styles.note}>{p.date} · {formatDistanceKm(p.distance_km)} · {formatDurationHms(p.duration_seconds)}</Text>
            {p.status === 'approved' && p.activity_id != null && (
              <Action label={`Open saved ${p.kind}`} onPress={() => open(p)} />
            )}
          </View>
        )} />
      ) : (
        <PagedList key={`events:${revision}`} load={agentsApi.events} empty="No recent requests." render={(event, index) => (
          <View key={index}>
            <Text style={styles.title}>{event.connection_name} · {event.operation}</Text>
            <Text style={styles.note}>{event.outcome} · {displayTime(event.created_at)}</Text>
          </View>
        )} />
      )}
    </View>
  );
}
