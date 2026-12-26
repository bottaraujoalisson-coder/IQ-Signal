import type {
  AccountBalanceResponse,
  AccountMode,
  AccountModeResponse,
  AvailableAssetsResponse,
  Candle,
  ConnectRequest,
  ConnectResponse,
  MonitorActionResponse,
  MonitorFocusResponse,
  MonitorStartRequest,
  ScriptEvaluationResult,
  SignalItem,
  StatusResponse,
  TelegramDetectResponse,
  TelegramSendRequest,
  TelegramTestRequest,
  TelegramTestResponse,
  TradeExecuteRequest,
  TradeExecuteResponse,
} from '../types.ts';
import { normalizeBackendAssetsPayload } from './assetCatalog.ts';
import { formatNetworkError, normalizeBackendUrl } from './strategy.ts';

const DEFAULT_TIMEOUT_MS = 18000;

export class ApiRequestError extends Error {
  public readonly status?: number;
  public readonly suggestedChatId?: string;

  constructor(message: string, status?: number, suggestedChatId?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.suggestedChatId = suggestedChatId;
  }
}

export interface ScriptValidateResponse {
  ok: boolean;
  result: ScriptEvaluationResult;
  bars_used: number;
  source: 'live_session' | 'custom_candles' | 'synthetic_backtest';
}

export interface HealthResponse {
  ok: boolean;
  service?: string;
  max_assets?: number;
  status?: string;
  read_only?: boolean;
  max_monitors?: number;
  active_sessions?: number;
  uptime_seconds?: number;
}

