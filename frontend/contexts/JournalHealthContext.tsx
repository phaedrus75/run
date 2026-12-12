import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useIsFocused } from '@react-navigation/native';
import { journalReaders } from '../services/healthBridge';
import { OuraError } from '../services/oura';
import {
  journalPreferenceKey, journalWindow, selectedReader,
  type JournalChoices, type JournalReaders, type Metric, type Reading,
} from '../services/journalHealth';

type Settings = {
  account: number;
  readers: JournalReaders;
  choices: JournalChoices;
  day: number;
  active: boolean;
  ready: boolean;
  error: boolean;
  pending?: Metric;
  toggle: (metric: Metric, enabled: boolean) => Promise<boolean>;
  reload: () => void;
};

const JournalHealth = createContext<Settings | null>(null);
export const useJournalSettings = () => useContext(JournalHealth);

// Keep all visible readings and the weekend reflection on the same local day.
function useJournalDay() {
  const [day, setDay] = useState(() => new Date().setHours(0, 0, 0, 0));
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      const foreground = AppState.currentState === 'active';
      setActive(foreground);
      if (!foreground) return;
      const now = new Date();
      setDay(new Date(now).setHours(0, 0, 0, 0));
      timer = setTimeout(update, new Date(now).setHours(24, 0, 0, 0) - +now);
    };
    const sub = AppState.addEventListener('change', update);
    update();
    return () => { sub.remove(); clearTimeout(timer); };
  }, []);
  return { day, active };
}

// The parent keys this provider by account. Persist only the selected provider
// IDs. A new provider never inherits consent given to Apple Health.
export function JournalHealthProvider({ account, children }: {
  account: number;
  children: React.ReactNode;
}) {
  const key = journalPreferenceKey(account);
  const readers = useMemo(() => journalReaders(account), [account]);
  const calendar = useJournalDay();
  const [choices, setChoices] = useState<JournalChoices>({});
  const saving = useRef(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState<Metric>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(key).then(raw => {
      if (!active) return;
      const saved = raw ? JSON.parse(raw) : {};
      setChoices(saved && typeof saved === 'object' ? saved : {});
      setReady(true);
      setError(false);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [key, attempt]);

  async function toggle(metric: Metric, enabled: boolean) {
    const reader = readers[metric];
    if (!ready || saving.current || !reader) return false;
    saving.current = true;
    setPending(metric);
    try {
      if (enabled && (!reader.available() || !await reader.requestAccess())) {
        if (reader.disconnect) return false; // Cancelled in the provider's consent screen.
        throw new Error('Unable to request access');
      }
      const next = { ...choices };
      if (enabled) next[metric] = reader.providerId;
      else delete next[metric];
      // Keep the disconnect control reachable if Keychain deletion fails.
      const revoked = !enabled && reader.disconnect ? await reader.disconnect() : true;
      try {
        await AsyncStorage.setItem(key, JSON.stringify(next));
      } catch (error) {
        if (enabled && reader.disconnect) await reader.disconnect();
        throw error;
      }
      setChoices(next);
      return revoked;
    } finally {
      saving.current = false;
      setPending(undefined);
    }
  }

  return (
    <JournalHealth.Provider value={{
      ...calendar, account, readers, choices, ready, error, pending, toggle, reload: () => setAttempt(n => n + 1),
    }}>
      {children}
    </JournalHealth.Provider>
  );
}

type Result<K extends Metric> = {
  reading?: Reading<K> | null;
  failed?: boolean;
  reason?: OuraError['reason'];
  loading?: boolean;
};

/** Read only while this surface is visible. Never log or persist results. */
export function useJournalReading<K extends Metric>(
  metric: K, anchorMs?: number, refresh = 0, surface: 'screen' | 'startSheet' = 'screen',
): Result<K> {
  const settings = useJournalSettings();
  // The + button belongs to a placeholder tab that never receives focus.
  // Its reading component is mounted only while the start sheet is visible.
  const focused = useIsFocused();
  const reader = (focused || surface === 'startSheet') && settings?.active && settings.pending !== metric
    ? selectedReader(settings.readers, settings.choices, metric) : undefined;
  const day = settings?.day;
  const [result, setResult] = useState<Result<K> & { anchor?: number; day?: number }>({});

  useEffect(() => {
    if (!reader) return;
    let current = true;
    const read = async () => {
      setResult({ day, anchor: anchorMs, loading: true });
      try {
        const window = journalWindow(metric, new Date(anchorMs ?? Date.now()));
        const reading = reader.available() ? await reader.read(window) : null;
        if (current) setResult({ day, anchor: anchorMs, reading });
      } catch (error) {
        if (current) setResult({ day, anchor: anchorMs, failed: true,
          reason: error instanceof OuraError ? error.reason : undefined });
      }
    };
    void read();
    return () => { current = false; setResult({}); };
  }, [metric, reader, anchorMs, refresh, day]);

  if (!reader) return {};
  return result.day === day && result.anchor === anchorMs ? result : { loading: true };
}
