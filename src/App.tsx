import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccountModeModal } from './components/AccountModeModal';
import { CandleVisualizer } from './components/CandleVisualizer';
import { ConnectionPanel, type ConnectionFormValues } from './components/ConnectionPanel';
import { Header } from './components/Header';
import { KpiCards } from './components/KpiCards';
import { LogConsole } from './components/LogConsole';
import { MonitorPanel } from './components/MonitorPanel';
import { MultiAssetStrip } from './components/MultiAssetStrip';
import { ScriptManagerModal } from './components/ScriptManagerModal';
import { SignalsTable } from './components/SignalsTable';
import { ApiRequestError, backendApi } from './core/apiClient';
import {
  buildSimulatedAssetCatalog,
  selectTop10VolatileBestRated,
} from './core/assetCatalog';
import { DEFAULT_SCRIPTS } from './core/defaultScripts';
import {
  buildCandlesSignature,
  CHART_VISIBLE_BARS,
  evaluateSlotFromCandles,
  EXTERNAL_MAX_CANDLES_IN_MEMORY,
  extractMultiAssetStatusFrames,
  findMatchingSlotsForMonitor,
  formatInitialDiagnosticLog,
  mergeExternalCandles,
  normalizeExternalCandle,
  normalizeExternalCandles,
  validateAssetCandlesResponse,
  type SlotIndicatorEvaluation,
} from './core/externalStatusSync';
import { evaluateQuadCodeScript } from './core/quadcodeEngine';
import {
  generateSyntheticCandles,
  isSimulatedMarketOpen,
  SimulationEngine,
} from './core/simulator';
import {
  formatCurrency,
  formatPrice,
  formatSignedCurrency,
  formatTime,
  formatTimeframeShort,
  getExpirationMinutesForTimeframe,
  getSecondsToCandleClose,
  normalizeBackendUrl,
  splitClosedAndFormingCandles,
} from './core/strategy';
import {
  MAX_MONITOR_SLOTS,
  type AccountMode,
  type AppMode,
  type AutoTradeConfig,
  type AvailableAssetItem,
  type Candle,
  type ConnectionState,
  type LogEntry,
  type LogLevel,
  type MonitorSlotConfig,
  type MonitorSlotPayload,
  type MonitorSlotStatus,
  type MonitorStartRequest,
  type QuadCodeScriptDefinition,
  type SignalItem,
  type StatusResponse,
} from './types';

const SIMULATION_POLL_INTERVAL_MS = 1000;
const BACKEND_POLL_INTERVAL_MS = 2000;
const BACKEND_POLL_TIMEOUT_MS = 8000;
const SCRIPTS_STORAGE_KEY = 'iq_signal_monitor_scripts_v1';
const SLOTS_STORAGE_KEY = 'iq_signal_monitor_slots_v3';
const AUTO_TOP10_STORAGE_KEY = 'iq_signal_monitor_auto_top10_v1';

function nowTimeString(): string {
  return new Date().toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function loadSavedScripts(): QuadCodeScriptDefinition[] {
  if (typeof window === 'undefined') return DEFAULT_SCRIPTS;
  try {
    const raw = window.localStorage.getItem(SCRIPTS_STORAGE_KEY);
    if (!raw) return DEFAULT_SCRIPTS;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_SCRIPTS;
    const valid = parsed.filter(
      (item): item is QuadCodeScriptDefinition =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as QuadCodeScriptDefinition).id === 'string' &&
        typeof (item as QuadCodeScriptDefinition).name === 'string' &&
        typeof (item as QuadCodeScriptDefinition).code === 'string',
    );
    return valid.length > 0 ? valid : DEFAULT_SCRIPTS;
  } catch {
    return DEFAULT_SCRIPTS;
  }
}

