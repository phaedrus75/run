import React, { useMemo, useState } from 'react';
import { Switch, Text, TextInput, View } from 'react-native';
import { agentsApi, type Approval, type Corrections, type Preview, type Proposal } from '../../services/agents';
import { displayTime, instant, startOptions } from '../../services/agentTime';
import { formatDistanceKm, formatDurationHms } from '../../services/walkLocationTracker';
import { colors } from '../../theme/colors';
import { Action, styles } from './Controls';

interface Props {
  proposal: Proposal;
  miles: boolean;
  disabled: boolean;
  canApprove: boolean;
  onDecision: (proposal: Proposal, approval?: Approval) => void;
  onError: (error: unknown) => void;
}

function formatMiles(km: number) {
  return `${(km / 1.609344).toFixed(2)} mi`;
}

function Projection({ preview, zone, distance }: {
  preview: Preview;
  zone: string;
  distance: (km: number) => string;
}) {
  const { duplicates, journey } = preview;
  return (
    <>
      {duplicates.map((match, index) => (
        <View key={index}>
          <Text style={styles.warning}>
            {match.pending ? 'Similar pending proposal' : match.exact ? 'Already saved' : 'Possible duplicate'}
          </Text>
          <Text style={styles.body}>
            {match.kind} · {distance(match.distance_km)} · {formatDurationHms(match.duration_seconds)}
          </Text>
          <Text style={styles.note}>{displayTime(match.started_at, zone)}</Text>
        </View>
      ))}
      {journey ? (
        <>
          <Text style={styles.title}>{journey.tier} journey</Text>
          <Text style={styles.body}>
            {distance(journey.covered_km)} now. After approval: {distance(journey.projected_km)} of {distance(journey.target_km)}.
          </Text>
          {journey.would_complete && <Text style={styles.warning}>Approving this activity will complete the journey.</Text>}
        </>
      ) : <Text style={styles.note}>This activity won’t count toward a journey.</Text>}
    </>
  );
}

export function ProposalCard({ proposal: p, miles, disabled, canApprove, onDecision, onError }: Props) {
  const distance = miles ? formatMiles : formatDistanceKm;
  const [clock, setClock] = useState('');
  const [offsetChoice, setOffsetChoice] = useState('');
  const [category, setCategory] = useState('');
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{ proposal: Proposal; preview: Preview; fields: Corrections } | null>(null);
  const [distinct, setDistinct] = useState(false);
  const options = useMemo(() => startOptions(p.date, clock, p.time_zone), [clock, p.date, p.time_zone]);
  const start = p.started_at || (options.length === 1 ? options[0] : offsetChoice);
  // Keep the runner's input across refreshes, but never reuse a stale preview.
  const review = checked?.proposal === p ? checked : null;
  const preview = review?.preview;
  const finish = preview?.finished_at ?? (start && instant(start) + p.duration_seconds * 1000);
  const exact = preview?.duplicates.some(d => d.exact && !d.pending);
  const similar = preview?.duplicates.some(d => !d.pending && !d.exact);
  const expired = instant(p.expires_at) <= Date.now();
  const locked = disabled || checking || expired;
  const ready = !!start && !!(p.category || category);

  function reset() {
    setChecked(null);
    setDistinct(false);
  }

  async function check() {
    if (locked || !ready || !canApprove) return;
    const fields: Corrections = {};
    if (!p.started_at) fields.started_at = start;
    if (!p.category) fields.category = category;
    reset();
    setChecking(true);
    try {
      const result = await agentsApi.preview(p.proposal_id, fields);
      setChecked({ proposal: p, preview: result, fields });
    } catch (error) {
      onError(error);
    } finally {
      setChecking(false);
    }
  }

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>{p.connection_name} · Proposed {p.kind}</Text>
      <Text style={styles.section}>{distance(p.distance_km)} · {formatDurationHms(p.duration_seconds)}</Text>
      <Text style={styles.body}>{p.date} · {p.time_zone}</Text>
      {!p.started_at && (
        <>
          <Text style={styles.title}>Start time required</Text>
          <TextInput
            accessibilityLabel="Start time, 24-hour clock"
            placeholder="HH:MM (24-hour)" style={styles.input} keyboardType="number-pad"
            value={clock} editable={!locked && canApprove}
            onChangeText={text => {
              const digits = text.replace(/\D/g, '').slice(0, 4);
              setClock(digits.length <= 2 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`);
              setOffsetChoice('');
              reset();
            }}
          />
          {clock.length === 5 && !options.length && (
            <Text style={styles.warning}>That time doesn’t exist on this date in {p.time_zone}.</Text>
          )}
          {options.length > 1 && (
            <>
              <Text style={styles.body}>This time occurs twice. Choose the offset.</Text>
              {options.map(value => (
                <Action key={value} label={`${clock} UTC${value.slice(-6)}`} disabled={locked || !canApprove}
                  selected={offsetChoice === value} onPress={() => { setOffsetChoice(value); reset(); }} />
              ))}
            </>
          )}
        </>
      )}
      {!!start && !!finish && (
        <>
          <Text style={styles.body}>Start: {displayTime(preview?.started_at ?? start, p.time_zone)}</Text>
          <Text style={styles.body}>Finish: {displayTime(finish, p.time_zone)}</Text>
        </>
      )}
      {p.category ? <Text style={styles.body}>Category: {p.category}</Text> : (
        <>
          <Text style={styles.title}>Category required</Text>
          <View style={styles.row}>
            {(p.kind === 'walk' ? ['outdoor', 'indoor', 'treadmill'] : ['outdoor', 'treadmill']).map(value => (
              <Action key={value} label={value} selected={category === value} disabled={locked || !canApprove}
                onPress={() => { setCategory(value); reset(); }} />
            ))}
          </View>
        </>
      )}
      <Text style={styles.note}>Expires {displayTime(p.expires_at, p.time_zone)}</Text>
      <Text style={styles.note}>If the date, activity type, distance or duration is wrong, reject this proposal and ask for a corrected one.</Text>
      {preview && <Projection preview={preview} zone={p.time_zone} distance={distance} />}
      {exact ? (
        <Text style={styles.warning}>An exact match cannot be saved again.</Text>
      ) : similar && (
        <View style={styles.row}>
          <Text style={[styles.body, styles.flex]}>These are different outings</Text>
          <Switch accessibilityLabel="These are different outings" value={distinct}
            onValueChange={setDistinct} disabled={locked} trackColor={{ true: colors.secondaryDark }} />
        </View>
      )}
      <Text style={styles.title}>Private. Not shared with Circles or Neighbourhood.</Text>
      {expired ? <Text style={styles.warning}>Expired. Pull to refresh.</Text>
        : !canApprove ? <Text style={styles.note}>Approvals are paused. You can still reject this proposal.</Text>
        : review ? (
          <Action primary label="Approve and save" disabled={locked || !ready || exact || (similar && !distinct)}
            onPress={() => onDecision(p, { fields: review.fields, version: review.preview.preview_version, distinct })} />
        ) : (
          <Action primary label={checking ? 'Checking…' : 'Preview activity'} disabled={locked || !ready} onPress={check} />
        )}
      <Action label="Reject" destructive disabled={locked} onPress={() => onDecision(p)} />
    </View>
  );
}
