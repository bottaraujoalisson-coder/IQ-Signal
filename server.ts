import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { filterOtcAssets, selectTop10VolatileBestRated } from './src/core/assetCatalog.ts';
import { evaluateStrategyScript } from './src/core/jsScriptEngine.ts';
import { generateSyntheticCandles } from './src/core/simulator.ts';
import {
  detectTelegramChats,
  IqReadOnlySession,
  sendTelegramMessage,
  type AutoTradeOptions,
} from './src/server/iqClient.ts';
import {
  MAX_MONITOR_SLOTS,
  type AccountMode,
  type Candle,
  type MarketType,
  type MonitorSlotPayload,
  type StrategyType,
} from './src/types.ts';

const PORT = Number(process.env.PORT || 3000);
const SESSION_IDLE_MS = 60 * 60 * 1000;
const ALLOWED_TIMEFRAMES = new Set([60, 300, 900]);
const ALLOWED_STRATEGIES = new Set<StrategyType>([
  'quadcode_script',
  'sma100_macd_rsi',
  'consecutive_candles',
  'custom_backend',
]);
const ALLOWED_ACCOUNT_MODES = new Set<AccountMode>(['PRACTICE', 'REAL']);
const MAX_SCRIPT_CHARS = 65_536;

const sessions = new Map<string, IqReadOnlySession>();
const rateBuckets = new Map<string, number[]>();