function loadAutoTop10Pref(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(AUTO_TOP10_STORAGE_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

function buildSlotsFromAssets(
  topAssets: AvailableAssetItem[],
  defaultScriptId: string,
  prevTemplate?: MonitorSlotConfig,
): MonitorSlotConfig[] {
  const now = Date.now();
  return topAssets.slice(0, MAX_MONITOR_SLOTS).map((item, idx) => ({
    id: `slot-top-${now}-${idx + 1}`,
    asset: item.symbol.trim().toUpperCase(),
    timeframe: prevTemplate?.timeframe ?? 60,
    strategy: prevTemplate?.strategy ?? 'quadcode_script',
    consecutiveCandles: prevTemplate?.consecutiveCandles ?? 3,
    scriptId: prevTemplate?.scriptId ?? defaultScriptId,
    enabled: true,
  }));
}

function loadSavedSlots(initialCatalog: AvailableAssetItem[], autoTop10: boolean): MonitorSlotConfig[] {
  if (typeof window === 'undefined') {
    return autoTop10
      ? buildSlotsFromAssets(
          selectTop10VolatileBestRated(initialCatalog, MAX_MONITOR_SLOTS),
          DEFAULT_SCRIPTS[0].id,
        )
      : [];
  }
  try {
    const raw = window.localStorage.getItem(SLOTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const valid = parsed
          .slice(0, MAX_MONITOR_SLOTS)
          .filter(
            (item): item is MonitorSlotConfig =>
              Boolean(item) &&
              typeof item === 'object' &&
              typeof (item as MonitorSlotConfig).id === 'string' &&
              typeof (item as MonitorSlotConfig).asset === 'string' &&
              (item as MonitorSlotConfig).asset.trim().length > 0,
          );
        if (valid.length > 0 || !autoTop10) {
          return valid;
        }
      }
    }
  } catch {
    // Fall through to auto Top 10
  }

  if (!autoTop10) return [];
  const top10 = selectTop10VolatileBestRated(initialCatalog, MAX_MONITOR_SLOTS);
  return buildSlotsFromAssets(top10, DEFAULT_SCRIPTS[0].id);
}

export default function App() {
  const simulatorRef = useRef<SimulationEngine>(new SimulationEngine());
  const sessionTokenRef = useRef<string | null>(null);
  const logCounterRef = useRef<number>(0);

  const defaultBackendUrl =
    typeof window !== 'undefined' && window.location.origin.startsWith('http')
      ? window.location.origin
      : 'http://localhost:8000';

  const [mode, setMode] = useState<AppMode>('backend');
  const [connectionState, setConnectionState] = useState<ConnectionState>('disconnected');
  const [connected, setConnected] = useState(false);
  const [monitoring, setMonitoring] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [requires2fa, setRequires2fa] = useState(false);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [detectingTelegram, setDetectingTelegram] = useState(false);
  const initialCatalogRef = useRef<AvailableAssetItem[] | null>(null);
  if (!initialCatalogRef.current) {
    initialCatalogRef.current = buildSimulatedAssetCatalog(isSimulatedMarketOpen);
  }

  const [autoTop10Enabled, setAutoTop10Enabled] = useState<boolean>(() => loadAutoTop10Pref());
  const [availableAssets, setAvailableAssets] = useState<AvailableAssetItem[]>(
    () => initialCatalogRef.current ?? [],
  );
  const [catalogSource, setCatalogSource] = useState<'live_iq' | 'catalog'>('catalog');
  const [loadingAssets, setLoadingAssets] = useState(false);

  // Account Mode (always starts in PRACTICE) & Balance / Risk Metrics
  const [accountMode, setAccountMode] = useState<AccountMode>('PRACTICE');
  const [balance, setBalance] = useState<number | null>(null);
  const [sessionPnl, setSessionPnl] = useState<number>(0);
  const [wins, setWins] = useState<number>(0);
  const [losses, setLosses] = useState<number>(0);
  const [ties, setTies] = useState<number>(0);
  const [stopReason, setStopReason] = useState<string | null>(null);
  const [realConfirmOpen, setRealConfirmOpen] = useState(false);
  const [switchingAccount, setSwitchingAccount] = useState(false);

  // Operation Mode (always starts in signals_only — never executes orders by default)
  const [autoTradeConfig, setAutoTradeConfig] = useState<AutoTradeConfig>({
    operationMode: 'signals_only',
    marketType: 'binary',
    amount: 2.0,
    expiration: 1,
    stopWin: 20.0,
    stopLoss: 10.0,
  });

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [telegramFeedback, setTelegramFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
    suggestedChatId?: string;
  } | null>(null);

  // Credentials are kept strictly in React memory — NEVER persisted to localStorage or sessionStorage
  const [formValues, setFormValues] = useState<ConnectionFormValues>({
    backendUrl: defaultBackendUrl,
    email: '',
    password: '',
    twoFaCode: '',
    telegramToken: '',
    telegramChatId: '',
  });
  const telegramCredsRef = useRef<{ token: string; chatId: string }>({ token: '', chatId: '' });
  telegramCredsRef.current = {
    token: formValues.telegramToken.trim(),
    chatId: formValues.telegramChatId.trim(),
  };

  const [scripts, setScripts] = useState<QuadCodeScriptDefinition[]>(() => loadSavedScripts());
  const [slots, setSlots] = useState<MonitorSlotConfig[]>(() =>
    loadSavedSlots(initialCatalogRef.current ?? [], loadAutoTop10Pref()),
  );
  const [selectedSlotId, setSelectedSlotId] = useState<string>(() => {
    const initial = loadSavedSlots(initialCatalogRef.current ?? [], loadAutoTop10Pref());
    return initial[0]?.id ?? '';
  });
  const [scriptModalOpen, setScriptModalOpen] = useState(false);
  const [scriptModalInitialId, setScriptModalInitialId] = useState<string>(DEFAULT_SCRIPTS[0].id);

  const [slotStatuses, setSlotStatuses] = useState<Record<string, MonitorSlotStatus>>({});
  const [externalSingleAssetOnly, setExternalSingleAssetOnly] = useState(false);
  const [signals, setSignals] = useState<SignalItem[]>([]);
  const [lastPollTime, setLastPollTime] = useState<string | null>(null);
  const [monitoringStartedAtMs, setMonitoringStartedAtMs] = useState<number | null>(null);
  const [monitoringElapsedSec, setMonitoringElapsedSec] = useState<number>(0);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());

  const [logs, setLogs] = useState<LogEntry[]>(() => [
    {
      id: 'init-1',
      timestamp: nowTimeString(),
      level: 'info',
      source: 'SISTEMA',
      message:
        `IQ Signal Monitor iniciado em Conexão Real (IQ Option) · Conta PRACTICE · Top ${MAX_MONITOR_SLOTS} ativos abertos com maior volatilidade e melhor avaliação carregados automaticamente (troque qualquer ativo pelo catálogo completo).`,
    },
  ]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SCRIPTS_STORAGE_KEY, JSON.stringify(scripts));
    } catch {
      // Ignore storage quota errors
    }
  }, [scripts]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SLOTS_STORAGE_KEY, JSON.stringify(slots));
    } catch {
      // Ignore storage quota errors
    }
  }, [slots]);

  useEffect(() => {
    try {
      window.localStorage.setItem(AUTO_TOP10_STORAGE_KEY, String(autoTop10Enabled));
    } catch {
      // Ignore storage quota errors
    }
  }, [autoTop10Enabled]);

  // Live 1-second active monitoring uptime clock
  useEffect(() => {
    if (!monitoring) {
      setMonitoringStartedAtMs(null);
      setMonitoringElapsedSec(0);
      return;
    }

    const startMs = monitoringStartedAtMs ?? Date.now();
    if (monitoringStartedAtMs === null) {
      setMonitoringStartedAtMs(startMs);
    }

    const updateElapsed = () => {
      const now = Date.now();
      setNowTickMs(now);
      setMonitoringElapsedSec(Math.max(0, Math.floor((now - startMs) / 1000)));
    };
    updateElapsed();
    const timerId = window.setInterval(updateElapsed, 1000);
    return () => {
      window.clearInterval(timerId);
    };
  }, [monitoring, monitoringStartedAtMs]);

  const appendLog = useCallback(
    (level: LogLevel, source: LogEntry['source'], message: string) => {
      logCounterRef.current += 1;
      const entry: LogEntry = {
        id: `log-${Date.now()}-${logCounterRef.current}`,
        timestamp: nowTimeString(),
        level,
        source,
        message,
      };
      setLogs((prev) => [entry, ...prev].slice(0, 150));
    },
    [],
  );

  const updateFormValues = useCallback((patch: Partial<ConnectionFormValues>) => {
    setFormValues((prev) => ({ ...prev, ...patch }));
  }, []);

  const updateAutoTradeConfig = useCallback((patch: Partial<AutoTradeConfig>) => {
    setAutoTradeConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const selectedSlot = useMemo(
    () => slots.find((s) => s.id === selectedSlotId) ?? slots[0],
    [slots, selectedSlotId],
  );
  const selectedSlotRef = useRef<MonitorSlotConfig | undefined>(selectedSlot);
  selectedSlotRef.current = selectedSlot;
  const slotsRef = useRef<MonitorSlotConfig[]>(slots);
  slotsRef.current = slots;
  const scriptsRef = useRef<QuadCodeScriptDefinition[]>(scripts);
  scriptsRef.current = scripts;
  const backendUrlRef = useRef<string>(formValues.backendUrl);
  backendUrlRef.current = formValues.backendUrl;
  const modeRef = useRef<AppMode>(mode);
  modeRef.current = mode;
  const connectedRef = useRef<boolean>(connected);
  connectedRef.current = connected;
  const monitoringRef = useRef<boolean>(monitoring);
  monitoringRef.current = monitoring;
  const accountModeRef = useRef<AccountMode>(accountMode);
  accountModeRef.current = accountMode;
  const autoTradeConfigRef = useRef<AutoTradeConfig>(autoTradeConfig);
  autoTradeConfigRef.current = autoTradeConfig;

  // Refs for external backend 2000ms polling & full 310+ candle in-memory buffer
  const backendPollInFlightRef = useRef<boolean>(false);
  const consecutivePollErrorsRef = useRef<number>(0);
  const externalCandlesByKeyRef = useRef<Map<string, Candle[]>>(new Map());
  const externalEvalCacheRef = useRef<
    Map<string, { sig: string; evalResult: SlotIndicatorEvaluation }>
  >(new Map());
  const externalBackfilledKeyRef = useRef<Set<string>>(new Set());
  const externalServerSingleAssetOnlyRef = useRef<boolean>(false);
  const initialDiagnosticStateRef = useRef<'none' | 'empty' | 'loaded'>('none');
  const lastBackendErrorRef = useRef<string | null>(null);
  const lastFocusedServerAssetRef = useRef<string>('');
  const loggedAssetErrorsRef = useRef<Map<string, string>>(new Map());
  const opcodeRefreshTimerRef = useRef<number | null>(null);
  const serverSignalsRef = useRef<SignalItem[]>([]);
  const clientSignalsRef = useRef<SignalItem[]>([]);
  const emittedClientSignalKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    return () => {
      if (opcodeRefreshTimerRef.current !== null) {
        window.clearTimeout(opcodeRefreshTimerRef.current);
        opcodeRefreshTimerRef.current = null;
      }
    };
  }, []);

  const selectedLiveStatus = useMemo(() => {
    if (!selectedSlot) return undefined;
    const candidate = slotStatuses[selectedSlot.id];
    if (!candidate) return undefined;
    if (candidate.asset.trim().toUpperCase() !== selectedSlot.asset.trim().toUpperCase()) {
      return undefined;
    }
    return candidate;
  }, [selectedSlot, slotStatuses]);

  const handleRequestRealMode = useCallback(() => {
    setRealConfirmOpen(true);
  }, []);

  const handleConfirmRealMode = useCallback(async () => {
    setSwitchingAccount(true);
    setErrorMessage(null);
    try {
      if (mode === 'simulation') {
        const res = simulatorRef.current.setAccountMode('REAL');
        setAccountMode(res.mode);
        setBalance(res.balance);
        setStopReason(null);
        setRealConfirmOpen(false);
        appendLog(
          'warning',
          'CONTA',
          `${res.message} Saldo simulado: ${formatCurrency(res.balance)}.`,
        );
      } else {
        if (!connected) {
          setErrorMessage('Conecte-se ao backend antes de alternar para Conta REAL.');
          setRealConfirmOpen(false);
          appendLog('warning', 'CONTA', 'Conecte-se primeiro para alternar para Conta REAL.');
          return;
        }
        appendLog('warning', 'API', `POST ${formValues.backendUrl}/api/account/mode { mode: "REAL" }`);
        const res = await backendApi.setAccountMode(
          formValues.backendUrl,
          'REAL',
          sessionTokenRef.current,
        );
        setAccountMode(res.mode);
        setBalance(res.balance);
        setStopReason(null);
        setRealConfirmOpen(false);
        appendLog(
          'warning',
          'CONTA',
          `CONTA REAL ATIVADA — Saldo atual: ${formatCurrency(res.balance)}. Atenção ao Auto-Trade!`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao alternar para Conta REAL.';
      setErrorMessage(msg);
      appendLog('error', 'CONTA', msg);
    } finally {
      setSwitchingAccount(false);
    }
  }, [mode, connected, formValues.backendUrl, appendLog]);

  const handleSwitchToPractice = useCallback(async () => {
    setSwitchingAccount(true);
    setErrorMessage(null);
    try {
      if (mode === 'simulation') {
        const res = simulatorRef.current.setAccountMode('PRACTICE');
        setAccountMode(res.mode);
        setBalance(res.balance);
        setStopReason(null);
        appendLog(
          'success',
          'CONTA',
          `Retornado para CONTA PRACTICE (Treinamento). Saldo: ${formatCurrency(res.balance)}.`,
        );
      } else if (connected) {
        const res = await backendApi.setAccountMode(
          formValues.backendUrl,
          'PRACTICE',
          sessionTokenRef.current,
        );
        setAccountMode(res.mode);
        setBalance(res.balance);
        setStopReason(null);
        appendLog(
          'success',
          'CONTA',
          `Retornado para CONTA PRACTICE (Treinamento). Saldo: ${formatCurrency(res.balance)}.`,
        );
      } else {
        setAccountMode('PRACTICE');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao retornar para Conta PRACTICE.';
      setErrorMessage(msg);
      appendLog('error', 'CONTA', msg);
    } finally {
      setSwitchingAccount(false);
    }
  }, [mode, connected, formValues.backendUrl, appendLog]);

  const handleAddSlot = useCallback(
    (rawSymbol: string) => {
      const cleanSymbol = rawSymbol.trim().toUpperCase();
      if (!cleanSymbol || !/^[A-Z0-9._-]{2,24}$/.test(cleanSymbol)) {
        const msg = 'Código de ativo inválido. Use letras, números, ponto ou hífen (ex.: EURUSD-OTC, AAPL, BTCUSD).';
        setErrorMessage(msg);
        appendLog('warning', 'MONITOR', msg);
        return;
      }

      setErrorMessage(null);
      setSlots((prev) => {
        if (prev.length >= MAX_MONITOR_SLOTS) {
          appendLog(
            'warning',
            'MONITOR',
            `Limite de ${MAX_MONITOR_SLOTS} ativos simultâneos atingido.`,
          );
          return prev;
        }
        const newSlot: MonitorSlotConfig = {
          id: `slot-${Date.now()}-${prev.length + 1}`,
          asset: cleanSymbol,
          timeframe: 60,
          strategy: 'quadcode_script',
          consecutiveCandles: 3,
          scriptId: scripts[0]?.id ?? DEFAULT_SCRIPTS[0].id,
          enabled: true,
        };
        setSelectedSlotId(newSlot.id);
        appendLog(
          'info',
          'MONITOR',
          `Ativo adicionado: ${cleanSymbol} (${prev.length + 1}/${MAX_MONITOR_SLOTS}).`,
        );
        return [...prev, newSlot];
      });
    },
    [scripts, appendLog],
  );

  const handleSelectSlot = useCallback((slotId: string) => {
    setSelectedSlotId(slotId);
    if (modeRef.current !== 'backend' || !connectedRef.current) return;
    const targetSlot = slotsRef.current.find((s) => s.id === slotId);
    const cleanAsset = targetSlot?.asset.trim().toUpperCase() ?? '';
    if (!cleanAsset || cleanAsset === lastFocusedServerAssetRef.current) return;
    lastFocusedServerAssetRef.current = cleanAsset;
    void backendApi
      .focusMonitor(backendUrlRef.current, cleanAsset, sessionTokenRef.current)
      .catch(() => {
        // Non-fatal: UI already switched immediately using in-memory candles_by_asset buffer
      });
  }, []);

  const handleRemoveSlot = useCallback(
    (slotId: string) => {
      setSlots((prev) => {
        const removed = prev.find((s) => s.id === slotId);
        const next = prev.filter((s) => s.id !== slotId);
        if (selectedSlotId === slotId) {
          setSelectedSlotId(next[0]?.id ?? '');
        }
        if (removed) {
          appendLog('info', 'MONITOR', `Ativo removido: ${removed.asset}.`);
        }
        return next;
      });
      setSlotStatuses((prev) => {
        if (!prev[slotId]) return prev;
        const copy = { ...prev };
        delete copy[slotId];
        return copy;
      });
    },
    [selectedSlotId, appendLog],
  );

  const applyTop10FromCatalog = useCallback(
    (sourceAssets: AvailableAssetItem[], sourceLabel: string) => {
      const top10 = selectTop10VolatileBestRated(sourceAssets, MAX_MONITOR_SLOTS);
      if (top10.length === 0) {
        appendLog(
          'warning',
          'MONITOR',
          `Nenhum ativo aberto disponível no momento para preencher o Top ${MAX_MONITOR_SLOTS} automático.`,
        );
        return;
      }

      const currentSlots = slotsRef.current;
      const nextSlots = buildSlotsFromAssets(
        top10,
        scriptsRef.current[0]?.id ?? DEFAULT_SCRIPTS[0].id,
        currentSlots[0],
      );
      slotsRef.current = nextSlots;
      selectedSlotRef.current = nextSlots[0];
      setSlots(nextSlots);
      setSelectedSlotId(nextSlots[0]?.id ?? '');
      setSlotStatuses({});

      const preview = top10
        .slice(0, 4)
        .map((a) => `${a.symbol} (Vol ${Math.round(a.volatility)} · ★${Math.round(a.rating)})`)
        .join(', ');
      appendLog(
        'success',
        'MONITOR',
        `Top ${top10.length} ativos abertos (maior volatilidade + avaliação) selecionados automaticamente [${sourceLabel}]: ${preview}${top10.length > 4 ? '...' : ''}.`,
      );
    },
    [appendLog],
  );

  const handleReplaceSlotAsset = useCallback(
    (slotId: string, rawSymbol: string) => {
      const cleanSymbol = rawSymbol.trim().toUpperCase();
      if (!cleanSymbol || !/^[A-Z0-9._-]{2,24}$/.test(cleanSymbol)) {
        const msg =
          'Código de ativo inválido. Use letras, números, ponto ou hífen (ex.: EURUSD-OTC, AAPL, NVDA, PETR4).';
        setErrorMessage(msg);
        appendLog('warning', 'MONITOR', msg);
        return;
      }

      setErrorMessage(null);
      setSlots((prev) => {
        const target = prev.find((s) => s.id === slotId);
        if (!target) return prev;
        appendLog('info', 'MONITOR', `Ativo trocado: ${target.asset} → ${cleanSymbol}.`);
        return prev.map((s) => (s.id === slotId ? { ...s, asset: cleanSymbol, enabled: true } : s));
      });
      setSlotStatuses((prev) => {
        if (!prev[slotId]) return prev;
        const copy = { ...prev };
        delete copy[slotId];
        return copy;
      });
      setSelectedSlotId(slotId);
    },
    [appendLog],
  );

  const handleUpdateSlot = useCallback((slotId: string, patch: Partial<MonitorSlotConfig>) => {
    setSlots((prev) => prev.map((s) => (s.id === slotId ? { ...s, ...patch } : s)));
    if (typeof patch.asset === 'string') {
      setSlotStatuses((prev) => {
        if (!prev[slotId]) return prev;
        const copy = { ...prev };
        delete copy[slotId];
        return copy;
      });
    }
    if (typeof patch.timeframe === 'number') {
      const syncedExp = getExpirationMinutesForTimeframe(patch.timeframe);
      setAutoTradeConfig((prev) =>
        prev.expiration === syncedExp ? prev : { ...prev, expiration: syncedExp },
      );
    }
  }, []);

  const handleRefreshAssets = useCallback(async () => {
    setLoadingAssets(true);
    try {
      if (mode === 'backend' && connected) {
        const res = await backendApi.getAssets(formValues.backendUrl, sessionTokenRef.current, true);
        if (res.ok && Array.isArray(res.assets) && res.assets.length > 0) {
          setAvailableAssets(res.assets);
          setCatalogSource('live_iq');
          const openCount = res.assets.filter((a) => a.is_open).length;
          appendLog(
            'info',
            'API',
            `Catálogo da IQ Option atualizado: ${res.assets.length} ativos (${openCount} disponíveis).`,
          );
          return res.assets;
        }
      } else {
        const simRes = simulatorRef.current.getAvailableAssets();
        setAvailableAssets(simRes.assets);
        setCatalogSource('catalog');
        appendLog(
          'info',
          'SIMULADOR',
          `Catálogo atualizado: ${simRes.assets.length} ativos (${simRes.open_count ?? 0} abertos no horário atual).`,
        );
        return simRes.assets;
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingAssets(false);
    }
    return availableAssets;
  }, [mode, connected, formValues.backendUrl, availableAssets, appendLog]);

  const handleApplyTop10Now = useCallback(async () => {
    if (monitoring) return;
    const latest = (await handleRefreshAssets()) ?? availableAssets;
    applyTop10FromCatalog(
      latest,
      mode === 'backend' && connected ? 'IQ Option ao vivo' : 'Ranking Volatilidade + Avaliação',
    );
  }, [monitoring, handleRefreshAssets, availableAssets, applyTop10FromCatalog, mode, connected]);

  const handleOpenScripts = useCallback(
    (scriptId?: string) => {
      setScriptModalInitialId(
        scriptId || selectedSlot?.scriptId || scripts[0]?.id || DEFAULT_SCRIPTS[0].id,
      );
      setScriptModalOpen(true);
    },
    [selectedSlot, scripts],
  );

  const handleSaveScript = useCallback(
    (updated: QuadCodeScriptDefinition) => {
      setScripts((prev) => {
        const exists = prev.some((s) => s.id === updated.id);
        return exists ? prev.map((s) => (s.id === updated.id ? updated : s)) : [...prev, updated];
      });
      appendLog('info', 'SCRIPT', `Script "${updated.name}" salvo.`);
    },
    [appendLog],
  );

  const handleCreateScript = useCallback((): QuadCodeScriptDefinition => {
    const created: QuadCodeScriptDefinition = {
      id: `script-${Date.now()}`,
      name: 'Novo Script QuadCode',
      shortName: 'NOVO SCRIPT',
      code: `instrument {\n    name = "Novo Script QuadCode",\n    short_name = "NOVO SCRIPT",\n    overlay = true\n}\n\nema9 = ema(close, 9)\nema21 = ema(close, 21)\nplot(ema9, "EMA 9", "#00E5FF", 2)\nplot(ema21, "EMA 21", "#FFD700", 2)\n\ncompra = ema9 > ema21 and ema9[1] <= ema21[1]\nvenda = ema9 < ema21 and ema9[1] >= ema21[1]\n\nplot_shape(compra, "CALL", shape_style.arrowup, shape_size.large, "#00FF88", shape_location.belowbar, 0, "CALL", "#00FF88")\nplot_shape(venda, "PUT", shape_style.arrowdown, shape_size.large, "#FF3355", shape_location.abovebar, 0, "PUT", "#FF3355")\n`,
      updatedAt: new Date().toISOString(),
    };
    setScripts((prev) => [...prev, created]);
    appendLog('info', 'SCRIPT', 'Novo script QuadCode criado na biblioteca.');
    return created;
  }, [appendLog]);

  const handleDeleteScript = useCallback(
    (scriptId: string) => {
      setScripts((prev) => {
        if (prev.length <= 1) return prev;
        const remaining = prev.filter((s) => s.id !== scriptId);
        const fallbackId = remaining[0].id;
        setSlots((slotPrev) =>
          slotPrev.map((slot) =>
            slot.scriptId === scriptId ? { ...slot, scriptId: fallbackId } : slot,
          ),
        );
        return remaining;
      });
      appendLog('info', 'SCRIPT', 'Script removido da biblioteca.');
    },
    [appendLog],
  );

  const handleApplyScriptToSelectedSlot = useCallback(
    (scriptId: string) => {
      if (!selectedSlot) return;
      handleUpdateSlot(selectedSlot.id, {
        strategy: 'quadcode_script',
        scriptId,
      });
      const sc = scripts.find((s) => s.id === scriptId);
      appendLog(
        'success',
        'SCRIPT',
        `Script "${sc?.shortName || sc?.name || scriptId}" aplicado ao ativo ${selectedSlot.asset}.`,
      );
    },
    [selectedSlot, scripts, handleUpdateSlot, appendLog],
  );

  const handleValidateScript = useCallback(
    async (code: string) => {
      const targetAsset = selectedSlot?.asset || 'EURUSD-OTC';
      const targetTf = selectedSlot?.timeframe || 60;

      if (mode === 'backend') {
        try {
          const res = await backendApi.validateScript(
            formValues.backendUrl,
            { code, asset: targetAsset, timeframe: targetTf },
            sessionTokenRef.current,
          );
          appendLog(
            res.result.ok ? 'success' : 'error',
            'SCRIPT',
            res.result.ok
              ? `Validação concluída (${res.bars_used} velas): ${res.result.summary.totalCalls} CALL, ${res.result.summary.totalPuts} PUT.`
              : `Erro no script: ${res.result.error}`,
          );
          return {
            result: res.result,
            barsUsed: res.bars_used,
            source: res.source,
          };
        } catch {
          // Fallback cleanly to local sandbox evaluation
        }
      }

      const candles = generateSyntheticCandles(
        targetAsset,
        targetTf,
        260,
        Math.floor(Date.now() / 1000),
      );
      const result = evaluateQuadCodeScript(code, candles);
      appendLog(
        result.ok ? 'success' : 'error',
        'SCRIPT',
        result.ok
          ? `Backtest sandbox (${candles.length} velas): ${result.summary.totalCalls} CALL, ${result.summary.totalPuts} PUT, ${result.plots.length} linhas.`
          : `Erro no script: ${result.error}`,
      );
      return {
        result,
        barsUsed: candles.length,
        source: 'synthetic_backtest',
      };
    },
    [mode, formValues.backendUrl, selectedSlot, appendLog],
  );

  const handleModeChange = useCallback(
    (nextMode: AppMode) => {
      if (nextMode === mode) return;

      if (opcodeRefreshTimerRef.current !== null) {
        window.clearTimeout(opcodeRefreshTimerRef.current);
        opcodeRefreshTimerRef.current = null;
      }

      if (mode === 'backend' && (connected || sessionTokenRef.current)) {
        void backendApi.disconnect(formValues.backendUrl, sessionTokenRef.current).catch(() => {});
        sessionTokenRef.current = null;
      }
      simulatorRef.current.disconnect();
      setConnected(false);
      setMonitoring(false);
      setRequires2fa(false);
      setConnectionState('disconnected');
      setAccountMode('PRACTICE');
      setBalance(nextMode === 'simulation' ? 10000.0 : null);
      setSessionPnl(0);
      setWins(0);
      setLosses(0);
      setTies(0);
      setStopReason(null);
      setErrorMessage(null);
      setInfoMessage(null);
      setTelegramFeedback(null);
      setLastPollTime(null);
      setSlotStatuses({});
      setExternalSingleAssetOnly(false);
      externalServerSingleAssetOnlyRef.current = false;
      externalCandlesByKeyRef.current.clear();
      externalEvalCacheRef.current.clear();
      externalBackfilledKeyRef.current.clear();
      lastFocusedServerAssetRef.current = '';
      loggedAssetErrorsRef.current.clear();
      serverSignalsRef.current = [];
      clientSignalsRef.current = [];
      emittedClientSignalKeysRef.current.clear();
      initialDiagnosticStateRef.current = 'none';
      lastBackendErrorRef.current = null;
      const freshCatalog = buildSimulatedAssetCatalog(isSimulatedMarketOpen);
      setAvailableAssets(freshCatalog);
      setCatalogSource('catalog');
      setSignals([]);
      setMode(nextMode);

      if (nextMode === 'simulation') {
        appendLog(
          'info',
          'SIMULADOR',
          'Alternado para Simulação (Offline — não valida credenciais da IQ Option). Cotações sintéticas respeitam horários de mercado aberto/fechado.',
        );
      } else {
        appendLog(
          'info',
          'API',
          `Alternado para Conexão Real IQ Option (${formValues.backendUrl}). Informe seu e-mail e senha reais da IQ Option.`,
        );
      }
    },
    [mode, connected, formValues.backendUrl, appendLog],
  );

  const mergeServerAndClientSignals = useCallback(
    (serverList: SignalItem[], clientList: SignalItem[]): SignalItem[] => {
      if (clientList.length === 0) return serverList;
      if (serverList.length === 0) return clientList;

      const byId = new Set(serverList.map((s) => s.id));
      const serverSignatures = new Set(
        serverList.flatMap((s) => {
          const cleanAsset = s.asset.trim().toUpperCase();
          const tf = Math.max(60, s.timeframe || 60);
          const tsSec = Math.floor(new Date(s.timestamp).getTime() / 1000);
          const bucket = Math.floor(tsSec / tf);
          const keys = [`${cleanAsset}:${s.timeframe}:${s.direction}:${bucket}`];
          if (typeof s.entry_candle_to === 'number' && s.entry_candle_to > 0) {
            keys.push(`${cleanAsset}:${s.timeframe}:${s.direction}:bar:${s.entry_candle_to}`);
          }
          return keys;
        }),
      );

      const merged = [...serverList];
      for (const cSig of clientList) {
        if (byId.has(cSig.id)) continue;
        const cleanAsset = cSig.asset.trim().toUpperCase();
        const tf = Math.max(60, cSig.timeframe || 60);
        const tsSec = Math.floor(new Date(cSig.timestamp).getTime() / 1000);
        const bucket = Math.floor(tsSec / tf);
        const sigKey = `${cleanAsset}:${cSig.timeframe}:${cSig.direction}:${bucket}`;
        const barKey =
          typeof cSig.entry_candle_to === 'number' && cSig.entry_candle_to > 0
            ? `${cleanAsset}:${cSig.timeframe}:${cSig.direction}:bar:${cSig.entry_candle_to}`
            : null;
        if (serverSignatures.has(sigKey) || (barKey && serverSignatures.has(barKey))) continue;
        merged.push(cSig);
      }

      merged.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      return merged.slice(0, 200);
    },
    [],
  );

  const syncMergedSignalsState = useCallback(() => {
    setSignals(mergeServerAndClientSignals(serverSignalsRef.current, clientSignalsRef.current));
  }, [mergeServerAndClientSignals]);

  const dispatchClientLiveTrigger = useCallback(
    (slot: MonitorSlotConfig, evalResult: SlotIndicatorEvaluation, fullCandles: Candle[]) => {
      if (!monitoringRef.current || !evalResult.liveTrigger || fullCandles.length === 0) return;

      const cleanAsset = slot.asset.trim().toUpperCase();
      const tf = slot.timeframe || 60;
      const trigger = evalResult.liveTrigger;
      const key = `${cleanAsset}:${tf}:${trigger.direction}:${trigger.signalBarTo}`;
      if (emittedClientSignalKeysRef.current.has(key)) return;
      emittedClientSignalKeysRef.current.add(key);

      const closedCandle =
        fullCandles.find((c) => c.to === trigger.signalBarTo) ??
        fullCandles[Math.max(0, (evalResult.closedCandleCount || fullCandles.length) - 1)] ??
        fullCandles[fullCandles.length - 1];
      const nowIso = new Date().toISOString();
      const expMin = getExpirationMinutesForTimeframe(tf);
      const sourceLabel =
        slot.strategy === 'quadcode_script'
          ? evalResult.scriptName || 'Script QuadCode'
          : slot.strategy === 'sma100_macd_rsi'
            ? 'SMA 100 + MACD + RSI'
            : `Velas ${slot.consecutiveCandles}x`;

      const summary = evalResult.conditionsSummary;
      const metConditionLabels = summary
        ? [
            ...summary.sharedConditions.filter((c) => c.met).map((c) => c.label),
            ...(trigger.direction === 'CALL' ? summary.callConditions : summary.putConditions)
              .filter((c) => c.met)
              .map((c) => c.label),
          ]
        : [];

      const tradeCfg = autoTradeConfigRef.current;
      const isAutoTrade = tradeCfg.operationMode === 'auto_trade';

      const localId = `client-sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const newSig: SignalItem = {
        id: localId,
        timestamp: nowIso,
        asset: cleanAsset,
        timeframe: tf,
        direction: trigger.direction,
        price: closedCandle.close,
        source: `${sourceLabel} (Fechamento)`,
        telegram_sent: false,
        order_executed: false,
        account_mode: accountModeRef.current,
        market_type: tradeCfg.marketType,
        amount: isAutoTrade ? tradeCfg.amount : undefined,
        expiration: expMin,
        result: 'PENDING',
        entry_candle_to: closedCandle.to,
        trigger_seconds_left: 0,
      };

      clientSignalsRef.current = [newSig, ...clientSignalsRef.current].slice(0, 120);
      syncMergedSignalsState();

      appendLog(
        'success',
        'SCRIPT',
        `Sinal ${trigger.direction} no fechamento da vela em ${cleanAsset} (${formatTimeframeShort(tf)}) @ ${formatPrice(closedCandle.close, cleanAsset)} · ${sourceLabel}.`,
      );

      const { token: tgToken, chatId: tgChatId } = telegramCredsRef.current;

      if (modeRef.current === 'backend') {
        void backendApi
          .executeTrade(
            backendUrlRef.current,
            {
              asset: cleanAsset,
              direction: trigger.direction,
              timeframe: tf,
              expiration: expMin,
              price: closedCandle.close,
              entry_candle_to: closedCandle.to,
              source: sourceLabel,
              script_name: sourceLabel,
              auto_trade: isAutoTrade,
              market_type: tradeCfg.marketType,
              amount: tradeCfg.amount,
              stop_win: tradeCfg.stopWin,
              stop_loss: tradeCfg.stopLoss,
              conditions_summary: metConditionLabels,
              send_telegram: true,
              telegram_token: tgToken || undefined,
              telegram_chat_id: tgChatId || undefined,
            },
            sessionTokenRef.current,
          )
          .then((res) => {
            const effectiveOrderError =
              res.order_error ?? (!res.order_executed && isAutoTrade ? res.message ?? null : null);
            clientSignalsRef.current = clientSignalsRef.current.map((item) =>
              item.id === localId
                ? {
                    ...item,
                    ...(res.signal ?? {}),
                    id: res.signal?.id ?? item.id,
                    order_id: res.order_id ?? res.signal?.order_id ?? item.order_id,
                    order_executed: Boolean(res.order_executed),
                    order_error: effectiveOrderError,
                    market_type: res.market_type ?? res.signal?.market_type ?? item.market_type,
                    account_mode: res.account_mode ?? res.signal?.account_mode ?? item.account_mode,
                    telegram_sent: Boolean(res.telegram_sent),
                    telegram_error: res.telegram_error ?? null,
                  }
                : item,
            );
            syncMergedSignalsState();

            if (res.order_executed) {
              appendLog(
                'success',
                'ORDEM',
                `Ordem ${trigger.direction} aberta em ${cleanAsset} [${(res.market_type ?? tradeCfg.marketType).toUpperCase()} · ${res.account_mode ?? accountModeRef.current}] · Valor ${formatCurrency(tradeCfg.amount)} · Exp ${expMin}m · ID #${res.order_id ?? 'OK'}.`,
              );
            } else if (isAutoTrade && effectiveOrderError) {
              appendLog(
                'error',
                'ORDEM',
                `Falha ao abrir ordem ${trigger.direction} em ${cleanAsset}: ${effectiveOrderError}`,
              );
            }

            if (res.telegram_sent) {
              appendLog(
                'success',
                'TELEGRAM',
                `Alerta ${trigger.direction} em ${cleanAsset} enviado ao Telegram pelo backend.`,
              );
            } else if (res.telegram_error) {
              appendLog('warning', 'TELEGRAM', `Telegram (${cleanAsset}): ${res.telegram_error}`);
            }

            if (res.stop_reason) {
              setStopReason(res.stop_reason);
              appendLog('warning', 'MONITOR', res.stop_reason);
            }
          })
          .catch((execErr) => {
            const errMsg =
              execErr instanceof Error
                ? execErr.message
                : 'Erro ao acionar /api/trade/execute no backend.';
            clientSignalsRef.current = clientSignalsRef.current.map((item) =>
              item.id === localId
                ? {
                    ...item,
                    order_executed: false,
                    order_error: isAutoTrade ? errMsg : null,
                    telegram_sent: false,
                    telegram_error: errMsg,
                  }
                : item,
            );
            syncMergedSignalsState();
            appendLog(
              'error',
              'ORDEM',
              `Erro ao enviar sinal/ordem ${trigger.direction} (${cleanAsset}) ao servidor: ${errMsg}`,
            );
          });
        return;
      }

      if (modeRef.current === 'simulation' && tgToken && tgChatId) {
        const emoji = trigger.direction === 'CALL' ? '🟢' : '🔴';
        const text = [
          `${emoji} SINAL ${trigger.direction} — ${cleanAsset} (Fechamento)`,
          `• Timeframe: ${formatTimeframeShort(tf)} (${tf}s) | Expiração: ${expMin} min`,
          `• Preço: ${formatPrice(closedCandle.close, cleanAsset)}`,
          `• Estratégia: ${sourceLabel}`,
          `• Conta: ${accountModeRef.current} | Somente Sinal`,
        ].join('\n');
        void backendApi
          .sendTelegram(defaultBackendUrl, {
            telegram_token: tgToken,
            telegram_chat_id: tgChatId,
            text,
          })
          .then(() => {
            clientSignalsRef.current = clientSignalsRef.current.map((item) =>
              item.id === localId ? { ...item, telegram_sent: true, telegram_error: null } : item,
            );
            syncMergedSignalsState();
            appendLog(
              'success',
              'TELEGRAM',
              `Sinal ${trigger.direction} em ${cleanAsset} entregue ao Telegram (${tgChatId}).`,
            );
          })
          .catch((tgErr) => {
            const errMsg = tgErr instanceof Error ? tgErr.message : 'Erro no Telegram.';
            clientSignalsRef.current = clientSignalsRef.current.map((item) =>
              item.id === localId ? { ...item, telegram_sent: false, telegram_error: errMsg } : item,
            );
            syncMergedSignalsState();
          });
      }
    },
    [appendLog, defaultBackendUrl, syncMergedSignalsState],
  );

  const resolvePendingClientSignals = useCallback(
    (cleanAsset: string, timeframe: number, fullCandles: Candle[]) => {
      if (clientSignalsRef.current.length === 0 || fullCandles.length < 2) return;

      const nowSec = Math.floor(Date.now() / 1000);
      const latestCandle = fullCandles[fullCandles.length - 1];
      let changed = false;

      clientSignalsRef.current = clientSignalsRef.current.map((sig) => {
        if (
          sig.result !== 'PENDING' ||
          sig.asset.trim().toUpperCase() !== cleanAsset ||
          sig.timeframe !== timeframe ||
          typeof sig.entry_candle_to !== 'number'
        ) {
          return sig;
        }

        const expTo = sig.entry_candle_to + Math.max(60, timeframe);
        const closedExit = fullCandles.find(
          (c) => c.to >= expTo && (latestCandle.to > c.to || nowSec >= c.to + 1),
        );
        if (!closedExit) return sig;

        const exitPrice = closedExit.close;
        const diff = exitPrice - sig.price;
        const result: 'WIN' | 'LOSS' | 'TIE' =
          Math.abs(diff) < 1e-9
            ? 'TIE'
            : (sig.direction === 'CALL' && diff > 0) || (sig.direction === 'PUT' && diff < 0)
              ? 'WIN'
              : 'LOSS';

        changed = true;
        appendLog(
          result === 'WIN' ? 'success' : result === 'LOSS' ? 'warning' : 'info',
          'SCRIPT',
          `Resultado ${result} em ${cleanAsset} (${sig.direction}): ${formatPrice(sig.price, cleanAsset)} → ${formatPrice(exitPrice, cleanAsset)}.`,
        );

        const { token: tgToken, chatId: tgChatId } = telegramCredsRef.current;
        if (modeRef.current === 'simulation' && tgToken && tgChatId) {
          const icon = result === 'WIN' ? '✅ WIN' : result === 'LOSS' ? '❌ LOSS' : '⚪ EMPATE';
          const resText = [
            `${icon} — ${cleanAsset} (${sig.direction})`,
            `• Entrada: ${formatPrice(sig.price, cleanAsset)} → Saída: ${formatPrice(exitPrice, cleanAsset)}`,
          ].join('\n');
          void backendApi
            .sendTelegram(defaultBackendUrl, {
              telegram_token: tgToken,
              telegram_chat_id: tgChatId,
              text: resText,
            })
            .catch(() => {});
        }

        return {
          ...sig,
          result,
          exit_price: exitPrice,
          resolved_at: new Date().toISOString(),
        };
      });

      if (changed) {
        syncMergedSignalsState();
      }
    },
    [appendLog, defaultBackendUrl, syncMergedSignalsState],
  );

  const evaluateWithCache = useCallback(
    (
      cacheKey: string,
      slot: MonitorSlotConfig | undefined,
      fullCandles: Candle[],
    ): SlotIndicatorEvaluation => {
      const currentScripts = scriptsRef.current;
      const strategy = slot?.strategy ?? 'quadcode_script';
      const activeScript =
        strategy === 'quadcode_script'
          ? currentScripts.find((s) => s.id === slot?.scriptId) ?? currentScripts[0]
          : undefined;
      const nowSec = Math.floor(Date.now() / 1000);
      const { closedCount } = splitClosedAndFormingCandles(fullCandles, nowSec);
      const sig = [
        strategy,
        slot?.consecutiveCandles ?? 3,
        activeScript?.id ?? '',
        activeScript?.updatedAt ?? '',
        activeScript?.code.length ?? 0,
        closedCount,
        buildCandlesSignature(fullCandles),
      ].join('|');

      const cached = externalEvalCacheRef.current.get(cacheKey);
      if (cached && cached.sig === sig) {
        return cached.evalResult;
      }

      const evalResult = evaluateSlotFromCandles(
        slot,
        fullCandles,
        currentScripts,
        CHART_VISIBLE_BARS,
        nowSec,
      );
      externalEvalCacheRef.current.set(cacheKey, { sig, evalResult });
      return evalResult;
    },
    [],
  );

  const reconcileSlotsWithServerAssets = useCallback(
    (serverAssets: string[] | undefined, focusedAsset: string, timeframe: number) => {
      if (!Array.isArray(serverAssets) || serverAssets.length === 0) return slotsRef.current;
      const cleanServerAssets = Array.from(
        new Set(
          serverAssets
            .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
            .map((s) => s.trim().toUpperCase()),
        ),
      ).slice(0, MAX_MONITOR_SLOTS);
      if (cleanServerAssets.length === 0) return slotsRef.current;

      const currentSlots = slotsRef.current;
      const currentSymbols = new Set(currentSlots.map((s) => s.asset.trim().toUpperCase()));
      const allPresent = cleanServerAssets.every((sym) => currentSymbols.has(sym));
      if (allPresent) return currentSlots;

      const bySymbol = new Map<string, MonitorSlotConfig>();
      for (const s of currentSlots) {
        const key = s.asset.trim().toUpperCase();
        if (key && !bySymbol.has(key)) {
          bySymbol.set(key, s);
        }
      }

      const safeTf = timeframe === 300 || timeframe === 900 ? timeframe : 60;
      const defaultScriptId = scriptsRef.current[0]?.id ?? DEFAULT_SCRIPTS[0].id;
      const template = currentSlots[0];
      const now = Date.now();

      const nextSlots: MonitorSlotConfig[] = cleanServerAssets.map((sym, idx) => {
        const existing = bySymbol.get(sym);
        if (existing) {
          return existing.enabled ? existing : { ...existing, enabled: true };
        }
        return {
          id: `slot-srv-${now}-${idx + 1}`,
          asset: sym,
          timeframe: safeTf,
          strategy: template?.strategy ?? 'quadcode_script',
          consecutiveCandles: template?.consecutiveCandles ?? 3,
          scriptId: template?.scriptId ?? defaultScriptId,
          enabled: true,
        };
      });

      slotsRef.current = nextSlots;
      setSlots(nextSlots);

      const cleanFocus = focusedAsset.trim().toUpperCase();
      const focusedSlot =
        nextSlots.find((s) => s.asset.trim().toUpperCase() === cleanFocus) ?? nextSlots[0];
      if (focusedSlot && !nextSlots.some((s) => s.id === selectedSlotRef.current?.id)) {
        selectedSlotRef.current = focusedSlot;
        setSelectedSlotId(focusedSlot.id);
      }

      return nextSlots;
    },
    [],
  );

  const hydrateMonitorsFromStatus = useCallback(
    (
      monitors?: MonitorSlotStatus[],
      fallback?: {
        asset: string;
        assets?: string[];
        timeframe: number;
        monitoring?: boolean;
        candles?: StatusResponse['candles'];
        last_candle?: StatusResponse['last_candle'];
        candles_by_asset?: StatusResponse['candles_by_asset'];
        last_candle_by_asset?: StatusResponse['last_candle_by_asset'];
        asset_errors?: StatusResponse['asset_errors'];
        seconds_to_close?: number;
        last_error?: string | null;
      },
      extraCandles?: Candle[],
    ): {
      bufferKey: string | null;
      primaryAsset: string;
      primaryTimeframe: number;
      inMemoryCount: number;
      receivedCount: number;
      hasServerMonitors: boolean;
      underfilledAssets: Array<{ asset: string; timeframe: number; bufferKey: string; count: number }>;
    } => {
      if (Array.isArray(monitors) && monitors.length > 0) {
        const nextMap: Record<string, MonitorSlotStatus> = {};
        let primaryReceived = 0;
        let primaryInMem = 0;
        let primaryAsset = '';
        let primaryTimeframe = 60;
        let primaryEval: SlotIndicatorEvaluation | null = null;
        let primaryStrategyLabel = 'Motor Lua';
        let firstEnriched: MonitorSlotStatus | null = null;

        for (let idx = 0; idx < monitors.length; idx++) {
          const m = monitors[idx];
          const tf = m.timeframe || 60;
          const cleanAsset = (m.asset || '').trim().toUpperCase();
          if (!cleanAsset) continue;

          const bufKey = `${cleanAsset}:${tf}`;
          const prevBuf = externalCandlesByKeyRef.current.get(bufKey) ?? [];
          const incomingArr = Array.isArray(m.candles) ? m.candles : [];
          const merged = mergeExternalCandles(
            prevBuf,
            incomingArr,
            m.last_candle,
            tf,
            EXTERNAL_MAX_CANDLES_IN_MEMORY,
          );
          if (merged.length > 0) {
            externalCandlesByKeyRef.current.set(bufKey, merged);
          }

          const matchedSlots = findMatchingSlotsForMonitor(m, slotsRef.current);
          const targetSlots = matchedSlots.length > 0 ? matchedSlots : [undefined];
          const hasPlots = Array.isArray(m.plots) && m.plots.length > 0;
          const hasShapes = Array.isArray(m.shapes) && m.shapes.length > 0;
          const lastCandle =
            normalizeExternalCandle(m.last_candle, tf) ?? merged[merged.length - 1] ?? m.last_candle;
          const computedSecToClose =
            typeof m.seconds_to_close === 'number'
              ? m.seconds_to_close
              : lastCandle
                ? getSecondsToCandleClose(lastCandle.to, Date.now(), tf)
                : undefined;

          for (const slotCfg of targetSlots) {
            let enriched: MonitorSlotStatus = {
              ...m,
              id: slotCfg?.id ?? m.id,
              asset: cleanAsset,
              timeframe: tf,
              candles: merged.length > 0 ? merged : m.candles,
              candle_count: Math.max(m.candle_count ?? 0, merged.length),
              last_candle: lastCandle,
              seconds_to_close: computedSecToClose,
            };

            const needsClientEval =
              merged.length > 0 &&
              (!hasShapes ||
                !m.conditions_summary ||
                (!hasPlots &&
                  (enriched.strategy === 'quadcode_script' ||
                    enriched.strategy === 'sma100_macd_rsi' ||
                    slotCfg?.strategy === 'quadcode_script' ||
                    slotCfg?.strategy === 'sma100_macd_rsi')));

            if (needsClientEval) {
              const evalKey = `${bufKey}:${slotCfg?.id ?? m.id}`;
              const evalRes = evaluateWithCache(evalKey, slotCfg, merged);
              enriched = {
                ...enriched,
                plots: hasPlots ? m.plots : evalRes.plots,
                shapes: hasShapes ? m.shapes : evalRes.shapes,
                script_name: evalRes.scriptName || enriched.script_name,
                last_pattern: evalRes.lastPattern ?? enriched.last_pattern,
                last_signal: evalRes.lastSignal ?? enriched.last_signal,
                conditions_summary: m.conditions_summary ?? evalRes.conditionsSummary,
                closed_candle_count: m.closed_candle_count ?? evalRes.closedCandleCount,
                error: evalRes.error ?? enriched.error,
              };
              if (idx === 0 && !primaryEval) {
                primaryEval = evalRes;
              }
            }

            if (idx === 0 && !firstEnriched) {
              firstEnriched = enriched;
              primaryReceived = incomingArr.length;
              primaryInMem = enriched.candle_count;
              primaryAsset = cleanAsset;
              primaryTimeframe = tf;
              primaryStrategyLabel =
                enriched.script_name ||
                (enriched.strategy === 'sma100_macd_rsi'
                  ? 'SMA 100 + MACD + RSI'
                  : enriched.strategy === 'consecutive_candles'
                    ? 'Velas Consecutivas'
                    : 'Motor Lua');
            }

            nextMap[enriched.id] = enriched;
          }
        }

        setSlotStatuses((prev) => {
          const mergedMap: Record<string, MonitorSlotStatus> = {};
          for (const slot of slotsRef.current) {
            const cleanSlotAsset = slot.asset.trim().toUpperCase();
            if (nextMap[slot.id]) {
              mergedMap[slot.id] = nextMap[slot.id];
            } else if (
              prev[slot.id] &&
              prev[slot.id].asset.trim().toUpperCase() === cleanSlotAsset
            ) {
              mergedMap[slot.id] = prev[slot.id];
            }
          }
          for (const [id, statusItem] of Object.entries(nextMap)) {
            if (!mergedMap[id]) {
              mergedMap[id] = statusItem;
            }
          }
          return mergedMap;
        });

        if (
          mode === 'backend' &&
          firstEnriched &&
          ((primaryInMem > 0 && initialDiagnosticStateRef.current !== 'loaded') ||
            (primaryInMem === 0 && initialDiagnosticStateRef.current === 'none'))
        ) {
          const firstShapes = firstEnriched.shapes ?? [];
          const firstPlots = firstEnriched.plots ?? [];
          const callCount =
            primaryEval?.callCount ??
            firstShapes.filter((s) => s.kind === 'signal' && s.direction === 'CALL').length;
          const putCount =
            primaryEval?.putCount ??
            firstShapes.filter((s) => s.kind === 'signal' && s.direction === 'PUT').length;
          const resultCount =
            primaryEval?.resultCount ?? firstShapes.filter((s) => s.kind === 'result').length;
          initialDiagnosticStateRef.current = primaryInMem > 0 ? 'loaded' : 'empty';
          appendLog(
            firstEnriched.error ? 'warning' : 'info',
            'SCRIPT',
            formatInitialDiagnosticLog({
              asset: primaryAsset || 'ATIVO',
              receivedFromStatus: primaryReceived,
              inMemoryCount: primaryInMem,
              strategyLabel: primaryStrategyLabel,
              overlayLineCount: primaryEval?.overlayLineCount ?? firstPlots.length,
              totalAlerts: primaryEval?.totalShapeCount ?? firstShapes.length,
              callCount,
              putCount,
              resultCount,
              error: primaryEval?.error ?? firstEnriched.error ?? null,
            }),
          );
        }

        return {
          bufferKey: primaryAsset ? `${primaryAsset}:${primaryTimeframe}` : null,
          primaryAsset,
          primaryTimeframe,
          inMemoryCount: primaryInMem,
          receivedCount: primaryReceived,
          hasServerMonitors: true,
          underfilledAssets: [],
        };
      }

      if (!fallback) {
        return {
          bufferKey: null,
          primaryAsset: '',
          primaryTimeframe: 60,
          inMemoryCount: 0,
          receivedCount: 0,
          hasServerMonitors: false,
          underfilledAssets: [],
        };
      }

      // Production Flask server.py Multi-Asset Hydration (`candles_by_asset`, `last_candle_by_asset`, `asset_errors`, `assets`)
      const multi = extractMultiAssetStatusFrames(fallback);
      if (multi.hasMultiAssetPayload && multi.frames.length > 0) {
        if (multi.focusedAsset) {
          lastFocusedServerAssetRef.current = multi.focusedAsset;
        }
        const activeSlots = fallback.monitoring
          ? reconcileSlotsWithServerAssets(fallback.assets, multi.focusedAsset, multi.timeframe)
          : slotsRef.current;

        const updates: Record<string, MonitorSlotStatus> = {};
        const underfilledAssets: Array<{
          asset: string;
          timeframe: number;
          bufferKey: string;
          count: number;
        }> = [];
        let diagAsset = '';
        let diagReceived = 0;
        let diagInMem = 0;
        let diagEval: SlotIndicatorEvaluation | null = null;
        let diagSlot: MonitorSlotConfig | undefined;
        let diagError: string | null = null;

        for (const frame of multi.frames) {
          const matchingSlots = activeSlots.filter(
            (s) => s.asset.trim().toUpperCase() === frame.asset,
          );
          const timeframe = frame.timeframe || matchingSlots[0]?.timeframe || 60;
          const bufferKey = `${frame.asset}:${timeframe}`;
          const prevBuf = externalCandlesByKeyRef.current.get(bufferKey) ?? [];

          let fullCandles = mergeExternalCandles(
            prevBuf,
            frame.rawCandles,
            frame.rawLastCandle,
            timeframe,
            EXTERNAL_MAX_CANDLES_IN_MEMORY,
          );
          if (
            extraCandles &&
            extraCandles.length > 0 &&
            frame.asset === (multi.focusedAsset || multi.frames[0].asset)
          ) {
            fullCandles = mergeExternalCandles(
              fullCandles,
              extraCandles,
              frame.rawLastCandle,
              timeframe,
              EXTERNAL_MAX_CANDLES_IN_MEMORY,
            );
          }

          if (fullCandles.length > 0) {
            externalCandlesByKeyRef.current.set(bufferKey, fullCandles);
          }

          if (frame.assetError) {
            const prevLogged = loggedAssetErrorsRef.current.get(frame.asset);
            if (prevLogged !== frame.assetError) {
              loggedAssetErrorsRef.current.set(frame.asset, frame.assetError);
              appendLog(
                'warning',
                'MONITOR',
                `Isolamento de falha [${frame.asset}]: ${frame.assetError}`,
              );
            }
          } else if (loggedAssetErrorsRef.current.has(frame.asset)) {
            loggedAssetErrorsRef.current.delete(frame.asset);
          }

          if (
            !frame.assetError &&
            fullCandles.length > 0 &&
            fullCandles.length < 210 &&
            !externalBackfilledKeyRef.current.has(bufferKey)
          ) {
            underfilledAssets.push({
              asset: frame.asset,
              timeframe,
              bufferKey,
              count: fullCandles.length,
            });
          }

          const lastCandle =
            normalizeExternalCandle(frame.rawLastCandle, timeframe) ??
            fullCandles[fullCandles.length - 1] ??
            undefined;
          const computedSecToClose =
            frame.asset === multi.focusedAsset && typeof fallback.seconds_to_close === 'number'
              ? fallback.seconds_to_close
              : lastCandle
                ? getSecondsToCandleClose(lastCandle.to, Date.now(), timeframe)
                : undefined;

          for (const slot of matchingSlots) {
            const evalResult =
              fullCandles.length > 0
                ? evaluateWithCache(`${bufferKey}:${slot.id}`, slot, fullCandles)
                : {
                    plots: [],
                    shapes: [],
                    lastPattern: null,
                    lastSignal: null,
                    liveTrigger: null,
                    conditionsSummary: null,
                    closedCandleCount: 0,
                    error: null,
                    overlayLineCount: 0,
                    visibleShapeCount: 0,
                    totalShapeCount: 0,
                    callCount: 0,
                    putCount: 0,
                    resultCount: 0,
                  };

            const effectiveError = frame.assetError ?? evalResult.error ?? null;

            updates[slot.id] = {
              id: slot.id,
              asset: frame.asset,
              timeframe,
              strategy: slot.strategy,
              script_name: evalResult.scriptName,
              monitoring: Boolean(fallback.monitoring ?? monitoringRef.current),
              market_open: frame.marketOpen,
              market_status: frame.marketStatus,
              candle_count: fullCandles.length,
              closed_candle_count: evalResult.closedCandleCount,
              last_candle: lastCandle,
              candles: fullCandles,
              plots: evalResult.plots,
              shapes: evalResult.shapes,
              last_signal: evalResult.lastSignal,
              last_pattern: evalResult.lastPattern,
              conditions_summary: evalResult.conditionsSummary,
              seconds_to_close: computedSecToClose,
              error: effectiveError,
            };

            if (fallback.monitoring && frame.marketOpen && fullCandles.length > 0) {
              dispatchClientLiveTrigger(slot, evalResult, fullCandles);
              if (modeRef.current === 'simulation') {
                resolvePendingClientSignals(frame.asset, timeframe, fullCandles);
              }
            }

            if (
              !diagAsset ||
              (frame.asset === multi.focusedAsset && diagAsset !== multi.focusedAsset)
            ) {
              diagAsset = frame.asset;
              diagReceived = frame.rawCandles.length;
              diagInMem = fullCandles.length;
              diagEval = evalResult;
              diagSlot = slot;
              diagError = effectiveError;
            }
          }
        }

        if (Object.keys(updates).length > 0) {
          setSlotStatuses((prev) => {
            const mergedMap: Record<string, MonitorSlotStatus> = {};
            for (const slot of activeSlots) {
              const cleanSlotAsset = slot.asset.trim().toUpperCase();
              if (updates[slot.id]) {
                mergedMap[slot.id] = updates[slot.id];
              } else if (
                prev[slot.id] &&
                prev[slot.id].asset.trim().toUpperCase() === cleanSlotAsset
              ) {
                mergedMap[slot.id] = prev[slot.id];
              }
            }
            return mergedMap;
          });
        }

        const shouldLogDiagnostic =
          Boolean(diagAsset) &&
          ((diagInMem > 0 && initialDiagnosticStateRef.current !== 'loaded') ||
            (diagInMem === 0 && initialDiagnosticStateRef.current === 'none'));

        if (shouldLogDiagnostic && diagAsset && diagEval) {
          initialDiagnosticStateRef.current = diagInMem > 0 ? 'loaded' : 'empty';
          const strategyLabel =
            (diagSlot?.strategy ?? 'quadcode_script') === 'quadcode_script'
              ? `Motor Lua (${diagEval.scriptName || 'QuadCode'})`
              : diagSlot?.strategy === 'sma100_macd_rsi'
                ? 'SMA 100 + MACD + RSI'
                : diagSlot?.strategy === 'consecutive_candles'
                  ? `Velas ${diagSlot.consecutiveCandles}x`
                  : 'Estratégia';
          appendLog(
            diagError ? 'warning' : 'info',
            'SCRIPT',
            formatInitialDiagnosticLog({
              asset: diagAsset,
              receivedFromStatus: diagReceived,
              inMemoryCount: diagInMem,
              strategyLabel,
              overlayLineCount: diagEval.overlayLineCount,
              totalAlerts: diagEval.totalShapeCount,
              callCount: diagEval.callCount,
              putCount: diagEval.putCount,
              resultCount: diagEval.resultCount,
              error: diagError,
            }),
          );
        }

        const primarySym = multi.focusedAsset || multi.frames[0].asset;
        return {
          bufferKey: primarySym ? `${primarySym}:${multi.timeframe}` : null,
          primaryAsset: primarySym,
          primaryTimeframe: multi.timeframe,
          inMemoryCount: diagInMem,
          receivedCount: diagReceived,
          hasServerMonitors: true,
          underfilledAssets,
        };
      }

      const cleanAsset = (fallback.asset || '').trim().toUpperCase();
      if (!cleanAsset) {
        return {
          bufferKey: null,
          primaryAsset: '',
          primaryTimeframe: fallback.timeframe || 60,
          inMemoryCount: 0,
          receivedCount: 0,
          hasServerMonitors: false,
          underfilledAssets: [],
        };
      }

      const matchingSlots = slotsRef.current.filter(
        (s) => s.asset.trim().toUpperCase() === cleanAsset,
      );
      const timeframe = fallback.timeframe || matchingSlots[0]?.timeframe || 60;
      const bufferKey = `${cleanAsset}:${timeframe}`;
      const receivedFromStatus = Array.isArray(fallback.candles) ? fallback.candles.length : 0;

      const existingBuf = externalCandlesByKeyRef.current.get(bufferKey) ?? [];
      let fullCandles = mergeExternalCandles(
        existingBuf,
        fallback.candles,
        fallback.last_candle,
        timeframe,
        EXTERNAL_MAX_CANDLES_IN_MEMORY,
      );
      if (extraCandles && extraCandles.length > 0) {
        fullCandles = mergeExternalCandles(
          fullCandles,
          extraCandles,
          fallback.last_candle,
          timeframe,
          EXTERNAL_MAX_CANDLES_IN_MEMORY,
        );
      }
      if (fullCandles.length > 0) {
        externalCandlesByKeyRef.current.set(bufferKey, fullCandles);
      }

      const lastCandle =
        fullCandles[fullCandles.length - 1] ??
        normalizeExternalCandle(fallback.last_candle, timeframe) ??
        undefined;
      const computedSecToClose =
        typeof fallback.seconds_to_close === 'number'
          ? fallback.seconds_to_close
          : lastCandle
            ? getSecondsToCandleClose(lastCandle.to, Date.now(), timeframe)
            : undefined;

      // Update ONLY slots whose configured asset strictly matches `cleanAsset` (never copy onto other assets!)
      let primaryEvalForLog: SlotIndicatorEvaluation | null = null;
      let primarySlotForLog: MonitorSlotConfig | undefined = matchingSlots[0];
      const updates: Record<string, MonitorSlotStatus> = {};

      for (const slot of matchingSlots) {
        const evalKey = `${bufferKey}:${slot.id}`;
        const evalResult = evaluateWithCache(evalKey, slot, fullCandles);
        if (!primaryEvalForLog) {
          primaryEvalForLog = evalResult;
          primarySlotForLog = slot;
        }
        const effectiveError = evalResult.error ?? fallback.last_error ?? null;
        updates[slot.id] = {
          id: slot.id,
          asset: cleanAsset,
          timeframe,
          strategy: slot.strategy,
          script_name: evalResult.scriptName,
          monitoring: Boolean(fallback.monitoring ?? monitoringRef.current),
          market_open: true,
          market_status: 'OPEN',
          candle_count: fullCandles.length,
          closed_candle_count: evalResult.closedCandleCount,
          last_candle: lastCandle,
          candles: fullCandles,
          plots: evalResult.plots,
          shapes: evalResult.shapes,
          last_signal: evalResult.lastSignal,
          last_pattern: evalResult.lastPattern,
          conditions_summary: evalResult.conditionsSummary,
          seconds_to_close: computedSecToClose,
          error: effectiveError,
        };

        if (fallback.monitoring) {
          dispatchClientLiveTrigger(slot, evalResult, fullCandles);
          resolvePendingClientSignals(cleanAsset, timeframe, fullCandles);
        }
      }

      if (Object.keys(updates).length > 0) {
        setSlotStatuses((prev) => ({
          ...prev,
          ...updates,
        }));
      }

      const shouldLogDiagnostic =
        (fullCandles.length > 0 && initialDiagnosticStateRef.current !== 'loaded') ||
        (fullCandles.length === 0 && initialDiagnosticStateRef.current === 'none');

      if (shouldLogDiagnostic) {
        const diagEval =
          primaryEvalForLog ??
          evaluateWithCache(bufferKey, primarySlotForLog, fullCandles);
        const effectiveError = diagEval.error ?? fallback.last_error ?? null;
        initialDiagnosticStateRef.current = fullCandles.length > 0 ? 'loaded' : 'empty';
        const strategyLabel =
          (primarySlotForLog?.strategy ?? 'quadcode_script') === 'quadcode_script'
            ? `Motor Lua (${diagEval.scriptName || 'QuadCode'})`
            : primarySlotForLog?.strategy === 'sma100_macd_rsi'
              ? 'SMA 100 + MACD + RSI'
              : primarySlotForLog?.strategy === 'consecutive_candles'
                ? `Velas ${primarySlotForLog.consecutiveCandles}x`
                : 'Estratégia';
        appendLog(
          effectiveError ? 'warning' : 'info',
          'SCRIPT',
          formatInitialDiagnosticLog({
            asset: cleanAsset,
            receivedFromStatus,
            inMemoryCount: fullCandles.length,
            strategyLabel,
            overlayLineCount: diagEval.overlayLineCount,
            totalAlerts: diagEval.totalShapeCount,
            callCount: diagEval.callCount,
            putCount: diagEval.putCount,
            resultCount: diagEval.resultCount,
            error: effectiveError,
          }),
        );
      }

      return {
        bufferKey,
        primaryAsset: cleanAsset,
        primaryTimeframe: timeframe,
        inMemoryCount: fullCandles.length,
        receivedCount: receivedFromStatus,
        hasServerMonitors: false,
        underfilledAssets:
          fullCandles.length > 0 &&
          fullCandles.length < 210 &&
          !externalBackfilledKeyRef.current.has(bufferKey)
            ? [{ asset: cleanAsset, timeframe, bufferKey, count: fullCandles.length }]
            : [],
      };
    },
    [
      mode,
      appendLog,
      evaluateWithCache,
      dispatchClientLiveTrigger,
      resolvePendingClientSignals,
      reconcileSlotsWithServerAssets,
    ],
  );

  // Immediately re-evaluate THIS slot's own 310+ in-memory candles whenever user switches script/strategy
  // Strict per-asset isolation: never copies another asset's candles or status onto the selected slot.
  useEffect(() => {
    if (mode !== 'backend' || !connected || !selectedSlot) return;
    const cleanSlotAsset = selectedSlot.asset.trim().toUpperCase();
    if (!cleanSlotAsset) return;

    const existingStatus = slotStatuses[selectedSlot.id];
    const hasMatchingStatus =
      existingStatus && existingStatus.asset.trim().toUpperCase() === cleanSlotAsset;
    const tf = hasMatchingStatus ? existingStatus.timeframe : selectedSlot.timeframe || 60;
    const bufferKey = `${cleanSlotAsset}:${tf}`;
    const fullCandles =
      externalCandlesByKeyRef.current.get(bufferKey) ??
      (hasMatchingStatus ? existingStatus.candles : undefined) ??
      [];
    if (fullCandles.length === 0) return;

    const lastCandle = fullCandles[fullCandles.length - 1];
    const secToClose = lastCandle
      ? getSecondsToCandleClose(lastCandle.to, Date.now(), tf)
      : undefined;
    const evalResult = evaluateWithCache(
      `${bufferKey}:${selectedSlot.id}`,
      selectedSlot,
      fullCandles,
    );

    const updated: MonitorSlotStatus = {
      id: selectedSlot.id,
      asset: cleanSlotAsset,
      timeframe: tf,
      strategy: selectedSlot.strategy,
      script_name: evalResult.scriptName,
      monitoring: hasMatchingStatus ? existingStatus.monitoring : monitoringRef.current,
      market_open: hasMatchingStatus ? existingStatus.market_open : true,
      market_status: hasMatchingStatus ? existingStatus.market_status : 'OPEN',
      candle_count: fullCandles.length,
      closed_candle_count: evalResult.closedCandleCount,
      last_candle: lastCandle,
      candles: fullCandles,
      plots: evalResult.plots,
      shapes: evalResult.shapes,
      last_pattern: evalResult.lastPattern,
      last_signal: evalResult.lastSignal,
      conditions_summary: evalResult.conditionsSummary,
      seconds_to_close: hasMatchingStatus ? existingStatus.seconds_to_close : secToClose,
      error:
        evalResult.error ??
        (hasMatchingStatus && existingStatus.market_open === false ? existingStatus.error : null),
    };

    setSlotStatuses((prev) => ({
      ...prev,
      [selectedSlot.id]: updated,
    }));
    // Intentionally triggered only on script/strategy/slot selection changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedSlot?.id,
    selectedSlot?.asset,
    selectedSlot?.timeframe,
    selectedSlot?.strategy,
    selectedSlot?.scriptId,
    selectedSlot?.consecutiveCandles,
    scripts,
    mode,
    connected,
  ]);

  const handleConnect = useCallback(async () => {
    setErrorMessage(null);
    setInfoMessage(null);

    if (mode === 'backend') {
      const normalized = normalizeBackendUrl(formValues.backendUrl);
      if (!normalized.ok) {
        setErrorMessage(normalized.error);
        setConnectionState('error');
        appendLog('error', 'API', normalized.error);
        return;
      }

      if (!formValues.email.trim() || !formValues.password) {
        const msg = 'Informe o E-mail e a Senha da IQ Option para conectar.';
        setErrorMessage(msg);
        setConnectionState('error');
        appendLog('warning', 'API', msg);
        return;
      }

      if (!formValues.email.includes('@')) {
        const msg = 'Informe um endereço de e-mail válido.';
        setErrorMessage(msg);
        setConnectionState('error');
        appendLog('warning', 'API', msg);
        return;
      }
    }

    setConnecting(true);

    try {
      if (mode === 'simulation') {
        const res = simulatorRef.current.connect({
          email: '',
          password: '',
          telegram_token: formValues.telegramToken.trim(),
          telegram_chat_id: formValues.telegramChatId.trim(),
        });

        if (res.requires_2fa) {
          setRequires2fa(true);
          setConnected(false);
          setConnectionState('disconnected');
          setErrorMessage(res.message);
          appendLog('warning', 'SIMULADOR', res.message);
        } else if (res.connected) {
          const bal = simulatorRef.current.getAccountBalance();
          const simCatalog = simulatorRef.current.getAvailableAssets();
          setRequires2fa(false);
          setConnected(true);
          setConnectionState('connected');
          setAccountMode(bal.mode);
          setBalance(bal.balance);
          setSessionPnl(bal.session_pnl);
          setWins(bal.wins);
          setLosses(bal.losses);
          setTies(bal.ties ?? 0);
          setAvailableAssets(simCatalog.assets);
          setCatalogSource('catalog');
          if (autoTop10Enabled) {
            applyTop10FromCatalog(simCatalog.assets, 'Simulação Offline');
          }
          setInfoMessage(res.message);
          appendLog('success', 'SIMULADOR', res.message);
        } else {
          setConnected(false);
          setConnectionState('error');
          setErrorMessage(res.message || 'Falha ao conectar no simulador.');
          appendLog('error', 'SIMULADOR', res.message || 'Falha ao conectar no simulador.');
        }
      } else {
        appendLog('info', 'API', `POST ${formValues.backendUrl}/api/connect ...`);
        const res = await backendApi.connect(
          formValues.backendUrl,
          {
            email: formValues.email.trim(),
            password: formValues.password,
            telegram_token: formValues.telegramToken.trim(),
            telegram_chat_id: formValues.telegramChatId.trim(),
            two_fa_code: formValues.twoFaCode.trim() || undefined,
          },
          sessionTokenRef.current,
        );

        if (res.session_token) {
          sessionTokenRef.current = res.session_token;
        }

        if (res.requires_2fa) {
          setRequires2fa(true);
          setConnected(false);
          setConnectionState('disconnected');
          setErrorMessage(
            res.message || 'Autenticação 2FA solicitada pela IQ Option. Informe o código recebido.',
          );
          appendLog('warning', 'API', res.message || 'Backend solicitou código 2FA.');
        } else if (res.connected) {
          if (opcodeRefreshTimerRef.current !== null) {
            window.clearTimeout(opcodeRefreshTimerRef.current);
            opcodeRefreshTimerRef.current = null;
          }
          externalCandlesByKeyRef.current.clear();
          externalEvalCacheRef.current.clear();
          externalBackfilledKeyRef.current.clear();
          lastFocusedServerAssetRef.current = '';
          loggedAssetErrorsRef.current.clear();
          externalServerSingleAssetOnlyRef.current = false;
          setExternalSingleAssetOnly(false);
          serverSignalsRef.current = [];
          clientSignalsRef.current = [];
          emittedClientSignalKeysRef.current.clear();
          initialDiagnosticStateRef.current = 'none';
          lastBackendErrorRef.current = null;
          setSlotStatuses({});
          setRequires2fa(false);
          setConnected(true);
          setConnectionState('connected');
          setAccountMode(res.mode ?? 'PRACTICE');
          if (typeof res.balance === 'number') {
            setBalance(res.balance);
          }
          setInfoMessage(res.message || 'Conectado ao backend em Conta PRACTICE.');
          appendLog('success', 'API', res.message || 'Conexão estabelecida com sucesso.');

          // Non-blocking health check + delayed opcode refresh (~18s after login when update_ACTIVES_OPCODE finishes)
          void backendApi
            .getHealth(formValues.backendUrl)
            .then((health) => {
              if (health?.service) {
                appendLog(
                  'info',
                  'API',
                  `Backend ativo: ${health.service}${
                    typeof health.max_assets === 'number'
                      ? ` (até ${health.max_assets} ativos simultâneos)`
                      : ''
                  }.`,
                );
              }
            })
            .catch(() => {});

          const targetUrlForOpcodes = formValues.backendUrl;
          opcodeRefreshTimerRef.current = window.setTimeout(() => {
            opcodeRefreshTimerRef.current = null;
            if (modeRef.current !== 'backend' || !connectedRef.current) return;
            void backendApi
              .getAssets(targetUrlForOpcodes, sessionTokenRef.current)
              .then((delayedRes) => {
                if (
                  modeRef.current === 'backend' &&
                  connectedRef.current &&
                  delayedRes.ok &&
                  Array.isArray(delayedRes.assets) &&
                  delayedRes.assets.length > 0
                ) {
                  setAvailableAssets((prev) =>
                    delayedRes.assets.length >= prev.length || catalogSource !== 'live_iq'
                      ? delayedRes.assets
                      : prev,
                  );
                  setCatalogSource('live_iq');
                }
              })
              .catch(() => {});
          }, 18000);

          try {
            const [statusSettled, signalsSettled, balSettled, assetsSettled] =
              await Promise.allSettled([
                backendApi.getStatus(
                  formValues.backendUrl,
                  sessionTokenRef.current,
                  BACKEND_POLL_TIMEOUT_MS,
                ),
                backendApi.getSignals(
                  formValues.backendUrl,
                  sessionTokenRef.current,
                  BACKEND_POLL_TIMEOUT_MS,
                ),
                backendApi.getAccountBalance(formValues.backendUrl, sessionTokenRef.current),
                backendApi.getAssets(formValues.backendUrl, sessionTokenRef.current),
              ]);

            const statusRes =
              statusSettled.status === 'fulfilled' ? statusSettled.value : null;

            if (balSettled.status === 'fulfilled') {
              const balRes = balSettled.value;
              if (balRes.mode) setAccountMode(balRes.mode);
              if (typeof balRes.balance === 'number') setBalance(balRes.balance);
              if (typeof balRes.session_pnl === 'number') setSessionPnl(balRes.session_pnl);
              if (typeof balRes.wins === 'number') setWins(balRes.wins);
              if (typeof balRes.losses === 'number') setLosses(balRes.losses);
              if (typeof balRes.ties === 'number') setTies(balRes.ties);
              setStopReason(balRes.stop_reason ?? null);
            }

            if (
              assetsSettled.status === 'fulfilled' &&
              assetsSettled.value.ok &&
              Array.isArray(assetsSettled.value.assets) &&
              assetsSettled.value.assets.length > 0
            ) {
              const assets = assetsSettled.value.assets;
              setAvailableAssets(assets);
              setCatalogSource('live_iq');
              const openCount = assets.filter((a) => a.is_open).length;
              appendLog(
                'info',
                'API',
                `Catálogo da IQ Option carregado: ${assets.length} ativos (${openCount} disponíveis).`,
              );
              if (autoTop10Enabled && !statusRes?.monitoring) {
                applyTop10FromCatalog(assets, 'IQ Option ao vivo');
              }
            }

            if (statusRes) {
              const resolvedMode = statusRes.mode ?? statusRes.account_mode;
              if (resolvedMode) setAccountMode(resolvedMode);
              if (typeof statusRes.balance === 'number') setBalance(statusRes.balance);
              if (typeof statusRes.session_pnl === 'number') setSessionPnl(statusRes.session_pnl);
              if (typeof statusRes.wins === 'number') setWins(statusRes.wins);
              if (typeof statusRes.losses === 'number') setLosses(statusRes.losses);
              if (typeof statusRes.ties === 'number') setTies(statusRes.ties);
              if (statusRes.stop_reason) setStopReason(statusRes.stop_reason);

              hydrateMonitorsFromStatus(statusRes.monitors, {
                asset: statusRes.asset,
                assets: statusRes.assets,
                timeframe: statusRes.timeframe,
                monitoring: statusRes.monitoring,
                candles: statusRes.candles,
                last_candle: statusRes.last_candle,
                candles_by_asset: statusRes.candles_by_asset,
                last_candle_by_asset: statusRes.last_candle_by_asset,
                asset_errors: statusRes.asset_errors,
                seconds_to_close: statusRes.seconds_to_close,
                last_error: statusRes.last_error,
              });
              setLastPollTime(nowTimeString());

              if (statusRes.monitoring) {
                setMonitoring(true);
                setConnectionState('monitoring');
                if (statusRes.asset) {
                  const cleanFocus = statusRes.asset.trim().toUpperCase();
                  const focusedSlot = slotsRef.current.find(
                    (s) => s.asset.trim().toUpperCase() === cleanFocus,
                  );
                  if (focusedSlot) {
                    setSelectedSlotId(focusedSlot.id);
                  }
                }
              }
            }

            if (signalsSettled.status === 'fulfilled') {
              serverSignalsRef.current = signalsSettled.value;
              syncMergedSignalsState();
            }
          } catch (syncErr) {
            appendLog(
              'warning',
              'API',
              `Conectado, mas a leitura inicial de saldo/status falhou: ${
                syncErr instanceof Error ? syncErr.message : 'erro desconhecido'
              }`,
            );
          }
        } else {
          sessionTokenRef.current = null;
          setConnected(false);
          setBalance(null);
          setCatalogSource('catalog');
          setConnectionState('error');
          const msg = res.message || 'Credenciais recusadas pela IQ Option. Verifique e-mail e senha.';
          setErrorMessage(msg);
          appendLog('error', 'API', msg);
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro desconhecido ao tentar conectar ao backend.';
      sessionTokenRef.current = null;
      setConnected(false);
      setMonitoring(false);
      setBalance(null);
      setCatalogSource('catalog');
      setConnectionState('error');
      setErrorMessage(msg);
      appendLog('error', mode === 'simulation' ? 'SIMULADOR' : 'API', msg);
    } finally {
      setConnecting(false);
    }
  }, [
    mode,
    formValues,
    autoTop10Enabled,
    catalogSource,
    applyTop10FromCatalog,
    appendLog,
    hydrateMonitorsFromStatus,
    syncMergedSignalsState,
  ]);

  const handleDisconnect = useCallback(async () => {
    setErrorMessage(null);
    setInfoMessage(null);

    if (opcodeRefreshTimerRef.current !== null) {
      window.clearTimeout(opcodeRefreshTimerRef.current);
      opcodeRefreshTimerRef.current = null;
    }

    if (monitoring) {
      try {
        if (mode === 'simulation') {
          simulatorRef.current.stopMonitor();
        } else {
          await backendApi.stopMonitor(formValues.backendUrl, sessionTokenRef.current);
        }
      } catch {
        // Ignore stop errors
      }
    }

    if (mode === 'simulation') {
      simulatorRef.current.disconnect();
    } else if (connected || sessionTokenRef.current) {
      try {
        await backendApi.disconnect(formValues.backendUrl, sessionTokenRef.current);
      } catch {
        // Ignore disconnect errors
      }
      sessionTokenRef.current = null;
    }

    setConnected(false);
    setMonitoring(false);
    setRequires2fa(false);
    setBalance(mode === 'simulation' ? 10000.0 : null);
    setAvailableAssets(buildSimulatedAssetCatalog(isSimulatedMarketOpen));
    setCatalogSource('catalog');
    setSlotStatuses({});
    setExternalSingleAssetOnly(false);
    externalServerSingleAssetOnlyRef.current = false;
    externalCandlesByKeyRef.current.clear();
    externalEvalCacheRef.current.clear();
    externalBackfilledKeyRef.current.clear();
    lastFocusedServerAssetRef.current = '';
    loggedAssetErrorsRef.current.clear();
    serverSignalsRef.current = [];
    clientSignalsRef.current = [];
    emittedClientSignalKeysRef.current.clear();
    initialDiagnosticStateRef.current = 'none';
    lastBackendErrorRef.current = null;
    setConnectionState('disconnected');
    setLastPollTime(null);
    appendLog(
      'info',
      mode === 'simulation' ? 'SIMULADOR' : 'API',
      'Sessão desconectada. Monitoramento interrompido.',
    );
  }, [monitoring, connected, mode, formValues.backendUrl, appendLog]);

  const handleDetectTelegramChat = useCallback(async () => {
    setTelegramFeedback(null);
    const token = formValues.telegramToken.trim();
    if (!token) {
      const msg = 'Preencha o Bot Token primeiro para detectar o Chat ID.';
      setTelegramFeedback({ type: 'error', message: msg });
      appendLog('warning', 'TELEGRAM', msg);
      return;
    }

    const targetUrl = mode === 'backend' ? formValues.backendUrl : defaultBackendUrl;
    setDetectingTelegram(true);
    try {
      appendLog('info', 'TELEGRAM', `POST ${targetUrl}/api/telegram/detect-chat ...`);
      const res = await backendApi.detectTelegramChat(targetUrl, token);
      const firstChat = res.chats?.[0];
      const detectedChatId = res.chat_id || firstChat?.chat_id;
      if (detectedChatId) {
        setFormValues((prev) => ({ ...prev, telegramChatId: detectedChatId }));
        const chatLabel = firstChat?.title ? ` (${firstChat.title})` : '';
        const msg = res.message || `Chat ID numérico detectado: ${detectedChatId}${chatLabel}.`;
        setTelegramFeedback({ type: 'success', message: msg });
        appendLog('success', 'TELEGRAM', msg);
      } else {
        const msg = res.message || 'Nenhum chat encontrado. Envie /start para o bot primeiro.';
        setTelegramFeedback({ type: 'error', message: msg });
        appendLog('warning', 'TELEGRAM', msg);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao detectar Chat ID do Telegram.';
      setTelegramFeedback({ type: 'error', message: msg });
      appendLog('error', 'TELEGRAM', msg);
    } finally {
      setDetectingTelegram(false);
    }
  }, [mode, defaultBackendUrl, formValues.backendUrl, formValues.telegramToken, appendLog]);

  const handleApplySuggestedChatId = useCallback(
    (chatId: string) => {
      setFormValues((prev) => ({ ...prev, telegramChatId: chatId }));
      setTelegramFeedback({
        type: 'success',
        message: `Chat ID atualizado para ${chatId}. Clique em "Testar envio no Telegram" para confirmar.`,
      });
      appendLog('info', 'TELEGRAM', `Chat ID atualizado automaticamente para ${chatId}.`);
    },
    [appendLog],
  );

  const handleTestTelegram = useCallback(async () => {
    setTelegramFeedback(null);
    const token = formValues.telegramToken.trim();
    const chatId = formValues.telegramChatId.trim();

    if (!token || !chatId) {
      const msg = 'Preencha o Bot Token e o Chat ID numérico antes de testar o envio no Telegram.';
      setTelegramFeedback({ type: 'error', message: msg });
      appendLog('warning', 'TELEGRAM', msg);
      return;
    }

    // Sempre testa contra a API real do Telegram (via servidor integrado na simulação ou backend configurado)
    const targetUrl = mode === 'backend' ? formValues.backendUrl : defaultBackendUrl;
    setTestingTelegram(true);
    try {
      appendLog('info', 'TELEGRAM', `POST ${targetUrl}/api/telegram/test ...`);
      const res = await backendApi.testTelegram(
        targetUrl,
        { telegram_token: token, telegram_chat_id: chatId },
        sessionTokenRef.current,
      );
      if (res.resolved_chat_id && res.resolved_chat_id !== chatId) {
        setFormValues((prev) => ({ ...prev, telegramChatId: res.resolved_chat_id! }));
      }
      const msg = res.message || 'Mensagem de teste enviada ao Telegram com sucesso.';
      setTelegramFeedback({ type: 'success', message: msg });
      appendLog('success', 'TELEGRAM', msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao enviar teste para o Telegram.';
      const suggestedChatId = err instanceof ApiRequestError ? err.suggestedChatId : undefined;
      setTelegramFeedback({ type: 'error', message: msg, suggestedChatId });
      appendLog('error', 'TELEGRAM', msg);
    } finally {
      setTestingTelegram(false);
    }
  }, [mode, defaultBackendUrl, formValues.backendUrl, formValues.telegramToken, formValues.telegramChatId, appendLog]);

  const handleStartMonitor = useCallback(async () => {
    if (!connected) {
      const msg = 'Conecte-se primeiro antes de iniciar o monitoramento.';
      setErrorMessage(msg);
      appendLog('warning', 'MONITOR', msg);
      return;
    }

    const enabledSlots = slots
      .filter((s) => s.enabled && s.asset.trim().length > 0)
      .slice(0, MAX_MONITOR_SLOTS);

    if (enabledSlots.length === 0) {
      const msg = 'Habilite pelo menos 1 ativo válido para iniciar o monitoramento.';
      setErrorMessage(msg);
      appendLog('warning', 'MONITOR', msg);
      return;
    }

    const scriptById = new Map(scripts.map((sc) => [sc.id, sc]));
    const monitorPayloads: MonitorSlotPayload[] = [];

    for (const slot of enabledSlots) {
      const cleanAsset = slot.asset.trim().toUpperCase();
      const sc = scriptById.get(slot.scriptId) ?? scripts[0];
      if (slot.strategy === 'quadcode_script' && (!sc || !sc.code.trim())) {
        const msg = `O ativo ${cleanAsset} usa Script QuadCode, mas nenhum script válido foi selecionado.`;
        setErrorMessage(msg);
        appendLog('error', 'SCRIPT', msg);
        return;
      }

      monitorPayloads.push({
        id: slot.id,
        asset: cleanAsset,
        timeframe: slot.timeframe,
        strategy: slot.strategy,
        params:
          slot.strategy === 'consecutive_candles'
            ? { consecutive_candles: slot.consecutiveCandles }
            : {},
        script_id: slot.strategy === 'quadcode_script' ? sc?.id : undefined,
        script_name: slot.strategy === 'quadcode_script' ? sc?.shortName || sc?.name : undefined,
        script_code: slot.strategy === 'quadcode_script' ? sc?.code : undefined,
      });
    }

    setErrorMessage(null);
    setStopReason(null);
    setActionPending(true);

    const primary =
      monitorPayloads.find((m) => m.id === selectedSlotRef.current?.id) ?? monitorPayloads[0];
    const uniqueAssets = Array.from(new Set(monitorPayloads.map((m) => m.asset))).slice(
      0,
      MAX_MONITOR_SLOTS,
    );
    const isAutoTrade = autoTradeConfig.operationMode === 'auto_trade';
    const primaryExpiration = getExpirationMinutesForTimeframe(primary.timeframe);
    const tgToken = formValues.telegramToken.trim() || undefined;
    const tgChatId = formValues.telegramChatId.trim() || undefined;
    const simRequestBody = {
      asset: primary.asset,
      timeframe: primary.timeframe,
      strategy: primary.strategy,
      params: primary.params,
      script_name: primary.script_name,
      script_code: primary.script_code,
      monitors: monitorPayloads,
      auto_trade: isAutoTrade,
      market_type: autoTradeConfig.marketType,
      amount: autoTradeConfig.amount,
      expiration: primaryExpiration,
      stop_win: autoTradeConfig.stopWin,
      stop_loss: autoTradeConfig.stopLoss,
      telegram_token: tgToken,
      telegram_chat_id: tgChatId,
    };

    const backendStrategy: MonitorStartRequest['strategy'] =
      primary.strategy === 'custom_backend' ? 'score_pro_v5' : primary.strategy;

    const backendRequestBody = {
      assets: uniqueAssets,
      focused_asset: primary.asset,
      asset: primary.asset,
      timeframe: primary.timeframe,
      strategy: backendStrategy,
      params: primary.params,
      script_name: primary.script_name,
      script_code: primary.script_code,
      monitors: monitorPayloads,
      auto_trade: isAutoTrade,
      market_type: autoTradeConfig.marketType,
      amount: autoTradeConfig.amount,
      expiration: primaryExpiration,
      stop_win: autoTradeConfig.stopWin,
      stop_loss: autoTradeConfig.stopLoss,
      ...(tgToken ? { telegram_token: tgToken, bot_token: tgToken } : {}),
      ...(tgChatId ? { telegram_chat_id: tgChatId, chat_id: tgChatId } : {}),
    };

    try {
      if (mode === 'simulation') {
        const res = simulatorRef.current.startMonitor(simRequestBody);
        const initial = simulatorRef.current.pollStatus();
        hydrateMonitorsFromStatus(initial.status.monitors);
        setSignals(simulatorRef.current.getSignals());
        if (typeof initial.status.balance === 'number') setBalance(initial.status.balance);
        setMonitoringStartedAtMs(Date.now());
        setMonitoringElapsedSec(0);
        setMonitoring(true);
        setConnectionState('monitoring');
        appendLog(
          'success',
          'MONITOR',
          res.message || `Monitoramento 1s iniciado em ${monitorPayloads.length} ativo(s).`,
        );
      } else {
        externalServerSingleAssetOnlyRef.current = false;
        setExternalSingleAssetOnly(false);
        loggedAssetErrorsRef.current.clear();
        initialDiagnosticStateRef.current = 'none';
        appendLog(
          'info',
          'API',
          `POST ${formValues.backendUrl}/api/monitor/start (${uniqueAssets.length} ativo(s) · foco ${
            primary.asset
          } · ${isAutoTrade ? 'Auto-Trade' : 'Apenas Sinais'})`,
        );
        const res = await backendApi.startMonitor(
          formValues.backendUrl,
          backendRequestBody,
          sessionTokenRef.current,
        );
        lastFocusedServerAssetRef.current = (res.asset || primary.asset).trim().toUpperCase();
        setMonitoringStartedAtMs(Date.now());
        setMonitoringElapsedSec(0);
        setMonitoring(true);
        setConnectionState('monitoring');
        appendLog(
          'success',
          'MONITOR',
          res.message || `Monitoramento iniciado em ${uniqueAssets.length} ativo(s).`,
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao iniciar monitoramento.';
      setErrorMessage(msg);
      setConnectionState('error');
      appendLog('error', 'MONITOR', msg);
    } finally {
      setActionPending(false);
    }
  }, [
    connected,
    slots,
    scripts,
    autoTradeConfig,
    mode,
    formValues.backendUrl,
    formValues.telegramToken,
    formValues.telegramChatId,
    appendLog,
    hydrateMonitorsFromStatus,
  ]);

  const handleFocusAssetOnServer = useCallback(
    async (slotId: string) => {
      if (mode !== 'backend' || !connected) return;
      const targetSlot = slotsRef.current.find((s) => s.id === slotId);
      if (!targetSlot) return;
      const cleanTargetAsset = targetSlot.asset.trim().toUpperCase();
      if (!cleanTargetAsset) return;

      setActionPending(true);
      try {
        try {
          const focusRes = await backendApi.focusMonitor(
            backendUrlRef.current,
            cleanTargetAsset,
            sessionTokenRef.current,
          );
          lastFocusedServerAssetRef.current = (focusRes.asset || cleanTargetAsset)
            .trim()
            .toUpperCase();
          appendLog(
            'info',
            'MONITOR',
            `Foco do servidor alterado para ${lastFocusedServerAssetRef.current} via /api/monitor/focus.`,
          );
          return;
        } catch (focusErr) {
          if (!(focusErr instanceof ApiRequestError && focusErr.status === 404)) {
            throw focusErr;
          }
        }

        // Legacy fallback only if server lacks POST /api/monitor/focus (HTTP 404)
        const enabledSlots = slotsRef.current
          .filter((s) => s.enabled && s.asset.trim().length > 0)
          .slice(0, MAX_MONITOR_SLOTS);
        const scriptById = new Map(scriptsRef.current.map((sc) => [sc.id, sc]));
        const buildPayload = (slot: MonitorSlotConfig): MonitorSlotPayload => {
          const sc = scriptById.get(slot.scriptId) ?? scriptsRef.current[0];
          return {
            id: slot.id,
            asset: slot.asset.trim().toUpperCase(),
            timeframe: slot.timeframe,
            strategy: slot.strategy,
            params:
              slot.strategy === 'consecutive_candles'
                ? { consecutive_candles: slot.consecutiveCandles }
                : {},
            script_id: slot.strategy === 'quadcode_script' ? sc?.id : undefined,
            script_name: slot.strategy === 'quadcode_script' ? sc?.shortName || sc?.name : undefined,
            script_code: slot.strategy === 'quadcode_script' ? sc?.code : undefined,
          };
        };

        const primary = buildPayload(targetSlot);
        const monitorPayloads = enabledSlots.some((s) => s.id === targetSlot.id)
          ? enabledSlots.map(buildPayload)
          : [primary, ...enabledSlots.map(buildPayload)].slice(0, MAX_MONITOR_SLOTS);
        const uniqueAssets = Array.from(new Set(monitorPayloads.map((m) => m.asset))).slice(
          0,
          MAX_MONITOR_SLOTS,
        );

        await backendApi.startMonitor(
          backendUrlRef.current,
          {
            assets: uniqueAssets,
            focused_asset: primary.asset,
            asset: primary.asset,
            timeframe: primary.timeframe,
            strategy: (primary.strategy === 'consecutive_candles'
              ? 'consecutive_3'
              : primary.strategy === 'custom_backend'
                ? 'score_pro_v5'
                : primary.strategy) as MonitorStartRequest['strategy'],
            params: primary.params,
            script_name: primary.script_name,
            script_code: primary.script_code,
            monitors: monitorPayloads,
            auto_trade: autoTradeConfig.operationMode === 'auto_trade',
            market_type: autoTradeConfig.marketType,
            amount: autoTradeConfig.amount,
            expiration: getExpirationMinutesForTimeframe(primary.timeframe),
            stop_win: autoTradeConfig.stopWin,
            stop_loss: autoTradeConfig.stopLoss,
            telegram_token: telegramCredsRef.current.token || undefined,
            telegram_chat_id: telegramCredsRef.current.chatId || undefined,
          },
          sessionTokenRef.current,
        );
        lastFocusedServerAssetRef.current = primary.asset;
        setMonitoring(true);
        setConnectionState('monitoring');
        appendLog(
          'info',
          'MONITOR',
          `Servidor externo sincronizado para transmitir velas de ${primary.asset} (${formatTimeframeShort(primary.timeframe)}).`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Falha ao focar ativo no servidor.';
        appendLog('error', 'API', msg);
      } finally {
        setActionPending(false);
      }
    },
    [mode, connected, autoTradeConfig, appendLog],
  );

  const handleStopMonitor = useCallback(async () => {
    setActionPending(true);
    try {
      if (mode === 'simulation') {
        const res = simulatorRef.current.stopMonitor();
        setMonitoring(false);
        setConnectionState(connected ? 'connected' : 'disconnected');
        appendLog('info', 'MONITOR', res.message || 'Monitoramento pausado.');
      } else {
        appendLog('info', 'API', `POST ${formValues.backendUrl}/api/monitor/stop`);
        const res = await backendApi.stopMonitor(formValues.backendUrl, sessionTokenRef.current);
        setMonitoring(false);
        setConnectionState(connected ? 'connected' : 'disconnected');
        appendLog('info', 'MONITOR', res.message || 'Monitoramento pausado no backend.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao pausar monitoramento.';
      setErrorMessage(msg);
      setConnectionState('error');
      appendLog('error', 'MONITOR', msg);
    } finally {
      setActionPending(false);
    }
  }, [mode, connected, formValues.backendUrl, appendLog]);

  // 1-Second Real-Time Simulation Polling Loop (only active when monitoring in simulation mode)
  useEffect(() => {
    if (mode !== 'simulation' || !monitoring) return;

    let cancelled = false;
    let inFlight = false;

    const executeSimPoll = () => {
      if (cancelled || inFlight) return;
      inFlight = true;

      try {
        const { status, newSignals, resolvedSignals, stopAlert } =
          simulatorRef.current.pollStatus();
        if (cancelled) return;

        hydrateMonitorsFromStatus(status.monitors);
        setSignals(simulatorRef.current.getSignals());
        setLastPollTime(nowTimeString());

        if (status.account_mode) setAccountMode(status.account_mode);
        if (typeof status.balance === 'number') setBalance(status.balance);
        if (typeof status.session_pnl === 'number') setSessionPnl(status.session_pnl);
        if (typeof status.wins === 'number') setWins(status.wins);
        if (typeof status.losses === 'number') setLosses(status.losses);
        if (typeof status.ties === 'number') setTies(status.ties);

        const { token: tgToken, chatId: tgChatId } = telegramCredsRef.current;
        const hasRealTelegram = Boolean(tgToken && tgChatId);

        for (const sig of newSignals) {
          const orderNote =
            sig.order_executed && sig.order_id ? `Ordem ${sig.order_id}` : 'Somente Sinal';
          if (hasRealTelegram) {
            const emoji = sig.direction === 'CALL' ? '🟢' : '🔴';
            const tfShort = formatTimeframeShort(sig.timeframe);
            const expMin = sig.expiration ?? getExpirationMinutesForTimeframe(sig.timeframe);
            const text = [
              `${emoji} SINAL ${sig.direction} — ${sig.asset} [SIMULAÇÃO]`,
              `• Timeframe: ${tfShort} (${sig.timeframe}s) | Expiração: ${expMin} min`,
              `• Preço: ${formatPrice(sig.price, sig.asset)}`,
              `• Disparo: No fechamento completo da vela`,
              `• Estratégia: ${sig.source || 'Estratégia'}`,
              `• Conta: ${sig.account_mode ?? 'PRACTICE'} | ${orderNote}`,
            ].join('\n');
            void backendApi
              .sendTelegram(defaultBackendUrl, {
                telegram_token: tgToken,
                telegram_chat_id: tgChatId,
                text,
              })
              .then(() => {
                simulatorRef.current.updateSignalTelegramStatus(sig.id, true, null, false);
                setSignals(simulatorRef.current.getSignals());
                appendLog(
                  'success',
                  'TELEGRAM',
                  `Sinal ${sig.direction} em ${sig.asset} entregue ao Telegram (${tgChatId}).`,
                );
              })
              .catch((tgErr) => {
                const errMsg = tgErr instanceof Error ? tgErr.message : 'Erro no Telegram.';
                simulatorRef.current.updateSignalTelegramStatus(sig.id, false, errMsg, false);
                setSignals(simulatorRef.current.getSignals());
                appendLog('error', 'TELEGRAM', `Falha ao enviar sinal ao Telegram: ${errMsg}`);
              });
          } else {
            appendLog(
              sig.telegram_sent ? 'success' : 'warning',
              sig.order_executed ? 'ORDEM' : 'MONITOR',
              `Sinal ${sig.direction} em ${sig.asset} (-${sig.trigger_seconds_left ?? 10}s vela) @ ${formatPrice(
                sig.price,
                sig.asset,
              )} · ${orderNote} · Telegram: ${sig.telegram_sent ? 'Simulado' : 'Não configurado'}`,
            );
          }
        }

        for (const resSig of resolvedSignals) {
          const label =
            resSig.result === 'WIN' ? 'WIN' : resSig.result === 'LOSS' ? 'LOSS' : 'EMPATE';
          const pnlNote =
            typeof resSig.pnl === 'number' ? ` (${formatSignedCurrency(resSig.pnl)})` : '';
          if (hasRealTelegram) {
            const icon =
              resSig.result === 'WIN'
                ? '✅ WIN'
                : resSig.result === 'LOSS'
                  ? '❌ LOSS'
                  : '⚪ EMPATE';
            const resText = [
              `${icon} — ${resSig.asset} (${resSig.direction}) [SIMULAÇÃO]`,
              `• Entrada: ${formatPrice(resSig.price, resSig.asset)} → Saída: ${formatPrice(
                resSig.exit_price ?? resSig.price,
                resSig.asset,
              )}`,
              `• Placar Sessão: ${status.wins ?? 0}W / ${status.losses ?? 0}L | P&L: ${formatSignedCurrency(
                status.session_pnl ?? 0,
              )}`,
            ].join('\n');
            void backendApi
              .sendTelegram(defaultBackendUrl, {
                telegram_token: tgToken,
                telegram_chat_id: tgChatId,
                text: resText,
              })
              .then(() => {
                simulatorRef.current.updateSignalTelegramStatus(resSig.id, true, null, true);
                setSignals(simulatorRef.current.getSignals());
                appendLog(
                  resSig.result === 'WIN' ? 'success' : resSig.result === 'LOSS' ? 'warning' : 'info',
                  'TELEGRAM',
                  `Resultado ${label}${pnlNote} em ${resSig.asset} entregue ao Telegram.`,
                );
              })
              .catch((tgErr) => {
                const errMsg = tgErr instanceof Error ? tgErr.message : 'Erro no Telegram.';
                simulatorRef.current.updateSignalTelegramStatus(resSig.id, false, errMsg, true);
                setSignals(simulatorRef.current.getSignals());
                appendLog('error', 'TELEGRAM', `Falha ao enviar resultado WIN/LOSS ao Telegram: ${errMsg}`);
              });
          } else {
            appendLog(
              resSig.result === 'WIN' ? 'success' : resSig.result === 'LOSS' ? 'warning' : 'info',
              'TELEGRAM',
              `Resultado ${label}${pnlNote} em ${resSig.asset} (${resSig.direction}) registrado (configure Bot Token + Chat ID para envio real).`,
            );
          }
        }

        if (stopAlert || !status.monitoring) {
          setMonitoring(false);
          setConnectionState('connected');
          if (stopAlert) {
            setStopReason(stopAlert);
            appendLog('warning', 'ORDEM', stopAlert);
          }
        }
      } finally {
        inFlight = false;
      }
    };

    executeSimPoll();
    const intervalId = window.setInterval(executeSimPoll, SIMULATION_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [monitoring, mode, defaultBackendUrl, appendLog, hydrateMonitorsFromStatus]);

  // Continuous 2000ms Backend Polling Loop while connected === true
  // Uses refs for in-flight lock, backendUrl, active slot, and scripts so the timer is NEVER
  // cancelled or recreated by state updates or card clicks, with an 8s AbortController timeout per call.
  useEffect(() => {
    if (mode !== 'backend' || !connected) return;

    let cancelled = false;

    const executeBackendPoll = async () => {
      if (cancelled || backendPollInFlightRef.current) return;
      backendPollInFlightRef.current = true;

      try {
        const currentUrl = backendUrlRef.current;
        const token = sessionTokenRef.current;

        const [statusSettled, signalsSettled] = await Promise.allSettled([
          backendApi.getStatus(currentUrl, token, BACKEND_POLL_TIMEOUT_MS),
          backendApi.getSignals(currentUrl, token, BACKEND_POLL_TIMEOUT_MS),
        ]);
        if (cancelled) return;

        if (statusSettled.status === 'rejected') {
          throw statusSettled.reason;
        }

        const statusRes = statusSettled.value;
        consecutivePollErrorsRef.current = 0;
        setLastPollTime(nowTimeString());
        setErrorMessage(null);

        const statusFallbackPayload = {
          asset: statusRes.asset,
          assets: statusRes.assets,
          timeframe: statusRes.timeframe,
          monitoring: statusRes.monitoring,
          candles: statusRes.candles,
          last_candle: statusRes.last_candle,
          candles_by_asset: statusRes.candles_by_asset,
          last_candle_by_asset: statusRes.last_candle_by_asset,
          asset_errors: statusRes.asset_errors,
          seconds_to_close: statusRes.seconds_to_close,
          last_error: statusRes.last_error,
        };

        let hydrated = hydrateMonitorsFromStatus(statusRes.monitors, statusFallbackPayload);

        // If any active asset returned < 210 candles in /api/status, backfill full 310 bars once via /api/candles?asset=<ATIVO>&limit=310
        if (hydrated.underfilledAssets.length > 0) {
          let needsRehydrate = false;
          for (const underfilled of hydrated.underfilledAssets) {
            if (cancelled) break;
            externalBackfilledKeyRef.current.add(underfilled.bufferKey);
            try {
              const historyRes = await backendApi.getCandles(
                currentUrl,
                310,
                token,
                BACKEND_POLL_TIMEOUT_MS,
                { asset: underfilled.asset, timeframe: underfilled.timeframe },
              );
              const isMatching =
                !historyRes.asset || historyRes.asset === underfilled.asset;
              if (!cancelled && isMatching && historyRes.candles.length > underfilled.count) {
                const prevBuf = externalCandlesByKeyRef.current.get(underfilled.bufferKey) ?? [];
                const merged = mergeExternalCandles(
                  prevBuf,
                  historyRes.candles,
                  undefined,
                  underfilled.timeframe,
                  EXTERNAL_MAX_CANDLES_IN_MEMORY,
                );
                if (merged.length > underfilled.count) {
                  externalCandlesByKeyRef.current.set(underfilled.bufferKey, merged);
                  needsRehydrate = true;
                }
              }
            } catch {
              // Non-fatal: /api/status candles remain in memory
            }
          }
          if (!cancelled && needsRehydrate) {
            hydrated = hydrateMonitorsFromStatus(statusRes.monitors, statusFallbackPayload);
          }
        }

        // When connected to an external backend whose /api/status omits `monitors[]`,
        // poll /api/candles?asset=<SYMBOL>&timeframe=<TF>&limit=310 for ALL other enabled slots
        // with strict anti-clone validation so every configured asset stays live simultaneously.
        if (
          !cancelled &&
          !hydrated.hasServerMonitors &&
          !externalServerSingleAssetOnlyRef.current
        ) {
          const primaryAssetUpper = hydrated.primaryAsset;
          const primaryBuf = hydrated.bufferKey
            ? externalCandlesByKeyRef.current.get(hydrated.bufferKey)
            : undefined;
          const otherEnabledSlots = slotsRef.current.filter(
            (s) =>
              s.enabled &&
              s.asset.trim().length > 0 &&
              s.asset.trim().toUpperCase() !== primaryAssetUpper,
          );

          if (otherEnabledSlots.length > 0) {
            const groupedByKey = new Map<
              string,
              { asset: string; timeframe: number; slots: MonitorSlotConfig[] }
            >();
            for (const slot of otherEnabledSlots) {
              const cleanAsset = slot.asset.trim().toUpperCase();
              const tf = slot.timeframe || 60;
              const key = `${cleanAsset}:${tf}`;
              const existing = groupedByKey.get(key);
              if (existing) {
                existing.slots.push(slot);
              } else {
                groupedByKey.set(key, { asset: cleanAsset, timeframe: tf, slots: [slot] });
              }
            }

            const targets = Array.from(groupedByKey.values());
            const batchUpdates: Record<string, MonitorSlotStatus> = {};
            let detectedSingleAssetServer = false;

            const CONCURRENCY = 4;
            for (let offset = 0; offset < targets.length; offset += CONCURRENCY) {
              if (cancelled || detectedSingleAssetServer) break;
              const chunk = targets.slice(offset, offset + CONCURRENCY);
              const results = await Promise.allSettled(
                chunk.map(async (target) => {
                  const res = await backendApi.getCandles(
                    currentUrl,
                    310,
                    token,
                    BACKEND_POLL_TIMEOUT_MS,
                    { asset: target.asset, timeframe: target.timeframe },
                  );
                  return { target, res };
                }),
              );

              for (const settled of results) {
                if (settled.status !== 'fulfilled') continue;
                const { target, res } = settled.value;
                const normalizedIncoming = normalizeExternalCandles(
                  res.candles,
                  target.timeframe,
                  EXTERNAL_MAX_CANDLES_IN_MEMORY,
                );
                const validation = validateAssetCandlesResponse({
                  requestedAsset: target.asset,
                  returnedAsset: res.asset,
                  candles: normalizedIncoming,
                  referenceAsset: primaryAssetUpper,
                  referenceCandles: primaryBuf,
                });

                if (!validation.ok) {
                  if (
                    validation.reason === 'cloned_from_primary' ||
                    validation.reason === 'asset_mismatch'
                  ) {
                    detectedSingleAssetServer = true;
                    externalServerSingleAssetOnlyRef.current = true;
                    setExternalSingleAssetOnly(true);
                    appendLog(
                      'warning',
                      'API',
                      `Servidor externo retornou velas de ${res.asset || primaryAssetUpper || 'outro ativo'} ao consultar ${target.asset}. Isolamento ativado para impedir gráficos clonados — atualize o server.py ou clique em "Sincronizar ativo" no gráfico.`,
                    );
                    break;
                  }
                  continue;
                }

                const bufKey = `${target.asset}:${target.timeframe}`;
                const prevBuf = externalCandlesByKeyRef.current.get(bufKey) ?? [];
                const merged = mergeExternalCandles(
                  prevBuf,
                  normalizedIncoming,
                  undefined,
                  target.timeframe,
                  EXTERNAL_MAX_CANDLES_IN_MEMORY,
                );
                if (merged.length === 0) continue;
                externalCandlesByKeyRef.current.set(bufKey, merged);

                const lastCandle = merged[merged.length - 1];
                const secToClose = lastCandle
                  ? getSecondsToCandleClose(lastCandle.to, Date.now(), target.timeframe)
                  : undefined;

                for (const slot of target.slots) {
                  const evalResult = evaluateWithCache(
                    `${bufKey}:${slot.id}`,
                    slot,
                    merged,
                  );
                  batchUpdates[slot.id] = {
                    id: slot.id,
                    asset: target.asset,
                    timeframe: target.timeframe,
                    strategy: slot.strategy,
                    script_name: evalResult.scriptName,
                    monitoring: Boolean(statusRes.monitoring ?? monitoringRef.current),
                    market_open: true,
                    market_status: 'OPEN',
                    candle_count: merged.length,
                    closed_candle_count: evalResult.closedCandleCount,
                    last_candle: lastCandle,
                    candles: merged,
                    plots: evalResult.plots,
                    shapes: evalResult.shapes,
                    last_signal: evalResult.lastSignal,
                    last_pattern: evalResult.lastPattern,
                    conditions_summary: evalResult.conditionsSummary,
                    seconds_to_close: secToClose,
                    error: evalResult.error ?? null,
                  };

                  if (statusRes.monitoring) {
                    dispatchClientLiveTrigger(slot, evalResult, merged);
                    resolvePendingClientSignals(target.asset, target.timeframe, merged);
                  }
                }
              }
            }

            if (!cancelled && Object.keys(batchUpdates).length > 0) {
              setSlotStatuses((prev) => ({
                ...prev,
                ...batchUpdates,
              }));
            }
          }
        }

        if (signalsSettled.status === 'fulfilled') {
          serverSignalsRef.current = signalsSettled.value;
          syncMergedSignalsState();
        }

        const resolvedMode = statusRes.mode ?? statusRes.account_mode;
        if (resolvedMode) setAccountMode(resolvedMode);
        if (typeof statusRes.balance === 'number') setBalance(statusRes.balance);
        if (typeof statusRes.session_pnl === 'number') setSessionPnl(statusRes.session_pnl);
        if (typeof statusRes.wins === 'number') setWins(statusRes.wins);
        if (typeof statusRes.losses === 'number') setLosses(statusRes.losses);
        if (typeof statusRes.ties === 'number') setTies(statusRes.ties);
        if (statusRes.stop_reason) setStopReason(statusRes.stop_reason);

        if (statusRes.last_error && statusRes.last_error !== lastBackendErrorRef.current) {
          lastBackendErrorRef.current = statusRes.last_error;
          appendLog('warning', 'API', `Servidor informou: ${statusRes.last_error}`);
        } else if (!statusRes.last_error) {
          lastBackendErrorRef.current = null;
        }

        if (!statusRes.connected) {
          setConnected(false);
          setMonitoring(false);
          setConnectionState('disconnected');
          appendLog('warning', 'API', 'Backend informou que a sessão IQ Option foi desconectada.');
        } else if (statusRes.monitoring) {
          if (!monitoringRef.current) {
            setMonitoringStartedAtMs(Date.now());
            setMonitoringElapsedSec(0);
            setMonitoring(true);
          }
          setConnectionState('monitoring');
        } else {
          if (monitoringRef.current) {
            setMonitoring(false);
            appendLog(
              'warning',
              'MONITOR',
              statusRes.stop_reason || 'Backend informou que o monitoramento foi pausado.',
            );
          }
          setConnectionState('connected');
        }
      } catch (err) {
        if (cancelled) return;
        consecutivePollErrorsRef.current += 1;
        // Tolerate 1-2 transient polling hiccups silently before alerting the user
        if (consecutivePollErrorsRef.current >= 3) {
          const msg =
            err instanceof Error
              ? err.message
              : 'Falha durante o polling de /api/status e /api/signals.';
          setConnectionState('error');
          setErrorMessage(msg);
          if (consecutivePollErrorsRef.current === 3 || consecutivePollErrorsRef.current % 10 === 0) {
            appendLog('error', 'API', msg);
          }
        }
      } finally {
        backendPollInFlightRef.current = false;
      }
    };

    consecutivePollErrorsRef.current = 0;
    backendPollInFlightRef.current = false;
    void executeBackendPoll();
    const intervalId = window.setInterval(() => {
      void executeBackendPoll();
    }, BACKEND_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    connected,
    mode,
    appendLog,
    hydrateMonitorsFromStatus,
    evaluateWithCache,
    dispatchClientLiveTrigger,
    resolvePendingClientSignals,
    syncMergedSignalsState,
  ]);

  const handleClearSignals = useCallback(() => {
    if (mode === 'simulation') {
      simulatorRef.current.clearSignals();
      setSignals([]);
      setSessionPnl(0);
      setWins(0);
      setLosses(0);
      setTies(0);
      setStopReason(null);
      appendLog('info', 'SIMULADOR', 'Histórico de sinais e placar simulado zerados.');
    }
  }, [mode, appendLog]);

  const handleClearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  const focusedAsset = selectedLiveStatus?.asset ?? selectedSlot?.asset ?? '';
  const focusedTimeframe = selectedLiveStatus?.timeframe ?? selectedSlot?.timeframe ?? 60;
  const focusedCandles = selectedLiveStatus?.candles ?? [];
  const focusedLastCandle =
    selectedLiveStatus?.last_candle ?? focusedCandles[focusedCandles.length - 1];
  const focusedMarketOpen = selectedLiveStatus?.market_open;
  const focusedSecondsToClose =
    monitoring && focusedMarketOpen !== false && focusedLastCandle
      ? getSecondsToCandleClose(focusedLastCandle.to, nowTickMs, focusedTimeframe)
      : selectedLiveStatus?.seconds_to_close;
  const focusedScript = scripts.find((s) => s.id === selectedSlot?.scriptId);
  const activeMonitorCount = slots.filter((s) => s.enabled && s.asset.trim()).length;

  return (
    <div className="min-h-screen bg-[#090D14] text-slate-100 flex flex-col">
      <Header
        mode={mode}
        onModeChange={handleModeChange}
        connectionState={connectionState}
        lastPollTime={lastPollTime}
        monitoringElapsedSec={monitoringElapsedSec}
        accountMode={accountMode}
        balance={balance}
        switchingAccount={switchingAccount}
        onRequestRealMode={handleRequestRealMode}
        onSwitchToPractice={handleSwitchToPractice}
      />

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-5">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-5 xl:col-span-4 space-y-5">
            <ConnectionPanel
              mode={mode}
              values={formValues}
              onChange={updateFormValues}
              connected={connected}
              connecting={connecting}
              requires2fa={requires2fa}
              testingTelegram={testingTelegram}
              detectingTelegram={detectingTelegram}
              errorMessage={errorMessage}
              infoMessage={infoMessage}
              telegramFeedback={telegramFeedback}
              onConnect={handleConnect}
              onDisconnect={handleDisconnect}
              onTestTelegram={handleTestTelegram}
              onDetectTelegramChat={handleDetectTelegramChat}
              onApplySuggestedChatId={handleApplySuggestedChatId}
            />

            <MonitorPanel
              slots={slots}
              slotStatuses={slotStatuses}
              availableAssets={availableAssets}
              catalogSource={catalogSource}
              loadingAssets={loadingAssets}
              autoTop10Enabled={autoTop10Enabled}
              selectedSlotId={selectedSlot?.id ?? ''}
              scripts={scripts}
              connected={connected}
              monitoring={monitoring}
              actionPending={actionPending}
              accountMode={accountMode}
              autoTradeConfig={autoTradeConfig}
              stopReason={stopReason}
              onUpdateAutoTrade={updateAutoTradeConfig}
              onToggleAutoTop10={setAutoTop10Enabled}
              onApplyTop10Now={handleApplyTop10Now}
              onSelectSlot={handleSelectSlot}
              onAddSlot={handleAddSlot}
              onReplaceSlotAsset={handleReplaceSlotAsset}
              onRemoveSlot={handleRemoveSlot}
              onUpdateSlot={handleUpdateSlot}
              onRefreshAssets={handleRefreshAssets}
              onOpenScripts={handleOpenScripts}
              onStart={handleStartMonitor}
              onStop={handleStopMonitor}
            />
          </div>

          <div className="lg:col-span-7 xl:col-span-8 space-y-5 min-w-0">
            <MultiAssetStrip
              slots={slots}
              slotStatuses={slotStatuses}
              scripts={scripts}
              selectedSlotId={selectedSlot?.id ?? ''}
              monitoring={monitoring}
              onSelectSlot={handleSelectSlot}
            />

            <KpiCards
              accountMode={accountMode}
              balance={balance}
              sessionPnl={sessionPnl}
              wins={wins}
              losses={losses}
              ties={ties}
              autoTrade={autoTradeConfig.operationMode === 'auto_trade'}
              stopWin={autoTradeConfig.stopWin}
              stopLoss={autoTradeConfig.stopLoss}
              asset={focusedAsset}
              timeframe={focusedTimeframe}
              lastCandle={focusedLastCandle}
              secondsToClose={focusedSecondsToClose}
              marketOpen={focusedMarketOpen}
              signals={signals}
              monitoring={monitoring}
              activeCount={activeMonitorCount}
            />

            <CandleVisualizer
              candles={focusedCandles}
              plots={selectedLiveStatus?.plots}
              shapes={selectedLiveStatus?.shapes}
              signals={signals}
              asset={focusedAsset}
              timeframe={focusedTimeframe}
              strategy={selectedSlot?.strategy ?? 'quadcode_script'}
              consecutiveThreshold={selectedSlot?.consecutiveCandles ?? 3}
              scriptName={selectedLiveStatus?.script_name || focusedScript?.shortName}
              lastPattern={selectedLiveStatus?.last_pattern}
              conditionsSummary={selectedLiveStatus?.conditions_summary}
              closedCandleCount={selectedLiveStatus?.closed_candle_count}
              totalLoadedCandles={selectedLiveStatus?.candle_count}
              secondsToClose={focusedSecondsToClose}
              monitoringElapsedSec={monitoringElapsedSec}
              marketOpen={focusedMarketOpen}
              assetError={selectedLiveStatus?.error}
              monitoring={monitoring}
              canSyncAssetOnServer={
                mode === 'backend' &&
                connected &&
                externalSingleAssetOnly &&
                Boolean(selectedSlot) &&
                focusedCandles.length === 0
              }
              syncingAsset={actionPending}
              onSyncAssetOnServer={
                selectedSlot ? () => void handleFocusAssetOnServer(selectedSlot.id) : undefined
              }
            />

            <SignalsTable
              signals={signals}
              canClear={mode === 'simulation'}
              onClearSignals={handleClearSignals}
            />

            <LogConsole logs={logs} onClear={handleClearLogs} />
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-800/70 py-3 px-4 sm:px-6 text-xs text-slate-500">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
          <span>
            IQ Signal Monitor · Conta {accountMode} · Leitura em tempo real · Disparo no fechamento da vela · Até{' '}
            {MAX_MONITOR_SLOTS} ativos
          </span>
          <span className="font-mono tabular-nums">
            Última atualização da vela: {focusedLastCandle ? formatTime(focusedLastCandle.to) : '—'}
          </span>
        </div>
      </footer>

      <ScriptManagerModal
        open={scriptModalOpen}
        scripts={scripts}
        initialScriptId={scriptModalInitialId}
        selectedSlotAsset={selectedSlot?.asset ?? ''}
        monitoring={monitoring}
        onClose={() => setScriptModalOpen(false)}
        onSaveScript={handleSaveScript}
        onCreateScript={handleCreateScript}
        onDeleteScript={handleDeleteScript}
        onApplyToSelectedSlot={handleApplyScriptToSelectedSlot}
        onValidateScript={handleValidateScript}
      />

      <AccountModeModal
        open={realConfirmOpen}
        loading={switchingAccount}
        onCancel={() => setRealConfirmOpen(false)}
        onConfirmReal={handleConfirmRealMode}
      />
    </div>
  );
}
