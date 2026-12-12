import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from '@react-navigation/native';
import { journalReaders } from '../services/healthBridge';
import {
  journalPreferenceKey, journalWindow, selectedReader,
  type JournalChoices, type Metric, type Reading,
} from '../services/journalHealth';

type Settings = {
  choices: JournalChoices;
  day: number;
  active: boolean;
  ready: boolean;
  error: boolean;
  pending?: Metric;
  toggle: (metric: Metric, enabled: boolean) => Promise<void>;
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
    const reader = journalReaders[metric];
    if (!ready || saving.current || !reader) return;
    saving.current = true;
    setPending(metric);
    try {
      if (enabled && (!reader.available() || !await reader.requestAccess())) {
        throw new Error('Unable to request access');
      }
      const next = { ...choices };
      if (enabled) next[metric] = reader.providerId;
      else delete next[metric];
      await AsyncStorage.setItem(key, JSON.stringify(next));
      setChoices(next);
    } finally {
      saving.current = false;
      setPending(undefined);
    }
  }

  return (
    <JournalHealth.Provider value={{
      ...calendar, choices, ready, error, pending, toggle, reload: () => setAttempt(n => n + 1),
    }}>
      {children}
    </JournalHealth.Provider>
  );
}

type Result<K extends Metric> = {
  reading?: Reading<K> | null;
  failed?: boolean;
  loading?: boolean;
};

/** Read only while this surface is visible. Never log or persist results. */
export function useJournalReading<K extends Metric>(
  metric: K, anchorMs?: number, refresh = 0,
): Result<K> {
  const settings = useJournalSettings();
  const reader = settings?.active ? selectedReader(journalReaders, settings.choices, metric) : undefined;
  const day = settings?.day;
  const [result, setResult] = useState<Result<K> & { anchor?: number; day?: number }>({});

  useFocusEffect(useCallback(() => {
    if (!reader) return;
    let current = true;
    const read = async () => {
      setResult({ day, anchor: anchorMs, loading: true });
      try {
        const window = journalWindow(metric, new Date(anchorMs ?? Date.now()));
        const reading = reader.available() ? await reader.read(window) : null;
        if (current) setResult({ day, anchor: anchorMs, reading });
      } catch {
        if (current) setResult({ day, anchor: anchorMs, failed: true });
      }
    };
    void read();
    return () => { current = false; setResult({}); };
  }, [metric, reader, anchorMs, refresh, day]));

  return reader && result.day === day && result.anchor === anchorMs ? result : {};
}
