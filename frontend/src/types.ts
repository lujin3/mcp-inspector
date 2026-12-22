export interface ToolIcon {
  src: string;
  mimeType?: string;
  sizes?: string[];
  theme?: string;
}

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  [key: string]: unknown;
}

export interface Tool {
  name: string;
  description?: string;
  title?: string;
  input_schema?: Record<string, any>;
  inputSchema?: Record<string, any>;
  output_schema?: Record<string, any>;
  outputSchema?: Record<string, any>;
  annotations?: ToolAnnotations;
  icons?: ToolIcon[];
}

export interface Resource {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mime_type?: string;
}

export interface ResourceTemplate {
  uri_template: string;
  name: string;
  title?: string;
  description?: string;
  mime_type?: string;
}

export interface ResourcePage {
  resources: Resource[];
  nextCursor: string | null;
}

export interface ResourceTemplatePage {
  resource_templates: ResourceTemplate[];
  nextCursor: string | null;
}

export type ResourceEvent =
  | { kind: 'listChanged' | 'listWatchEnded' }
  | { kind: 'updated' | 'ended'; uri: string };

export type ServerRequestKind = 'formElicitation' | 'urlElicitation';
export type ServerRequestDecision =
  | { action: 'accept'; content?: unknown }
  | { action: 'decline' }
  | { action: 'cancel' };

export interface ServerRequestEnvelope {
  sessionId: string;
  requestId: number | string;
  kind: ServerRequestKind;
  payload: Record<string, unknown>;
}

export interface RootEntry {
  uri: string;
}

export interface ServerRequestEntry extends ServerRequestEnvelope {
  values: Record<string, unknown>;
  error?: string;
}

export interface ResourceContent {
  uri: string;
  mime_type?: string;
  text?: string;
  blob?: string;
}

export interface ResourceReadResult {
  contents: ResourceContent[];
}

export interface PromptArgument {
  name: string;
  title?: string;
  description?: string;
  required?: boolean;
}

export interface Prompt {
  name: string;
  title?: string;
  description?: string;
  arguments?: PromptArgument[];
}

export interface PromptPage {
  prompts: Prompt[];
  nextCursor: string | null;
}

export type PromptRole = 'user' | 'assistant';

export interface PromptContent {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  [key: string]: unknown;
}

export interface PromptMessage {
  role: PromptRole | string;
  content: PromptContent;
}

export interface PromptResult {
  description?: string;
  messages: PromptMessage[];
}

export interface PromptCompletion {
  values: string[];
  total?: number;
  hasMore?: boolean;
}

export interface HeaderPair {
  name: string;
  value: string;
}

export interface ConnectResult {
  connected: boolean;
  url: string;
  headers: HeaderPair[];
  protocol_version: string;
  capabilities: Record<string, unknown>;
  server_info?: Record<string, unknown> | null;
  client_info: Record<string, unknown>;
  session_id?: string | null;
}

export interface ToolCallPayload {
  name: string;
  args?: Record<string, unknown>;
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';
export type InspectorTab = 'tools' | 'resources' | 'prompts';

/** Formatted load error per catalog tab, or null when the last load succeeded. */
export interface ListErrors {
  tools: string | null;
  resources: string | null;
  prompts: string | null;
}

export interface ToolContentBlock {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  [key: string]: unknown;
}

export interface ToolRpcError {
  code?: number;
  message: string;
  data?: unknown;
}

export interface ToolResultEntry {
  id: string;
  toolName: string;
  status: 'success' | 'error';
  message: string;
  rpcError?: ToolRpcError;
  payload?: string;
  content?: ToolContentBlock[];
  structuredContent?: unknown;
  outputSchema?: Record<string, unknown>;
  schemaValid?: boolean;
  schemaError?: string;
  isError?: boolean;
  timestamp: string;
}

export interface ConnectionConfigSummary {
  id: string;
  name: string;
  url: string;
  headerCount: number;
  headerNames: string[];
  headers?: HeaderPair[];
  timestamp: number;
}
