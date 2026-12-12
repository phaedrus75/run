import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { Action, Disclosure, Guide, ProposalSwitches, styles } from '../components/agents/Controls';
import { useAgents } from '../contexts/AgentsContext';
import { AgentError, agentsApi, museSetupRequest, type Setup } from '../services/agents';
import { displayTime, instant, validZone } from '../services/agentTime';

const readOnly = { propose_runs: false, propose_walks: false };

function SetupDetails({ setup, done }: { setup: Setup; done: () => void }) {
  const { list } = useAgents();
  const connection = list?.items.find(c => c.id === setup.connection.id) ?? setup.connection;
  const [copied, setCopied] = useState('');
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') setRevealed(false);
    });
    return () => subscription.remove();
  }, []);

  async function copy(label: string, value: string) {
    try {
      await Clipboard.setStringAsync(value);
      setCopied(label);
    } catch {
      Alert.alert('Could not copy', 'Try the copy button again.');
    }
  }
  if (connection.revoked_at || instant(connection.expires_at) <= Date.now()) {
    return (
      <View style={styles.card}>
        <Text style={styles.body}>This connection is no longer active.</Text>
        <Action label="Done" onPress={done} />
      </View>
    );
  }
  return (
    <>
      <Text style={styles.section}>{setup.connection.name}</Text>
      <Text style={styles.body}>Save the credential in your client’s secure connection settings now. ZenRun won’t show it again. If you lose it, disconnect and create a new connection.</Text>
      <Text style={styles.note}>Copied values go to the system clipboard. Copy something else after setup. Never share the credential in a conversation.</Text>
      <View style={styles.card}>
        <Text style={styles.title}>Try with Muse</Text>
        <Text style={styles.body}>If your version supports custom connectors, send this setup request first. It contains the public connector link and no credential or journal data.</Text>
        <Action label={copied === 'Muse request' ? 'Copied setup request' : 'Copy setup request for Muse'}
          onPress={() => copy('Muse request', museSetupRequest(setup.openapi_url))} />
      </View>
      {[
        ['Service address', setup.service_url],
        ['Connector description', setup.openapi_url],
        ['One-time credential', setup.credential],
      ].map(([label, value]) => {
        const secret = label === 'One-time credential';
        return (
          <View key={label} style={styles.card}>
            <Text style={styles.title}>{label}</Text>
            <Text style={styles.body}>{secret && !revealed ? '••••••••••••' : value}</Text>
            {secret && <Action label={revealed ? 'Hide credential' : 'Reveal credential'} onPress={() => setRevealed(!revealed)} />}
            <Action label={`${copied === label ? 'Copied' : 'Copy'} ${label.toLowerCase()}`} onPress={() => copy(label, value)} />
          </View>
        );
      })}
      <Text style={styles.title}>
        {connection.last_used_at ? `Last successful use: ${displayTime(connection.last_used_at)}` : 'Waiting for first request'}
      </Text>
      <Text style={styles.note}>Expires {displayTime(connection.expires_at)}</Text>
      <Guide expanded />
      <Action primary label="Done" onPress={done} />
    </>
  );
}

export function AgentSetupScreen({ navigation }: { navigation: { goBack: () => void } }) {
  const { list, refresh, refreshing, stale } = useAgents();
  const [name, setName] = useState('');
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [permissions, setPermissions] = useState(readOnly);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<'created' | 'uncertain'>();
  const creating = useRef(false);
  const focused = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const proposals = !!list?.proposals_enabled;
  const zoneValid = validZone(zone.trim());
  const disabled = stale || refreshing || busy || !list?.reads_enabled;

  useFocusEffect(useCallback(() => {
    focused.current = true;
    void refresh();
    return () => {
      focused.current = false;
      setSetup(null);
    };
  }, [refresh]));

  async function create() {
    if (disabled || creating.current || !name.trim() || !zoneValid) return;
    creating.current = true;
    setBusy(true);
    try {
      const details = await agentsApi.create({
        name: name.trim(), time_zone: zone.trim(), ...(proposals ? permissions : readOnly),
      });
      if (focused.current) setSetup(details);
      setOutcome('created');
      scroll.current?.scrollTo({ y: 0, animated: false });
      void refresh();
    } catch (error) {
      if (!(error instanceof AgentError) || !error.status || error.status === 408 || error.status >= 500) {
        setOutcome('uncertain');
        void refresh();
      } else {
        Alert.alert('Could not connect', error.message);
      }
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  return (
    <ScrollView
      ref={scroll} style={styles.screen} contentContainerStyle={styles.content}
      automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
    >
      {setup ? (
        <SetupDetails setup={setup} done={() => { setSetup(null); navigation.goBack(); }} />
      ) : outcome ? (
        <View style={styles.card}>
          <Text style={styles.body}>
            {outcome === 'created' ? 'The connection was created.' : 'The connection may have been created.'}
            {' '}Check your connections and disconnect any entry without a saved credential before trying again.
          </Text>
          <Action label="Check connections" onPress={() => navigation.goBack()} />
        </View>
      ) : (
        <>
          <Disclosure importsIncluded={list?.imports_included} />
          <View style={styles.card}>
            <Text style={styles.title}>Connection name</Text>
            <TextInput
              style={styles.input} accessibilityLabel="Connection name" placeholder="Muse"
              value={name} editable={!busy} onChangeText={setName} autoCorrect={false} maxLength={60}
            />
            <Text style={styles.title}>Time zone</Text>
            <TextInput
              style={styles.input} accessibilityLabel="Time zone" autoCapitalize="none"
              value={zone} editable={!busy} onChangeText={setZone} autoCorrect={false}
            />
            <Text style={zoneValid ? styles.note : styles.warning}>Use a named zone like Europe/London for dates and week boundaries.</Text>
            {proposals ? (
              <>
                <Text style={styles.title}>Optional permissions</Text>
                <ProposalSwitches
                  value={permissions} disabled={disabled}
                  onChange={(key, value) => setPermissions(p => ({ ...p, [key]: value }))}
                />
              </>
            ) : <Text style={styles.note}>Only read access is available.</Text>}
            {stale ? <Text style={styles.warning}>Pull to refresh before connecting.</Text>
              : !list?.reads_enabled && <Text style={styles.warning}>New connections are paused.</Text>}
            {busy && <Text style={styles.note}>Stay here to receive your one-time credential.</Text>}
            <Action primary label={busy ? 'Connecting…' : 'Allow access and connect'} disabled={disabled || !name.trim() || !zoneValid} onPress={create} />
          </View>
          <Guide />
        </>
      )}
    </ScrollView>
  );
}
