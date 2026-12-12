import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { Action, Disclosure, Guide, styles } from '../components/agents/Controls';
import { AgentHistory, ConnectionCard, PagedList } from '../components/agents/Connections';
import { ProposalCard } from '../components/agents/ProposalCard';
import { useAgents } from '../contexts/AgentsContext';
import { AgentError, agentsApi, decideProposal, type Approval, type Permissions, type Proposal } from '../services/agents';
import { instant } from '../services/agentTime';

async function getPending() {
  const items: Proposal[] = [];
  let cursor: string | undefined;
  do {
    const page = await agentsApi.proposals('pending', cursor);
    items.push(...page.items);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return items.sort((a, b) => instant(a.created_at) - instant(b.created_at));
}

interface Navigation {
  navigate: (name: string, params?: object) => void;
  isFocused: () => boolean;
}

export function ConnectedAgentsScreen({ navigation }: { navigation: Navigation }) {
  const { list, revision, visible, refresh, refreshing, stale, activitySaved } = useAgents();
  const focused = useIsFocused();
  const [review, setReview] = useState<{ pending: Proposal[]; revision: number }>();
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState('');
  const inFlight = useRef(false);
  const [notice, setNotice] = useState('');
  const [miles, setMiles] = useState(false);
  const offline = failed || stale;
  const updating = refreshing || (!offline && !!list && revision !== review?.revision);
  const blocked = !focused || refreshing || stale || !!progress;
  const allowProposals = !!(list?.reads_enabled && list.proposals_enabled);
  const activeRevision = useRef(revision);
  activeRevision.current = offline || updating ? -1 : revision;

  useFocusEffect(useCallback(() => {
    void refresh();
  }, [refresh]));

  // A fresh list invalidates every preview, including a duplicate check made
  // before another device approved an activity or revoked a connection.
  useEffect(() => {
    if (!focused || !list || refreshing || stale) return;
    let current = true;
    const requests = list.pending_count ? getPending() : Promise.resolve([]);
    requests.then(pending => {
      if (!current) return;
      setReview({ pending, revision });
      setFailed(false);
    }).catch(() => {
      if (current) setFailed(true);
    });
    return () => { current = false; };
  }, [list, revision, focused, refreshing, stale]);

  function open(p: Proposal) {
    if (p.activity_id == null || !navigation.isFocused() || AppState.currentState !== 'active') return;
    navigation.navigate('Activity', p.kind === 'run'
      ? { screen: 'ActivityHome', params: { segment: 'runs', focusRunId: p.activity_id } }
      : { screen: 'WalkDetail', initial: false, params: { walkId: p.activity_id } });
  }

  function handleFailure(error: unknown) {
    if (!(error instanceof AgentError) || !error.status || error.status === 408 || error.status >= 500) {
      setFailed(true);
      return;
    }
    Alert.alert('Could not complete request', error.message);
    if ([401, 403, 404, 409].includes(error.status)) void refresh();
  }

  async function mutate(message: string, operation: () => Promise<void>) {
    if (inFlight.current || blocked || AppState.currentState !== 'active') return;
    inFlight.current = true;
    setProgress(message);
    setNotice('');
    try {
      await operation();
    } catch (error) {
      handleFailure(error);
    } finally {
      inFlight.current = false;
      setProgress('');
    }
  }

  function change(id: string, permission?: Partial<Permissions>) {
    void mutate('Updating connection…', async () => {
      try {
        if (permission) await agentsApi.update(id, permission);
        else await agentsApi.disconnect(id);
      } finally {
        await refresh();
      }
    });
  }

  function decide(p: Proposal, approval?: Approval) {
    const id = p.proposal_id;
    if (offline || updating) return;
    if ((approval && !allowProposals) || instant(p.expires_at) <= Date.now()) {
      void refresh();
      return;
    }
    void mutate(approval ? 'Checking and saving…' : 'Checking and rejecting…', async () => {
      const result = await decideProposal(id, approval, () =>
        navigation.isFocused() && AppState.currentState === 'active' && activeRevision.current === revision);
      setNotice(result.status === 'pending'
        ? 'This proposal is still pending. Review it again before retrying.'
        : `${p.connection_name} · ${p.kind} ${result.status}.`);
      void refresh();
      if (result.status === 'approved') {
        activitySaved();
        open(result);
      }
    });
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}
      automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={updating} enabled={!progress} onRefresh={refresh} />}>
      {offline && !updating && (
        <View style={styles.card}>
          <Text style={styles.warning}>{list ? 'Showing the last known status. Refresh before making a decision.' : 'Connected agents are unavailable.'}</Text>
          <Action label="Refresh" disabled={!!progress} onPress={refresh} />
        </View>
      )}
      {!!progress && <Text accessibilityLiveRegion="polite" style={styles.title}>{progress}</Text>}
      {!!notice && <Text style={styles.body}>{notice}</Text>}
      {!visible && !offline && !updating && <Text style={styles.body}>Agent access is paused. Your journal is still available.</Text>}
      {visible && list && (
        <>
          {!allowProposals && (
            <Text style={styles.body}>{list.reads_enabled
              ? 'Proposals and approvals are paused. Read access is still available.'
              : 'Agent access is paused. You can still disconnect an agent.'}</Text>
          )}
          {!!review?.pending.length && (
            <>
              <View style={styles.row}>
                <Text accessibilityRole="header" style={[styles.section, styles.flex]}>Pending review · {review.pending.length}</Text>
                <Action label={miles ? 'Show km' : 'Show miles'} onPress={() => setMiles(!miles)} />
              </View>
              {review.pending.map(p => (
                <ProposalCard key={p.proposal_id} proposal={p} miles={miles}
                  disabled={blocked || updating || offline} canApprove={allowProposals}
                  onDecision={decide} onError={handleFailure} />
              ))}
            </>
          )}
          {list.items.length > 0 && (
            <>
              <Text accessibilityRole="header" style={styles.section}>Connections</Text>
              <PagedList key={revision} first={list} load={agentsApi.list} empty="No connections."
                render={c => <ConnectionCard key={c.id} connection={c} proposals={allowProposals}
                  reads={list.reads_enabled} disabled={blocked} change={change} />} />
            </>
          )}
          <Disclosure importsIncluded={list.imports_included} />
          {list.reads_enabled && (
            <Action label="Connect an agent" primary disabled={blocked} onPress={() => navigation.navigate('AgentSetup')} />
          )}
          <Guide />
          {focused && list.items.length > 0 && <AgentHistory revision={revision} open={open} />}
        </>
      )}
    </ScrollView>
  );
}
