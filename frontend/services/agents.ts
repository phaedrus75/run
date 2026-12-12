import { getToken } from './auth';
import { API_BASE_URL } from './config';

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface Permissions {
  propose_runs: boolean;
  propose_walks: boolean;
}

interface ConnectionSettings extends Permissions {
  name: string;
  time_zone: string;
}

export interface Connection extends ConnectionSettings {
  id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  pending_count: number;
}

export interface ConnectionList extends Page<Connection> {
  reads_enabled: boolean;
  proposals_enabled: boolean;
  imports_included?: boolean;
  pending_count: number;
}

export interface Setup {
  connection: Connection;
  credential: string;
  service_url: string;
  openapi_url: string;
}

// This text may go into a conversation. Only the public schema URL belongs here.
export function museSetupRequest(openapiUrl: string) {
  return [
    `Create a custom ZenRun connector from ${openapiUrl}.`,
    'Use the bearer token field in your secure credential store. Never ask for a token in chat.',
    'If you cannot use this API or store the token securely, stop and tell me.',
    'Test it by reporting my running and walking totals this week.',
    'Include coverage_note when present. Label partial totals as ZenRun-only and unavailable milestones as unknown.',
    'Only propose a run or walk when I ask. Leave unknown start times and categories blank.',
    'Reuse the same Idempotency-Key on retries. For pending requests say “Waiting for your approval in ZenRun.”',
  ].join(' ');
}

export interface Proposal {
  proposal_id: string;
  connection_name: string;
  kind: 'run' | 'walk';
  date: string;
  time_zone: string;
  distance_km: number;
  duration_seconds: number;
  started_at: string | null;
  category: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';
  created_at: string;
  expires_at: string;
  activity_id: number | null;
}

export type Corrections = { started_at?: string; category?: string };

export interface Approval {
  fields: Corrections;
  version: string;
  distinct: boolean;
}

export interface Preview {
  preview_version: string;
  started_at: string;
  finished_at: string;
  category: string;
  duplicates: Array<{
    kind: string;
    started_at: string;
    distance_km: number;
    duration_seconds: number;
    exact: boolean;
    pending: boolean;
  }>;
  journey: null | {
    tier: string;
    covered_km: number;
    projected_km: number;
    target_km: number;
    would_complete: boolean;
  };
}

export interface AgentEvent {
  connection_name: string;
  operation: string;
  outcome: string;
  created_at: string;
  proposal_id: string | null;
}

export class AgentError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Unlike apiFetch, these requests need the HTTP status, empty DELETE responses
// and bounded waits. Never log a setup response or use its credential here.
async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const token = await getToken();
  if (!token) throw new AgentError(401, 'login', 'Sign in again to manage connections.');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`${API_BASE_URL}/me/agents${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
      body: body && JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new AgentError(response.status, error?.code ?? 'unknown',
        typeof error?.detail === 'string' ? error.detail : 'Could not complete the request.');
    }
    if (method === 'DELETE') return undefined as T;
    return await response.json();
  } catch (error) {
    if (error instanceof AgentError) throw error;
    throw controller.signal.aborted
      ? new AgentError(0, 'timeout', 'The request timed out.')
      : new AgentError(0, 'offline', 'Could not reach ZenRun. Check your connection.');
  } finally {
    clearTimeout(timeout);
  }
}

function cursorQuery(cursor?: string, separator = '?') {
  return cursor ? `${separator}cursor=${encodeURIComponent(cursor)}` : '';
}

const proposalPath = (id: string) => `/proposals/${encodeURIComponent(id)}`;

export const agentsApi = {
  list: (cursor?: string) => request<ConnectionList>(cursorQuery(cursor)),
  create: (settings: ConnectionSettings) => request<Setup>('', 'POST', settings),
  update: (id: string, change: Partial<Permissions>) =>
    request<Connection>(`/${encodeURIComponent(id)}`, 'PATCH', change),
  disconnect: (id: string) => request<void>(`/${encodeURIComponent(id)}`, 'DELETE'),
  proposals: (state: 'pending' | 'recent', cursor?: string) =>
    request<Page<Proposal>>(`/proposals?state=${state}${cursorQuery(cursor, '&')}`),
  proposal: (id: string) => request<Proposal>(proposalPath(id)),
  preview: (id: string, fields: Corrections) =>
    request<Preview>(`${proposalPath(id)}/preview`, 'POST', fields),
  approve: (id: string, fields: Corrections, preview_version: string, confirm_distinct: boolean) =>
    request<Proposal>(`${proposalPath(id)}/approve`, 'POST', { ...fields, preview_version, confirm_distinct }),
  reject: (id: string) => request<Proposal>(`${proposalPath(id)}/reject`, 'POST'),
  events: (cursor?: string) => request<Page<AgentEvent>>(`/events${cursorQuery(cursor)}`),
};

/** Check connectivity and state immediately before writing. A lost response
 * calls for a status read, never a second write, even if the read also fails. */
export async function decideProposal(
  id: string,
  approval: Approval | undefined,
  stillReviewing: () => boolean,
): Promise<Proposal> {
  const current = await agentsApi.proposal(id);
  if (current.status !== 'pending' || !stillReviewing()) return current;
  try {
    return approval
      ? await agentsApi.approve(id, approval.fields, approval.version, approval.distinct)
      : await agentsApi.reject(id);
  } catch (error) {
    if (error instanceof AgentError && error.status && error.status < 500 && error.status !== 408) throw error;
    return agentsApi.proposal(id);
  }
}