export function buildStatusQuery(options?: {
  focusedAsset?: string;
  compact?: boolean;
  candlesLimit?: number;
}): string {
  if (!options) return '';
  const params = new URLSearchParams();
  if (options.compact) {
    params.set('compact', '1');
  }
  const cleanAsset = options.focusedAsset?.trim().toUpperCase();
  if (cleanAsset) {
    params.set('asset', cleanAsset);
  }
  if (typeof options.candlesLimit === 'number' && Number.isFinite(options.candlesLimit) && options.candlesLimit > 0) {
    params.set('candles_limit', String(Math.min(350, Math.max(2, Math.floor(options.candlesLimit)))));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Separates client-side strategies (`quadcode_script`, `sma100_macd_rsi`, `consecutive_candles`)
 * from server-side Python strategies (`score_pro_v5`, `consecutive_3`) without rewriting
 * `consecutive_candles` to `consecutive_3`.
 */
export function mapStrategyForBackendStart(
  strategy: MonitorStartRequest['strategy'],
): MonitorStartRequest['strategy'] {
  if (strategy === 'custom_backend') return 'score_pro_v5';
  if (strategy === 'consecutive_3') return 'consecutive_3';
  return strategy;
}

export function normalizeTelegramDetectPayload(raw: unknown): TelegramDetectResponse {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const topChatId =
    typeof obj.chat_id === 'string' && obj.chat_id.trim()
      ? obj.chat_id.trim()
      : typeof obj.chat_id === 'number' && Number.isFinite(obj.chat_id)
        ? String(obj.chat_id)
        : undefined;

  const rawChats = Array.isArray(obj.chats) ? obj.chats : [];
  const normalizedChats: Array<{ chat_id: string; title: string; type: string }> = [];
  const seen = new Set<string>();

  for (const item of rawChats) {
    if (typeof item === 'string' || typeof item === 'number') {
      const idStr = String(item).trim();
      if (idStr && !seen.has(idStr)) {
        seen.add(idStr);
        normalizedChats.push({ chat_id: idStr, title: `Chat ${idStr}`, type: 'private' });
      }
      continue;
    }
    if (item && typeof item === 'object') {
      const c = item as Record<string, unknown>;
      const rawId = c.chat_id ?? c.id;
      const idStr =
        typeof rawId === 'string'
          ? rawId.trim()
          : typeof rawId === 'number' && Number.isFinite(rawId)
            ? String(rawId)
            : '';
      if (!idStr || seen.has(idStr)) continue;
      seen.add(idStr);
      const title =
        (typeof c.title === 'string' && c.title.trim()) ||
        (typeof c.first_name === 'string' && c.first_name.trim()) ||
        (typeof c.username === 'string' && c.username.trim() ? `@${c.username.trim()}` : '') ||
        `Chat ${idStr}`;
      const type = typeof c.type === 'string' && c.type.trim() ? c.type.trim() : 'private';
      normalizedChats.push({ chat_id: idStr, title, type });
    }
  }

  if (topChatId && !seen.has(topChatId)) {
    normalizedChats.unshift({
      chat_id: topChatId,
      title: `Chat ${topChatId}`,
      type: 'private',
    });
  }

  const resolvedChatId = topChatId ?? normalizedChats[0]?.chat_id;

  return {
    ok: typeof obj.ok === 'boolean' ? obj.ok : Boolean(resolvedChatId),
    chat_id: resolvedChatId,
    bot_username: typeof obj.bot_username === 'string' ? obj.bot_username : undefined,
    bot_name: typeof obj.bot_name === 'string' ? obj.bot_name : undefined,
    chats: normalizedChats,
    message: typeof obj.message === 'string' ? obj.message : undefined,
  };
}

async function requestJson<T>(
  rawBackendUrl: string,
  endpoint: string,
  options: RequestInit = {},
  sessionToken?: string | null,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const normalized = normalizeBackendUrl(rawBackendUrl);
  if (!normalized.ok) {
    throw new ApiRequestError(normalized.error);
  }

  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const fullUrl = `${normalized.url}${endpoint}`;

  const authHeader: Record<string, string> = sessionToken
    ? { Authorization: `Bearer ${sessionToken}` }
    : {};

  const hasBody = options.body !== undefined && options.body !== null;
  const baseHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    ...authHeader,
  };

  try {
    const response = await fetch(fullUrl, {
      ...options,
      signal: controller.signal,
      headers: {
        ...baseHeaders,
        ...(options.headers ?? {}),
      },
    });

    const contentType = response.headers.get('content-type') ?? '';
    let payload: unknown = null;
    if (contentType.includes('application/json')) {
      payload = await response.json().catch(() => null);
    } else {
      const text = await response.text().catch(() => '');
      payload = text ? { message: text } : null;
    }

    if (!response.ok) {
      const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
      const rawDetail =
        (typeof obj?.message === 'string' && obj.message) ||
        (typeof obj?.detail === 'string' && obj.detail) ||
        (typeof obj?.error === 'string' && obj.error) ||
        null;
      let detail = rawDetail;
      if (detail && /<(!doctype|html|head|body|title|h1|p)\b/i.test(detail)) {
        const titleMatch = detail.match(/<title>([^<]+)<\/title>/i);
        const heading = titleMatch?.[1]?.trim() || `Erro HTTP ${response.status}`;
        detail = `${heading} em ${endpoint}. Verifique se o server.py está atualizado no servidor.`;
      }
      const suggestedChatId =
        typeof obj?.suggested_chat_id === 'string' ? obj.suggested_chat_id : undefined;

      throw new ApiRequestError(
        detail
          ? detail
          : `Falha HTTP ${response.status} ao acessar ${endpoint} em ${normalized.url}.`,
        response.status,
        suggestedChatId,
      );
    }

    return payload as T;
  } catch (err) {
    if (err instanceof ApiRequestError) {
      throw err;
    }
    throw new ApiRequestError(formatNetworkError(err, normalized.url, endpoint));
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export const backendApi = {
  async getHealth(backendUrl: string): Promise<HealthResponse> {
    try {
      return await requestJson<HealthResponse>(backendUrl, '/health', { method: 'GET' }, null, 6000);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 404) {
        try {
          return await requestJson<HealthResponse>(
            backendUrl,
            '/api/health',
            { method: 'GET' },
            null,
            6000,
          );
        } catch {
          return requestJson<HealthResponse>(backendUrl, '/', { method: 'GET' }, null, 6000);
        }
      }
      throw err;
    }
  },

  connect(
    backendUrl: string,
    body: ConnectRequest,
    sessionToken?: string | null,
  ): Promise<ConnectResponse> {
    const tgToken = body.telegram_token ?? body.bot_token ?? '';
    const tgChatId = body.telegram_chat_id ?? body.chat_id ?? '';
    const cleanBody: ConnectRequest = {
      email: body.email,
      password: body.password,
      two_fa_code: body.two_fa_code?.trim() ?? '',
      telegram_token: tgToken,
      telegram_chat_id: tgChatId,
      bot_token: tgToken,
      chat_id: tgChatId,
    };

    return requestJson<ConnectResponse>(
      backendUrl,
      '/api/connect',
      {
        method: 'POST',
        body: JSON.stringify(cleanBody),
      },
      sessionToken,
    );
  },

  disconnect(
    backendUrl: string,
    sessionToken?: string | null,
  ): Promise<{ ok?: boolean; connected?: boolean; message?: string }> {
    return requestJson<{ ok?: boolean; connected?: boolean; message?: string }>(
      backendUrl,
      '/api/disconnect',
      { method: 'POST' },
      sessionToken,
    );
  },

  setAccountMode(
    backendUrl: string,
    mode: AccountMode,
    sessionToken?: string | null,
  ): Promise<AccountModeResponse> {
    return requestJson<AccountModeResponse>(
      backendUrl,
      '/api/account/mode',
      {
        method: 'POST',
        body: JSON.stringify({ mode }),
      },
      sessionToken,
    );
  },

  getAccountBalance(
    backendUrl: string,
    sessionToken?: string | null,
  ): Promise<AccountBalanceResponse> {
    return requestJson<AccountBalanceResponse>(
      backendUrl,
      '/api/account/balance',
      { method: 'GET' },
      sessionToken,
    );
  },

  getStatus(
    backendUrl: string,
    sessionToken?: string | null,
    timeoutMs: number = 8000,
    optionsOrAsset?:
      | string
      | {
          focusedAsset?: string;
          compact?: boolean;
          candlesLimit?: number;
        },
  ): Promise<StatusResponse> {
    const opts =
      typeof optionsOrAsset === 'string'
        ? { focusedAsset: optionsOrAsset }
        : optionsOrAsset ?? {};
    const query = buildStatusQuery(opts);
    return requestJson<StatusResponse>(
      backendUrl,
      `/api/status${query}`,
      { method: 'GET' },
      sessionToken,
      timeoutMs,
    );
  },

  async getCandles(
    backendUrl: string,
    limit = 310,
    sessionToken?: string | null,
    timeoutMs: number = 8000,
    options?: { asset?: string; timeframe?: number },
  ): Promise<{
    candles: Candle[];
    asset?: string;
    candles_by_asset?: Record<string, Candle[]>;
  }> {
    const params = new URLSearchParams();
    params.set('limit', String(Math.min(350, Math.max(1, Math.floor(limit)))));
    if (options?.asset && options.asset.trim()) {
      params.set('asset', options.asset.trim().toUpperCase());
    }
    if (typeof options?.timeframe === 'number' && options.timeframe > 0) {
      params.set('timeframe', String(Math.floor(options.timeframe)));
    }
    const data = await requestJson<
      | Candle[]
      | {
          candles?: Candle[];
          asset?: string;
          symbol?: string;
          candles_by_asset?: Record<string, Candle[]>;
        }
    >(
      backendUrl,
      `/api/candles?${params.toString()}`,
      { method: 'GET' },
      sessionToken,
      timeoutMs,
    );
    if (Array.isArray(data)) {
      return { candles: data };
    }
    if (data && typeof data === 'object') {
      const returnedAsset =
        typeof data.asset === 'string' && data.asset.trim()
          ? data.asset.trim().toUpperCase()
          : typeof data.symbol === 'string' && data.symbol.trim()
            ? data.symbol.trim().toUpperCase()
            : undefined;
      return {
        candles: Array.isArray(data.candles) ? data.candles : [],
        asset: returnedAsset,
        candles_by_asset:
          data.candles_by_asset && typeof data.candles_by_asset === 'object'
            ? data.candles_by_asset
            : undefined,
      };
    }
    return { candles: [] };
  },

  async getAssets(
    backendUrl: string,
    sessionToken?: string | null,
    refresh = false,
  ): Promise<AvailableAssetsResponse> {
    const query = refresh ? '?refresh=1' : '';
    const raw = await requestJson<unknown>(
      backendUrl,
      `/api/assets${query}`,
      { method: 'GET' },
      sessionToken,
    );
    return normalizeBackendAssetsPayload(raw);
  },

  startMonitor(
    backendUrl: string,
    body: MonitorStartRequest,
    sessionToken?: string | null,
  ): Promise<MonitorActionResponse> {
    return requestJson<MonitorActionResponse>(
      backendUrl,
      '/api/monitor/start',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      sessionToken,
      35000,
    );
  },

  focusMonitor(
    backendUrl: string,
    asset: string,
    sessionToken?: string | null,
    timeoutMs: number = 6000,
  ): Promise<MonitorFocusResponse> {
    const cleanAsset = asset.trim().toUpperCase();
    return requestJson<MonitorFocusResponse>(
      backendUrl,
      '/api/monitor/focus',
      {
        method: 'POST',
        body: JSON.stringify({ asset: cleanAsset }),
      },
      sessionToken,
      timeoutMs,
    );
  },

  stopMonitor(backendUrl: string, sessionToken?: string | null): Promise<MonitorActionResponse> {
    return requestJson<MonitorActionResponse>(
      backendUrl,
      '/api/monitor/stop',
      { method: 'POST' },
      sessionToken,
    );
  },

  validateScript(
    backendUrl: string,
    body: { code: string; asset?: string; timeframe?: number; candles?: Candle[] },
    sessionToken?: string | null,
  ): Promise<ScriptValidateResponse> {
    return requestJson<ScriptValidateResponse>(
      backendUrl,
      '/api/script/validate',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      sessionToken,
      15000,
    );
  },

  testTelegram(
    backendUrl: string,
    body: TelegramTestRequest,
    sessionToken?: string | null,
  ): Promise<TelegramTestResponse> {
    const tgToken = body.telegram_token || body.bot_token || '';
    const tgChatId = body.telegram_chat_id || body.chat_id || '';
    return requestJson<TelegramTestResponse>(
      backendUrl,
      '/api/telegram/test',
      {
        method: 'POST',
        body: JSON.stringify({
          bot_token: tgToken,
          chat_id: tgChatId,
          telegram_token: tgToken,
          telegram_chat_id: tgChatId,
        }),
      },
      sessionToken,
    );
  },

  sendTelegram(
    backendUrl: string,
    body: TelegramSendRequest,
    sessionToken?: string | null,
  ): Promise<TelegramTestResponse> {
    return requestJson<TelegramTestResponse>(
      backendUrl,
      '/api/telegram/send',
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      sessionToken,
    );
  },

  async detectTelegramChat(
    backendUrl: string,
    telegramToken: string,
  ): Promise<TelegramDetectResponse> {
    try {
      const raw = await requestJson<unknown>(backendUrl, '/api/telegram/detect-chat', {
        method: 'POST',
        body: JSON.stringify({
          bot_token: telegramToken,
          telegram_token: telegramToken,
        }),
      });
      return normalizeTelegramDetectPayload(raw);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 405) {
        const raw = await requestJson<unknown>(backendUrl, '/api/telegram/detect-chat', {
          method: 'GET',
        });
        return normalizeTelegramDetectPayload(raw);
      }
      throw err;
    }
  },

  async getSignals(
    backendUrl: string,
    sessionToken?: string | null,
    timeoutMs: number = 8000,
  ): Promise<SignalItem[]> {
    const data = await requestJson<SignalItem[] | { signals?: SignalItem[] }>(
      backendUrl,
      '/api/signals',
      { method: 'GET' },
      sessionToken,
      timeoutMs,
    );
    if (Array.isArray(data)) {
      return data;
    }
    if (data && Array.isArray(data.signals)) {
      return data.signals;
    }
    return [];
  },

  executeTrade(
    backendUrl: string,
    body: TradeExecuteRequest,
    sessionToken?: string | null,
    timeoutMs: number = 25000,
  ): Promise<TradeExecuteResponse> {
    const payload = {
      ...body,
      bot_token: body.telegram_token,
      chat_id: body.telegram_chat_id,
    };
    return requestJson<TradeExecuteResponse>(
      backendUrl,
      '/api/trade/execute',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      sessionToken,
      timeoutMs,
    );
  },
};

