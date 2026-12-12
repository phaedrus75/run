import React, { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { colors, radius, spacing, typography } from '../../theme/colors';
import type { Permissions } from '../../services/agents';

export function Action({ label, onPress, disabled, primary, destructive, selected }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  destructive?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button, (primary || selected) && styles.primary,
        (disabled || pressed) && styles.dim,
      ]}
    >
      <Text style={[styles.title, destructive && styles.warning, (primary || selected) && styles.onPrimary]}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ProposalSwitches({ value, disabled, onChange }: {
  value: Permissions;
  disabled: boolean;
  onChange: (key: keyof Permissions, enabled: boolean) => void;
}) {
  return (
    <>
      {(['propose_runs', 'propose_walks'] as const).map(key => {
        const label = key === 'propose_runs' ? 'Propose runs' : 'Propose walks';
        return (
          <View key={key} style={styles.row}>
            <Text style={[styles.body, styles.flex]}>{label}</Text>
            <Switch
              accessibilityLabel={label}
              value={value[key]}
              disabled={disabled}
              trackColor={{ true: colors.secondaryDark }}
              onValueChange={enabled => onChange(key, enabled)}
            />
          </View>
        );
      })}
    </>
  );
}

export function Disclosure({ importsIncluded }: { importsIncluded?: boolean }) {
  return (
    <View style={styles.card}>
      <Text style={styles.title}>What an agent can read</Text>
      <Text style={styles.body}>You share weekly totals, recent runs and walks (including private ones), active journey progress and available milestones.</Text>
      <Text style={styles.body}>{importsIncluded === false
        ? 'Imported workouts stay private. Totals and journey distances may differ from your journal. ZenRun withholds milestones if your journal includes imports.'
        : 'Summaries may include imported workouts.'}</Text>
      <Text style={styles.body}>Agents cannot read routes, precise times, raw Health records, Oura sleep or readiness, notes, photos, Guide chats or other people’s data.</Text>
      <Text style={styles.note}>Only you can approve a proposal in ZenRun. The provider may keep past answers after you disconnect.</Text>
    </View>
  );
}

export function Guide({ expanded = false }: { expanded?: boolean }) {
  const [open, setOpen] = useState(expanded);
  return (
    <View style={styles.card}>
      <Action label={open ? 'Hide setup guide' : 'Setup guide'} onPress={() => setOpen(!open)} />
      {open && (
        <>
          <Text style={styles.title}>Muse example · compatibility unverified</Text>
          <Text style={styles.body}>After you create a connection, copy the Muse setup request into Muse. For other clients, import the connector description link in connection settings.</Text>
          <Text style={styles.body}>Check that the service address matches the one in ZenRun. Use only the secure bearer token field for the credential. If the client doesn’t offer one, disconnect in ZenRun. Never put a credential in a conversation.</Text>
          <Text style={styles.title}>Test connection</Text>
          <Text style={styles.body}>Ask “How far have I run and walked this week?” Return here and refresh to check the last successful request. You can also ask how far you are into your current journey.</Text>
          <Text style={styles.note}>To stop access, choose Disconnect in Connected agents and remove the connector from the client. ZenRun keeps 30 days of access history. Pending proposals expire after 48 hours or sooner if access ends. ZenRun removes unapproved activity details 30 days after a decision or expiry.</Text>
        </>
      )}
    </View>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xxl },
  card: { gap: spacing.sm, borderRadius: radius.lg, padding: spacing.md, backgroundColor: colors.surface },
  section: { color: colors.text, fontSize: typography.sizes.lg, fontWeight: '600' },
  title: { color: colors.text, fontSize: typography.sizes.md, fontWeight: '600' },
  body: { color: colors.text, fontSize: typography.sizes.md },
  note: { color: colors.textSecondary, fontSize: typography.sizes.sm },
  warning: { color: colors.primaryDark, fontWeight: '600', fontSize: typography.sizes.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  flex: { flex: 1 },
  input: {
    borderWidth: 1, borderColor: colors.border, padding: spacing.sm,
    minHeight: 44, borderRadius: radius.sm, fontSize: typography.sizes.md, color: colors.text,
  },
  button: {
    minHeight: 44, justifyContent: 'center', alignItems: 'center',
    paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderRadius: radius.md, backgroundColor: colors.surfaceAlt,
  },
  primary: { backgroundColor: colors.primaryDark },
  onPrimary: { color: colors.textOnPrimary },
  dim: { opacity: 0.5 },
});
