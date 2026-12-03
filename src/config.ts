import { ServerConfig } from '@formio/appserver';
import type { FormflowAgentApiConfig, FormflowRateLimit, FormflowRoutingConfig } from './formflow';
import type { EngineInstanceSpec, EngineTypeDefinition } from '@formio/uag-sdk';
import type { ToolEntry, ToolInfo } from './tools/utils';
import type { UAGDatabaseOptions } from './database';
export type UAGForm = {
  name: string;
  title: string;
  description?: string;
  machineName?: string;
};

export type UAGTemplateConfig = {
  collectedData?: string;
  submittedData?: string;
  fieldRules?: string;
  allFieldsCollected?: string;
  fieldCollectedNext?: string;
  submitValidationError?: string;
  formSubmitted?: string;
  listAvailableForms?: string;
  confirmFormSubmission?: string;
  formNotFound?: string;
  noSubmissionsFound?: string;
  submissionsFound?: string;
  submissionSearchError?: string;
  submissionNotFound?: string;
  updateNotConfirmed?: string;
  submissionUpdateError?: string;
  submissionUpdated?: string;
  submissionPartialIdAmbiguous?: string;
  submissionPartialIdNotFound?: string;
  getFormFields?: string;
  getFormFieldsError?: string;
  fieldValidationErrors?: string;
  fields?: string;
  getAvailableForms?: string;
  noFormsAvailable?: string;
  uncheckedValidations?: string;
  [key: string]: string | undefined; // Needed for custom templates.
};

export type UAGToolOverride = {
  get_forms?: ToolInfo;
  get_form_fields?: ToolInfo;
  get_field_info?: ToolInfo;
  collect_field_data?: ToolInfo;
  confirm_form_submission?: ToolInfo;
  submit_completed_form?: ToolInfo;
  submission_update?: ToolInfo;
  find_submissions?: ToolInfo;
  agent_provide?: ToolInfo;
  agent_decide?: ToolInfo;
  fetch_external_data?: ToolInfo;
  read_document?: ToolInfo;
};

/** `config.documents`: limits and choices of the AI Document module (@formio/uag-extras/modules/ai-document). */
export type UAGDocumentsConfig = {
  /** Largest uploaded file read, in bytes (25 MB). DOCUMENTS_MAX_FILE_BYTES. */
  maxFileBytes?: number;
  /** Most files one component sends (10). */
  maxFiles?: number;
  /** Most bytes of one request's files (32 MB, the provider request cap). */
  maxTotalBytes?: number;
  /** Most pages once converted (500). DOCUMENTS_MAX_PAGES. */
  maxPages?: number;
  /** Most characters of text once converted (2,000,000). */
  maxTextChars?: number;
  /** One processing request, in ms (600000). DOCUMENTS_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Comment line interval on a streamed response, in ms (15000). */
  heartbeatMs?: number;
  /** Concurrent processing requests per identity (3). */
  perUser?: number;
  /** The engine instance documents use. Default: the first capable agent engine. DOCUMENTS_ENGINE. */
  engine?: string;
  /** Converter name by MIME type, when several can do a step. */
  prefer?: Record<string, string>;
};

/**
 * One engine instance: `"<type>"` or `"<name>:<type>"`, or `{ name, type, options }`, where the
 * type is a type name, a package name, or an engine type definition.
 */
export type UAGEngineEntry = string | EngineInstanceSpec;

/** Engine preference lists for each kind of work. See FormflowRoutingConfig. */
export type UAGRoutingConfig = FormflowRoutingConfig;

/** A request allowance. See FormflowRateLimit. */
export type UAGRateLimit = FormflowRateLimit;

/** Agent API defaults: thresholds, timeouts, tools and rate limits. See FormflowAgentApiConfig. */
/** Limits on anonymous use of a form's agent operations, per minute in each UAG process. 0 turns anonymous use off. */
export interface UAGAnonymousConfig {
  /** Requests from one client address (AGENT_ANONYMOUS_RATE_LIMIT, default 10). */
  rateLimit?: number;
  /** Requests from all anonymous callers together (AGENT_ANONYMOUS_TOTAL_RATE_LIMIT, default 100). */
  totalRateLimit?: number;
}

/** A form's chat (`{form}/agent/chat`): its engines and the bounds of a turn. */
export interface UAGChatConfig {
  /** Engine names, or `agent` for every agent engine, in the order to try them. Default: `['agent']`. */
  engines?: string[];
  /** Milliseconds to wait for one engine before trying the next. Default: the engine's routing timeout. */
  timeout?: number;
  /** Rounds of `check_values` calls an engine may make before it answers. Default: 3. */
  maxIterations?: number;
  /** The most messages a turn may carry. Default: 40. */
  maxMessages?: number;
  /** The most characters in one message. Default: 2000. */
  maxMessageLength?: number;
  /** The most characters of conversation sent to the engine; older messages are left out. Default: 24000. */
  maxTranscriptChars?: number;
}

export type UAGAgentApiConfig = FormflowAgentApiConfig & {
  anonymous?: UAGAnonymousConfig;
  chat?: UAGChatConfig;
  /** The largest request body an agent operation takes, in bytes (AGENT_BODY_LIMIT). Default 5 MB. */
  bodyLimit?: number;
};

/**
 * Express's `trust proxy` from TRUST_PROXY: `true` or `false`, a number of
 * proxy hops, or addresses and ranges (`loopback, 10.0.0.0/8`). Unset when
 * TRUST_PROXY is empty. With it, the UAG reads its public URL, and callers'
 * addresses, from the proxy's forwarded headers.
 */
export function trustProxySetting(value: string | undefined): boolean | number | string | undefined {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^\d+$/.test(text)) return parseInt(text, 10);
  return text;
}

export interface UAGConfig extends ServerConfig {
  /** The UAG's public URL (BASE_URL). Optional: derived from each request when unset. */
  baseUrl?: string;
  loginForm?: string;
  responseTemplates?: UAGTemplateConfig,
  /** Limits and choices of the AI Document module. */
  documents?: UAGDocumentsConfig,
  toolOverrides?: UAGToolOverride,
  /** Custom MCP tools: each a tool, optionally bound to the project with `bind(project)` (see ToolInfo.bind). */
  tools?: ToolEntry[],
  /**
   * The engine instances to enable, as in `UAG_ENGINES` (`"jev"`, `"fast:claude"`) or as
   * `{ name, type, options }`. When unset, `UAG_ENGINES` is used; when neither names any, no
   * engine is enabled.
   */
  engines?: UAGEngineEntry[],
  /** Engine types this application provides, by type name, resolved before built-in types and packages. */
  engineTypes?: Record<string, EngineTypeDefinition>,
  routing?: UAGRoutingConfig,
  agentApi?: UAGAgentApiConfig,
  /**
   * A field's custom validation (`validate.custom`) that cannot be run on the server, such as
   * one that calls the renderer's `instance` (CUSTOM_VALIDATION_ERRORS). `report` (the default)
   * accepts the value, as Form.io does, and tells the agent in the tool response that the
   * validation was not checked; `invalid` makes the field invalid.
   */
  customValidationErrors?: 'report' | 'invalid',
  /**
   * The UAG's own database (`MONGO`, `UAG_DATABASE`, `MONGO_CONFIG`,
   * `TASK_RUN_RETENTION_DAYS`), for remote MCP sign-in and durable task runs.
   * It needs a license that includes the UAG.
   */
  database?: UAGDatabaseOptions
}
