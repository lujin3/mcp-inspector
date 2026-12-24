import { Channel, invoke } from '@tauri-apps/api/core';
import type { HeaderPair } from '../types';

export type ModelProtocol = 'open_ai' | 'responses' | 'anthropic';
export interface ModelProfile {
  id: string;
  name: string;
  provider: ModelProtocol;
  model: string;
  endpoint: string;
}
export type ModelProfileInput = Omit<ModelProfile, 'id'> & {id?: string};
export interface CallRecord {
  callId: string;
  binding: string;
  tool: string;
  serverConfigId: string | null;
  sessionGeneration: number | null;
  arguments: unknown;
  status: 'proposed' | 'dispatched' | 'succeeded' | 'failed' | 'cancelled' | 'outcome_unknown';
  result: unknown;
}
export interface StreamEvent {
  generation: number;
  update: {type: 'started'; value: number} | {type: 'text'; value: string} | {type: 'calls'; value: CallRecord[]};
}
export interface AgentServer {
  configId: string;
  url: string;
  headers: HeaderPair[];
  oauth: boolean;
}
export function listModelProfiles() {
  return invoke<ModelProfile[]>('list_model_profiles');
}
interface ProbeInput {
  id: string | null;
  endpoint: string;
  apiKey: string | null;
  protocol: ModelProtocol | null;
}
export interface ModelTestResult {
  provider: ModelProtocol;
  elapsedMs: number;
}
export function discoverProfileModels(input: ProbeInput) {
  return invoke<string[]>('discover_profile_models', { ...input });
}
export function testProfileModel(input: ProbeInput & { model: string }) {
  return invoke<ModelTestResult>('test_profile_model', { ...input });
}
export function saveModelProfile({id, name, provider, model, endpoint}: ModelProfileInput, apiKey?: string | null) {
  return invoke<{profile: ModelProfile; memoryOnly: boolean}>('save_model_profile', {
    id: id ?? null, profile: {name, provider, model, endpoint}, apiKey: apiKey ?? null,
  });
}
export function probeAgentMcp(server: AgentServer) {
  return invoke<void>('probe_agent_mcp', { server });
}
export interface OpenedChat { id: string; skipped: string[] }
export function startAgentChat(profileId: string, servers: AgentServer[], history:[string,string][] = [],expectedEndpoint?:string) {
  return invoke<OpenedChat>('start_agent_chat', {profileId, servers,...(history.length?{history,expectedEndpoint}:{})});
}
export function sendAgentChat(chatId: string, prompt: string, notify: (event: StreamEvent) => void) {
  const onEvent = new Channel<StreamEvent>();
  onEvent.onmessage = notify;
  return invoke<string>('send_agent_chat', {chatId, prompt, onEvent});
}
export function stopAgentChat(chatId: string, generation: number) {
  return invoke<boolean>('stop_agent_chat', {chatId, generation});
}
export function closeAgentChat(chatId: string) {
  return invoke<void>('close_agent_chat', {chatId});
}

export function deleteModelProfile(id:string){return invoke<void>('delete_model_profile',{id})}
