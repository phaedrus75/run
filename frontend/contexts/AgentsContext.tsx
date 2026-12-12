import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { AgentError, agentsApi, type ConnectionList } from '../services/agents';

interface AgentState {
  list: ConnectionList | null;
  revision: number;
  visible: boolean;
  refreshing: boolean;
  stale: boolean;
  refresh: () => Promise<void>;
  activityRevision: number;
  activitySaved: () => void;
}

const AgentsContext = createContext<AgentState>({
  list: null, revision: 0, visible: false, refreshing: false, stale: true,
  refresh: async () => {}, activityRevision: 0, activitySaved: () => {},
});
export const useAgents = () => useContext(AgentsContext);

// Mounted inside the signed-in, account-keyed iOS journal. No disk cache.
export function AgentsProvider({ children }: { children: React.ReactNode }) {
  const [snapshot, setSnapshot] = useState<{ list: ConnectionList; revision: number } | null>(null);
  const list = snapshot?.list ?? null;
  const [refreshing, setRefreshing] = useState(false);
  const [stale, setStale] = useState(true);
  const [activityRevision, setRevision] = useState(0);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setRefreshing(true);
    try {
      const data = await agentsApi.list();
      if (current !== generation.current) return;
      setSnapshot({ list: data, revision: current });
      setStale(false);
    } catch (error) {
      if (current !== generation.current) return;
      if (error instanceof AgentError && [401, 403, 404].includes(error.status)) setSnapshot(null);
      setStale(true);
    } finally {
      if (current === generation.current) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
      else {
        generation.current++;
        setRefreshing(false);
        setStale(true);
      }
    });
    return () => subscription.remove();
  }, [refresh]);

  const visible = !!list && (list.reads_enabled || list.items.length > 0);
  return (
    <AgentsContext.Provider value={{
      list, revision: snapshot?.revision ?? 0, visible, stale, refreshing, refresh, activityRevision,
      activitySaved: () => setRevision(n => n + 1),
    }}>
      {children}
    </AgentsContext.Provider>
  );
}