function createRateLimiter(bucketName: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${bucketName}:${ip}`;
    const now = Date.now();
    const hits = (rateBuckets.get(key) ?? []).filter((ts) => now - ts < windowMs);

    if (hits.length >= maxRequests) {
      res.status(429).json({
        ok: false,
        connected: false,
        message: 'Muitas requisições em pouco tempo. Aguarde alguns segundos e tente novamente.',
      });
      return;
    }

    hits.push(now);
    rateBuckets.set(key, hits);
    next();
  };
}

const cleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions.entries()) {
    if (now - session.lastActivityAt > SESSION_IDLE_MS) {
      session.disconnect();
      sessions.delete(token);
    }
  }
  for (const [key, timestamps] of rateBuckets.entries()) {
    const recent = timestamps.filter((ts) => now - ts < 120_000);
    if (recent.length === 0) {
      rateBuckets.delete(key);
    } else {
      rateBuckets.set(key, recent);
    }
  }
}, 5 * 60 * 1000);
cleanupInterval.unref();

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || typeof auth !== 'string') return null;
  const match = auth.match(/^Bearer\s+([A-Za-z0-9_-]{32,128})$/);
  return match ? match[1] : null;
}

function getSessionFromRequest(
  req: Request,
): { token: string; session: IqReadOnlySession } | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  return { token, session };
}

function parseAutoTradeOptions(
  body: Record<string, unknown>,
): { ok: true; options: AutoTradeOptions } | { ok: false; error: string } {
  const autoTrade = Boolean(body.auto_trade);
  const rawMarket = typeof body.market_type === 'string' ? body.market_type.toLowerCase() : 'binary';
  if (rawMarket !== 'binary' && rawMarket !== 'digital') {
    return { ok: false, error: 'Modalidade inválida. Use "binary" ou "digital".' };
  }
  const marketType: MarketType = rawMarket;

  const amount = typeof body.amount === 'number' ? body.amount : Number(body.amount ?? 2.0);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000) {
    return { ok: false, error: 'Valor da entrada inválido. Informe um valor positivo.' };
  }

  const expiration = typeof body.expiration === 'number' ? body.expiration : Number(body.expiration ?? 1);
  if (expiration !== 1 && expiration !== 5 && expiration !== 15) {
    return { ok: false, error: 'Expiração inválida. Deve acompanhar o timeframe: 1, 5 ou 15 minutos.' };
  }

  const stopWin = typeof body.stop_win === 'number' ? body.stop_win : Number(body.stop_win ?? 20.0);
  const stopLoss = typeof body.stop_loss === 'number' ? body.stop_loss : Number(body.stop_loss ?? 10.0);
  if (!Number.isFinite(stopWin) || stopWin <= 0) {
    return { ok: false, error: 'Stop Win diário deve ser maior que zero.' };
  }
  if (!Number.isFinite(stopLoss) || stopLoss <= 0) {
    return { ok: false, error: 'Stop Loss diário deve ser maior que zero.' };
  }

  return {
    ok: true,
    options: {
      auto_trade: autoTrade,
      market_type: marketType,
      amount,
      expiration,
      stop_win: stopWin,
      stop_loss: stopLoss,
    },
  };
}

function parseMonitorPayloads(
  body: Record<string, unknown>,
): { ok: true; monitors: MonitorSlotPayload[] } | { ok: false; error: string } {
  const rawList: Array<Record<string, unknown>> =
    Array.isArray(body?.monitors) && body.monitors.length > 0
      ? (body.monitors as Array<Record<string, unknown>>)
      : [body];

  if (rawList.length === 0) {
    return { ok: false, error: 'Configure pelo menos 1 ativo para monitorar.' };
  }
  if (rawList.length > MAX_MONITOR_SLOTS) {
    return {
      ok: false,
      error: `Limite máximo excedido: é possível monitorar até ${MAX_MONITOR_SLOTS} ativos simultâneos.`,
    };
  }

  const monitors: MonitorSlotPayload[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] ?? {};
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 40)
        : `slot-${i + 1}`;
    const asset = typeof item.asset === 'string' ? item.asset.trim().toUpperCase() : '';
    const timeframe = typeof item.timeframe === 'number' ? item.timeframe : 60;
    const rawStrategy = typeof item.strategy === 'string' ? item.strategy : 'sma100_macd_rsi';
    const strategy: StrategyType = ALLOWED_STRATEGIES.has(rawStrategy as StrategyType)
      ? (rawStrategy as StrategyType)
      : 'sma100_macd_rsi';

    if (!asset || !/^[A-Z0-9._/:&+ -]{2,36}$/.test(asset)) {
      return { ok: false, error: `Ativo inválido no slot ${i + 1}: "${asset || '(vazio)'}".` };
    }
    if (!ALLOWED_TIMEFRAMES.has(timeframe)) {
      return {
        ok: false,
        error: `Timeframe inválido no ativo ${asset}. Use M1 (60s), M5 (300s) ou M15 (900s).`,
      };
    }

    const paramsObj =
      item.params && typeof item.params === 'object'
        ? (item.params as Record<string, unknown>)
        : {};
    const consecutiveCandles =
      typeof paramsObj.consecutive_candles === 'number'
        ? Math.max(2, Math.min(10, Math.floor(paramsObj.consecutive_candles)))
        : 3;

    const scriptName =
      typeof item.script_name === 'string' ? item.script_name.trim().slice(0, 80) : undefined;
    const scriptCode = typeof item.script_code === 'string' ? item.script_code : undefined;

    if (strategy === 'quadcode_script') {
      if (!scriptCode || !scriptCode.trim()) {
        return {
          ok: false,
          error: `Ativo ${asset} usa Script QuadCode, mas o código do script está vazio.`,
        };
      }
      if (scriptCode.length > MAX_SCRIPT_CHARS) {
        return {
          ok: false,
          error: `Script do ativo ${asset} excede o limite de ${MAX_SCRIPT_CHARS} caracteres.`,
        };
      }
    }

    monitors.push({
      id,
      asset,
      timeframe,
      strategy,
      params: { consecutive_candles: consecutiveCandles },
      script_id: typeof item.script_id === 'string' ? item.script_id.slice(0, 60) : undefined,
      script_name: scriptName,
      script_code: scriptCode,
    });
  }

  return { ok: true, monitors };
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '512kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const connectLimiter = createRateLimiter('connect', 15, 60_000);
  const accountLimiter = createRateLimiter('account', 20, 60_000);
  const telegramLimiter = createRateLimiter('telegram', 60, 60_000);
  const scriptLimiter = createRateLimiter('script', 30, 60_000);

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      status: 'healthy',
      read_only: false,
      default_account_mode: 'PRACTICE',
      max_assets: MAX_MONITOR_SLOTS,
      max_monitors: MAX_MONITOR_SLOTS,
      poll_interval_ms: 1000,
      trigger_mode: 'candle_close',
      active_sessions: sessions.size,
      uptime_seconds: Math.floor(process.uptime()),
    });
  });

  const serveServerPy = (_req: Request, res: Response) => {
    const filePath = path.resolve(process.cwd(), 'server.py');
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ ok: false, message: 'Arquivo server.py não encontrado.' });
      return;
    }
    res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="server.py"');
    res.sendFile(filePath);
  };
  app.get('/api/download/server-py', serveServerPy);
  app.get('/server.py', serveServerPy);

  app.post('/api/connect', connectLimiter, async (req: Request, res: Response) => {
    try {
      const body = req.body as Record<string, unknown>;
      const email = typeof body?.email === 'string' ? body.email.trim() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      const telegramToken = typeof body?.telegram_token === 'string' ? body.telegram_token.trim() : '';
      const telegramChatId = typeof body?.telegram_chat_id === 'string' ? body.telegram_chat_id.trim() : '';
      const twoFaCode = typeof body?.two_fa_code === 'string' ? body.two_fa_code.trim() : undefined;

      if (!email || !password || !email.includes('@')) {
        res.status(400).json({
          connected: false,
          message: 'Informe e-mail válido e senha da IQ Option.',
        });
        return;
      }

      const existing = getSessionFromRequest(req);
      const token = existing?.token ?? crypto.randomBytes(32).toString('hex');
      const session = existing?.session ?? new IqReadOnlySession();

      const result = await session.connect({
        email,
        password,
        telegram_token: telegramToken,
        telegram_chat_id: telegramChatId,
        two_fa_code: twoFaCode,
      });

      if (result.connected || result.requires_2fa) {
        sessions.set(token, session);
        res.json({
          ...result,
          session_token: token,
        });
      } else {
        session.disconnect();
        sessions.delete(token);
        res.status(401).json({
          ...result,
          connected: false,
          session_token: undefined,
        });
      }
    } catch (err) {
      res.status(502).json({
        connected: false,
        message:
          err instanceof Error
            ? err.message
            : 'Erro ao conectar aos servidores da IQ Option.',
      });
    }
  });

  app.post('/api/disconnect', (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (found) {
      found.session.disconnect();
      sessions.delete(found.token);
    }
    res.json({ ok: true, connected: false, message: 'Sessão encerrada com segurança.' });
  });

  app.post('/api/account/mode', accountLimiter, (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (!found || !found.session.connected) {
      res.status(401).json({ ok: false, message: 'Sessão não conectada à IQ Option.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawMode = typeof body.mode === 'string' ? body.mode.trim().toUpperCase() : '';
    if (!ALLOWED_ACCOUNT_MODES.has(rawMode as AccountMode)) {
      res.status(400).json({
        ok: false,
        message: 'Modo de conta inválido. Envie "PRACTICE" ou "REAL".',
      });
      return;
    }

    try {
      const result = found.session.setAccountMode(rawMode as AccountMode);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        ok: false,
        message: err instanceof Error ? err.message : 'Falha ao alternar o modo da conta.',
      });
    }
  });

  app.get('/api/account/balance', (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (!found || !found.session.connected) {
      res.json({
        mode: 'PRACTICE',
        balance: 0,
        session_pnl: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        stop_reason: null,
      });
      return;
    }
    res.json(found.session.getAccountBalance());
  });

  const handleTradeExecute = async (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (!found || !found.session.connected) {
      res.status(401).json({
        ok: false,
        order_executed: false,
        message: 'Conecte-se à IQ Option antes de executar ordens.',
      });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const asset = typeof body.asset === 'string' ? body.asset.trim().toUpperCase() : '';
    const direction =
      body.direction === 'CALL' || body.direction === 'PUT' ? body.direction : null;
    if (!asset || !direction) {
      res.status(400).json({
        ok: false,
        order_executed: false,
        message: 'Informe asset e direction ("CALL" ou "PUT").',
      });
      return;
    }
    try {
      const result = await found.session.executeExternalSignalOrder({
        asset,
        direction,
        timeframe: Number(body.timeframe) || 60,
        expiration: typeof body.expiration === 'number' ? body.expiration : undefined,
        price: typeof body.price === 'number' ? body.price : undefined,
        entry_candle_to: Number(body.entry_candle_to) || Math.floor(Date.now() / 1000),
        source: typeof body.source === 'string' ? body.source : undefined,
        script_name: typeof body.script_name === 'string' ? body.script_name : undefined,
        auto_trade: typeof body.auto_trade === 'boolean' ? body.auto_trade : undefined,
        market_type: body.market_type === 'digital' ? 'digital' : 'binary',
        amount: typeof body.amount === 'number' ? body.amount : undefined,
        send_telegram: typeof body.send_telegram === 'boolean' ? body.send_telegram : true,
        telegram_token:
          typeof body.telegram_token === 'string' ? body.telegram_token : undefined,
        telegram_chat_id:
          typeof body.telegram_chat_id === 'string' ? body.telegram_chat_id : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        order_executed: false,
        message: err instanceof Error ? err.message : 'Falha ao executar ordem.',
      });
    }
  };

  app.post('/api/trade/execute', accountLimiter, handleTradeExecute);
  app.post('/api/order/execute', accountLimiter, handleTradeExecute);

  app.get('/api/assets', async (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (!found || !found.session.connected) {
      res.status(401).json({
        ok: false,
        assets: [],
        top10: [],
        total_count: 0,
        open_count: 0,
        message: 'Conecte-se à IQ Option para listar os ativos abertos em tempo real.',
      });
      return;
    }
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const rawAssets = forceRefresh
      ? await found.session.refreshCatalog()
      : found.session.getAvailableAssets();
    const assets = filterOtcAssets(rawAssets);
    const top10 = selectTop10VolatileBestRated(assets, MAX_MONITOR_SLOTS);
    const openCount = assets.filter((a) => a.is_open).length;

    res.json({
      ok: true,
      assets,
      top10,
      total_count: assets.length,
      open_count: openCount,
    });
  });

  app.get('/api/status', (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (!found) {
      res.json({
        connected: false,
        monitoring: false,
        asset: '',
        timeframe: 60,
        monitors: [],
        account_mode: 'PRACTICE',
        balance: 0,
        session_pnl: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        auto_trade: false,
      });
      return;
    }
    res.json(found.session.getStatus());
  });

  app.post('/api/monitor/start', async (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (!found || !found.session.connected) {
      res.status(401).json({ ok: false, message: 'Sessão não conectada à IQ Option.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const parsed = parseMonitorPayloads(body);
    if (!parsed.ok) {
      res.status(400).json({ ok: false, monitoring: false, message: parsed.error });
      return;
    }

    const parsedRisk = parseAutoTradeOptions(body);
    if (!parsedRisk.ok) {
      res.status(400).json({ ok: false, monitoring: false, message: parsedRisk.error });
      return;
    }

    if (typeof body.telegram_token === 'string' || typeof body.telegram_chat_id === 'string') {
      const tgToken = typeof body.telegram_token === 'string' ? body.telegram_token.trim() : '';
      const tgChatId = typeof body.telegram_chat_id === 'string' ? body.telegram_chat_id.trim() : '';
      if (tgToken && tgChatId) {
        found.session.updateTelegramConfig(tgToken, tgChatId);
      }
    }

    try {
      const result = await found.session.startMonitors(parsed.monitors, parsedRisk.options);
      res.json({
        ok: true,
        monitoring: true,
        active_count: result.activeCount,
        auto_trade: parsedRisk.options.auto_trade,
        message: result.message,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        monitoring: false,
        message: err instanceof Error ? err.message : 'Não foi possível iniciar o monitoramento.',
      });
    }
  });

  app.post('/api/monitor/stop', (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (!found) {
      res.json({ ok: true, monitoring: false, active_count: 0, message: 'Monitoramento pausado.' });
      return;
    }
    found.session.stopMonitor();
    res.json({
      ok: true,
      monitoring: false,
      active_count: 0,
      message: 'Monitoramento pausado na IQ Option.',
    });
  });

  app.get('/api/candles', (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    const assetParam = typeof req.query.asset === 'string' ? req.query.asset.trim().toUpperCase() : undefined;
    const tfParam = Number(req.query.timeframe);
    const limitParam = Number(req.query.limit);
    const safeTf = Number.isFinite(tfParam) && ALLOWED_TIMEFRAMES.has(tfParam) ? tfParam : undefined;
    const safeLimit = Number.isFinite(limitParam) ? Math.max(1, Math.min(350, Math.floor(limitParam))) : 310;

    if (!found) {
      res.json({ asset: assetParam ?? '', timeframe: safeTf ?? 60, candles: [] });
      return;
    }

    const result = found.session.getCandlesForAsset(assetParam, safeTf, safeLimit);
    res.json(result);
  });

  app.post('/api/script/validate', scriptLimiter, (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const code = typeof body.code === 'string' ? body.code : '';
    const asset =
      typeof body.asset === 'string' && body.asset.trim()
        ? body.asset.trim().toUpperCase()
        : 'EURUSD-OTC';
    const timeframe =
      typeof body.timeframe === 'number' && ALLOWED_TIMEFRAMES.has(body.timeframe)
        ? body.timeframe
        : 60;

    if (!code.trim()) {
      res.status(400).json({ ok: false, message: 'Informe o código do script QuadCode Lua.' });
      return;
    }
    if (code.length > MAX_SCRIPT_CHARS) {
      res.status(400).json({
        ok: false,
        message: `O script excede o limite de ${MAX_SCRIPT_CHARS} caracteres.`,
      });
      return;
    }

    let candles: Candle[] | null = null;
    let source: 'live_session' | 'custom_candles' | 'synthetic_backtest' = 'synthetic_backtest';

    if (Array.isArray(body.candles) && body.candles.length >= 20) {
      candles = (body.candles as Candle[]).slice(-350);
      source = 'custom_candles';
    } else {
      const found = getSessionFromRequest(req);
      const liveCandles = found?.session.getPrimaryCandles() ?? [];
      if (liveCandles.length >= 220) {
        candles = liveCandles;
        source = 'live_session';
      }
    }

    if (!candles) {
      candles = generateSyntheticCandles(asset, timeframe, 260, Math.floor(Date.now() / 1000));
      source = 'synthetic_backtest';
    }

    const result = evaluateStrategyScript(code, candles);
    const slimResult = {
      ...result,
      plots: result.plots.map((p) => ({ ...p, values: p.values.slice(-36) })),
      shapes: result.shapes.slice(-40),
    };

    res.json({
      ok: result.ok,
      result: slimResult,
      bars_used: candles.length,
      source,
    });
  });

  app.post('/api/telegram/test', telegramLimiter, async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const token = typeof body?.telegram_token === 'string' ? body.telegram_token.trim() : '';
    const chatId = typeof body?.telegram_chat_id === 'string' ? body.telegram_chat_id.trim() : '';

    if (!token || !chatId) {
      res.status(400).json({
        ok: false,
        sent: false,
        message: 'Preencha o Bot Token e o Chat ID do Telegram.',
      });
      return;
    }

    const result = await sendTelegramMessage(
      token,
      chatId,
      '✅ IQ Signal Monitor — Mensagem de teste recebida com sucesso!\nLeitura em tempo real · Disparo no fechamento da vela · Placar WIN/LOSS ativo.',
    );

    if (result.ok) {
      const found = getSessionFromRequest(req);
      if (found) {
        found.session.updateTelegramConfig(token, result.resolvedChatId);
      }
      res.json({
        ok: true,
        sent: true,
        resolved_chat_id: result.resolvedChatId,
        message: `Mensagem de teste enviada com sucesso para o Chat ID ${result.resolvedChatId}.`,
      });
    } else {
      res.status(400).json({
        ok: false,
        sent: false,
        message: result.error,
        suggested_chat_id: result.suggestedChatId,
      });
    }
  });

  app.post('/api/telegram/send', telegramLimiter, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = typeof body.telegram_token === 'string' ? body.telegram_token.trim() : '';
    const chatId = typeof body.telegram_chat_id === 'string' ? body.telegram_chat_id.trim() : '';
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, 2000) : '';

    if (!token || !chatId || !text) {
      res.status(400).json({
        ok: false,
        sent: false,
        message: 'Informe Bot Token, Chat ID numérico e o texto da mensagem.',
      });
      return;
    }

    const result = await sendTelegramMessage(token, chatId, text);
    if (result.ok) {
      const found = getSessionFromRequest(req);
      if (found) {
        found.session.updateTelegramConfig(token, result.resolvedChatId);
      }
      res.json({
        ok: true,
        sent: true,
        resolved_chat_id: result.resolvedChatId,
        message: `Mensagem enviada ao Telegram (${result.resolvedChatId}).`,
      });
    } else {
      res.status(400).json({
        ok: false,
        sent: false,
        message: result.error,
        suggested_chat_id: result.suggestedChatId,
      });
    }
  });

  app.post('/api/telegram/detect-chat', telegramLimiter, async (req: Request, res: Response) => {
    const body = req.body as Record<string, unknown>;
    const token = typeof body?.telegram_token === 'string' ? body.telegram_token.trim() : '';

    if (!token) {
      res.status(400).json({ ok: false, message: 'Informe o Bot Token primeiro para detectar o Chat ID.' });
      return;
    }

    try {
      const detected = await detectTelegramChats(token);
      if (detected.chats.length === 0) {
        res.status(404).json({
          ok: false,
          bot_username: detected.botUsername,
          message: `Bot @${detected.botUsername} autenticado, mas sem mensagens recentes. Abra @${detected.botUsername} no Telegram, clique em "Iniciar" (/start) ou envie um "oi" e clique novamente em "Detectar Chat ID".`,
        });
        return;
      }

      res.json({
        ok: true,
        bot_username: detected.botUsername,
        bot_name: detected.botName,
        chats: detected.chats,
        message: `Chat ID detectado para @${detected.botUsername}: ${detected.chats[0].chat_id} (${detected.chats[0].title}).`,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        message: err instanceof Error ? err.message : 'Falha ao consultar o bot no Telegram.',
      });
    }
  });

  app.get('/api/signals', (req: Request, res: Response) => {
    const found = getSessionFromRequest(req);
    if (!found) {
      res.json([]);
      return;
    }
    res.json(found.session.getSignals());
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { maxAge: '1h', index: false }));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`IQ Signal Monitor server running on http://0.0.0.0:${PORT}`);
  });

  const shutdown = (signalName: string) => {
    console.log(`Received ${signalName}, shutting down IQ Signal Monitor cleanly...`);
    clearInterval(cleanupInterval);
    for (const session of sessions.values()) {
      session.disconnect();
    }
    sessions.clear();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

void createServer();
