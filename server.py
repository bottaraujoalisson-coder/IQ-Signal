"""
IQ Signal Monitor — Backend de Produção Corrigido v2 (Python Puro + Flask + iqoptionapi==7.1.1)
================================================================================================
Projetado para execução direta no Android via Termux (aarch64, Python 3.14)
exposto via Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:8000`).

Correções aplicadas para eliminar perda de operações:
1. Relógio blindado contra congelamento do `timesync` da IQ Option:
   - Na `iqoptionapi==7.1.1`, `timesync.server_timestamp` pode congelar 20s–40s em redes móveis.
   - Agora `_get_broker_now_sec()` só aceita `server_timestamp` se estiver avançando e dentro de
     ±3.0s do UTC local, eliminando falsos erros de "Vela ainda aberta (faltam 33.4s)" e
     "Sinal atrasado (+27.4s)".
2. Fim do travamento de 10s no fallback Digital e da "Fila de ordens ocupada":
   - `subscribe_strike_list` e `buy_digital` agora têm timeouts curtos e independentes (1.5s / 3.5s),
     usando `place_digital_option` com loop limitado (evita spin-loop infinito de CPU no Termux).
   - `unsubscribe_strike_list` roda em thread daemon para nunca segurar `iq_action_lock`.
   - Cache de cooldown automático (3 min) por `(ativo, mercado)` quando a corretora responde
     `active is suspended` / `not available` / sem strike list (ex.: `XRPUSD`), respondendo em
     <1ms sem bloquear os demais pares na fila.
3. Separação correta dos buckets `turbo` (1m–5m) e `binary` (>5m) no cache `init_v2`:
   - Evita tentar abrir opção Turbo M1 em ativos que só estão abertos em Binária longa (15m+).
4. Janela de entrada calibrada para Termux + Cloudflare Tunnel + multi-ativo:
   - Loop de leitura das velas reduzido para `0.5s` (`MONITOR_INTERVAL_SEC = 0.5`) com
     auto-recuperação silenciosa caso o WebSocket da IQ Option pare de atualizar algum par.
   - Tolerância ajustada: `MAX_EARLY_WAIT_SEC = 4.0s`, `MAX_ENTRY_DELAY_M1_SEC = 12.0s`
     (ainda muito abaixo da virada de 30s da IQ Option) e reconciliação segura caso o frontend
     envie o timestamp da vela aberta com o preço exato da última vela fechada.
5. Proteção extra contra ID de ordem repetido em timeout e correção de registros presos em
   "Aguardando" na resolução de resultados.
"""

from __future__ import annotations

import gzip
import html
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

import requests
from flask import Flask, Response, jsonify, request

try:
    from flask_cors import CORS  # type: ignore
except ImportError:
    CORS = None  # type: ignore

try:
    from werkzeug.exceptions import HTTPException  # type: ignore
except ImportError:
    HTTPException = None  # type: ignore

try:
    from iqoptionapi.stable_api import IQ_Option  # type: ignore
    import iqoptionapi.constants as iq_constants  # type: ignore
except ImportError:
    IQ_Option = None  # type: ignore
    iq_constants = None  # type: ignore


# ---------------------------------------------------------------------------
# Constantes de Arquitetura, Timeouts e Proteções de Timing
# ---------------------------------------------------------------------------
SERVICE_NAME = "IQ Signal Monitor Backend"
MAX_ASSETS = 40
INITIAL_CANDLES = 350
STATUS_CANDLES = 310
MAX_SIGNALS = 100

STREAM_INIT_DELAY_SEC = 0.15
MONITOR_INTERVAL_SEC = 0.5
BALANCE_SYNC_INTERVAL_SEC = 10.0
OPEN_CACHE_TTL_SEC = 180.0
OPEN_CACHE_SYNC_INTERVAL_SEC = 150.0
STREAM_STALE_SEC = 45.0
STREAM_RECOVERY_COOLDOWN_SEC = 30.0

ORDER_ATTEMPT_TIMEOUT_SEC = 4.0
ORDER_LOCK_TIMEOUT_SEC = 15.0
STRIKE_SUBSCRIBE_TIMEOUT_SEC = 1.5
STRIKE_LIST_WAIT_SEC = 1.2
DIGITAL_BUY_TIMEOUT_SEC = 3.5
UNAVAILABLE_COOLDOWN_SEC = 180.0
TELEGRAM_SEND_TIMEOUT_SEC = 4.5

MAX_TIMESYNC_DRIFT_SEC = 3.0
TIMESYNC_STALE_FREEZE_SEC = 2.5
MAX_EARLY_WAIT_SEC = 4.0
MAX_ENTRY_DELAY_M1_SEC = 12.0
GZIP_MIN_BYTES = 1024

UNAVAILABLE_ERROR_MARKERS = (
    "suspended",
    "not available",
    "cannot purchase",
    "closed",
    "fechado",
    "indispon",
    "nao disponivel",
    "não disponível",
    "opcode ausente",
    "sem strike list",
    "instrument_id",
)

DEFAULT_FALLBACK_ASSETS = [
    "EURUSD-OTC",
    "GBPUSD-OTC",
    "USDJPY-OTC",
    "EURJPY-OTC",
    "GBPJPY-OTC",
    "AUDCAD-OTC",
    "EURGBP-OTC",
    "USDCHF-OTC",
    "NZDUSD-OTC",
    "AUDUSD-OTC",
    "USDCAD-OTC",
    "AUDJPY-OTC",
    "EURAUD-OTC",
    "GBPCAD-OTC",
    "EURCAD-OTC",
    "EURNZD-OTC",
    "GBPAUD-OTC",
    "GBPCHF-OTC",
    "CHFJPY-OTC",
    "CADCHF-OTC",
    "CADJPY-OTC",
    "AUDCHF-OTC",
    "EURCHF-OTC",
    "NZDJPY-OTC",
    "AUDNZD-OTC",
    "GBPNZD-OTC",
    "USDMXN-OTC",
    "USDZAR-OTC",
    "APPLE-OTC",
    "TESLA-OTC",
    "AMAZON-OTC",
    "GOOGLE-OTC",
    "META-OTC",
    "NVIDIA-OTC",
    "MSFT-OTC",
    "NFLX-OTC",
    "AMD-OTC",
    "INTEL-OTC",
    "NIKE-OTC",
    "XAUUSD-OTC",
    "XAGUSD-OTC",
    "BTCUSD-OTC",
    "ETHUSD-OTC",
    "SOLUSD-OTC",
    "XRPUSD-OTC",
    "LTCUSD-OTC",
    "DOGEUSD-OTC",
    "US100-OTC",
    "US500-OTC",
    "US30-OTC",
]

app = Flask(__name__)
if CORS is not None:
    CORS(
        app,
        resources={r"/*": {"origins": "*"}},
        allow_headers=["Content-Type", "Authorization", "Accept", "X-Requested-With"],
        methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    )


@app.before_request
def handle_cors_preflight() -> Optional[Response]:
    """Responde preflight OPTIONS instantaneamente com 204 e headers CORS completos."""
    if request.method == "OPTIONS":
        return Response("", status=204)
    return None


@app.errorhandler(Exception)
def handle_unexpected_exception(exc: Exception) -> tuple[Response, int]:
    """Garante respostas sempre em JSON estruturado (nunca HTML 500 do Flask)."""
    if HTTPException is not None and isinstance(exc, HTTPException):
        code = int(exc.code or 500)
        desc = str(exc.description or exc.name or f"Erro HTTP {code}")
        return (
            jsonify(
                {
                    "ok": False,
                    "order_executed": False,
                    "error": desc,
                    "message": desc,
                }
            ),
            code,
        )
    err_text = f"{type(exc).__name__}: {exc}"
    return (
        jsonify(
            {
                "ok": False,
                "order_executed": False,
                "error": err_text,
                "message": f"Erro interno no servidor: {err_text}",
            }
        ),
        500,
    )


# ---------------------------------------------------------------------------
# Headers CORS Garantidos + Compressão HTTP Gzip Nativa (>= 1024 bytes)
# ---------------------------------------------------------------------------
@app.after_request
def compress_json_response(response: Response) -> Response:
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = (
        "Content-Type, Authorization, Accept, X-Requested-With"
    )
    response.headers["Access-Control-Max-Age"] = "86400"

    if (
        response.direct_passthrough
        or response.status_code < 200
        or response.status_code >= 300
        or "Content-Encoding" in response.headers
    ):
        return response

    content_type = (response.content_type or "").lower()
    if "application/json" not in content_type:
        return response

    vary_existing = response.headers.get("Vary") or ""
    if "accept-encoding" not in vary_existing.lower():
        response.headers["Vary"] = f"{vary_existing}, Accept-Encoding".strip(", ")

    accept_encoding = (request.headers.get("Accept-Encoding") or "").lower()
    if "gzip" not in accept_encoding:
        return response

    raw_data = response.get_data()
    if len(raw_data) < GZIP_MIN_BYTES:
        return response

    compressed = gzip.compress(raw_data, compresslevel=6)
    if len(compressed) >= len(raw_data):
        return response

    response.set_data(compressed)
    response.headers["Content-Encoding"] = "gzip"
    response.headers["Content-Length"] = str(len(compressed))
    return response


# ---------------------------------------------------------------------------
# Estado Global em Memória + Locks
# ---------------------------------------------------------------------------
state_lock = threading.Lock()
iq_action_lock = threading.Lock()
timesync_lock = threading.Lock()
stop_event = threading.Event()
monitor_thread: Optional[threading.Thread] = None

# Rastreador para detectar congelamento de `timesync.server_timestamp`
timesync_tracker: dict[str, float] = {
    "last_srv_ts": 0.0,
    "last_change_local": 0.0,
}

state: dict[str, Any] = {
    "session_id": "",
    "api": None,
    "pending_2fa_api": None,
    "connected": False,
    "monitoring": False,
    "mode": "PRACTICE",
    "balance": 0.0,
    "session_pnl": 0.0,
    "wins": 0,
    "losses": 0,
    "ties": 0,
    "focused_asset": "EURUSD-OTC",
    "assets": [],
    "timeframe": 60,
    "strategy": "score_pro_v5",
    "auto_trade": False,
    "market_type": "binary",
    "amount": 2.0,
    "expiration": 1,
    "stop_win": 0.0,
    "stop_loss": 0.0,
    "stop_reason": "",
    "telegram_token": "",
    "telegram_chat_id": "",
    "available_assets": list(DEFAULT_FALLBACK_ASSETS),
    "candles_buffer": {},           # dict[asset, list[candle_dict]] (até 350 velas por ativo)
    "last_candle_by_asset": {},     # dict[asset, candle_dict]
    "asset_errors": {},             # dict[asset, str]
    "last_signal_bar": {},          # dict[asset, int]
    "executed_trade_keys": set(),   # set[tuple[asset, tf, entry_candle_to, direction]]
    "signals": [],                  # últimos 100 sinais/ordens
    "market_cooldowns": {},         # dict[tuple[base_asset, market_type], tuple[until_ts, reason]]
    "open_cache_refreshing": False,
    "open_instruments_cache": {
        "updated_at": 0.0,
        "turbo": {},
        "binary": {},
        "digital": {},
    },
    "last_error": "",
}


# ---------------------------------------------------------------------------
# Utilitários Puros (Relógio Blindado, Cooldown, Velas, Indicadores, Telegram)
# ---------------------------------------------------------------------------
def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        if val is None or val == "":
            return default
        num = float(val)
        return num if num == num else default
    except (TypeError, ValueError):
        return default


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        if val is None or val == "":
            return default
        return int(float(val))
    except (TypeError, ValueError):
        return default


def _normalize_unix_sec(ts_val: Any) -> int:
    raw = _safe_int(ts_val, 0)
    if raw <= 0:
        return 0
    if raw > 10_000_000_000_000_000:  # nanossegundos (`at` da IQ Option)
        return raw // 1_000_000_000
    if raw > 10_000_000_000:          # milissegundos
        return raw // 1_000
    return raw


def _get_broker_now_sec(api: Any) -> float:
    """
    Retorna o timestamp atual sincronizado com a IQ Option, protegido contra
    congelamento do `timesync.server_timestamp` (muito comum em redes móveis/Termux).
    Só utiliza `server_timestamp` quando está avançando e dentro de ±3.0s do UTC local.
    """
    local_now = time.time()
    try:
        inner = getattr(api, "api", None)
        timesync = getattr(inner, "timesync", None) if inner is not None else None
        srv_ts = _safe_float(getattr(timesync, "server_timestamp", 0.0), 0.0)
        if srv_ts > 1_000_000_000_000:  # caso venha em ms
            srv_ts /= 1000.0
        if srv_ts > 1_000_000_000 and abs(srv_ts - local_now) <= MAX_TIMESYNC_DRIFT_SEC:
            with timesync_lock:
                prev_srv = timesync_tracker["last_srv_ts"]
                if abs(srv_ts - prev_srv) >= 0.05:
                    timesync_tracker["last_srv_ts"] = srv_ts
                    timesync_tracker["last_change_local"] = local_now
                    return srv_ts
                # Se parou de avançar por mais de 2.5s, está congelado -> usa UTC local
                if (local_now - timesync_tracker["last_change_local"]) <= TIMESYNC_STALE_FREEZE_SEC:
                    return srv_ts
    except Exception:
        pass
    return local_now


def _max_entry_delay_for_tf(timeframe_sec: int) -> float:
    """
    Janela máxima permitida após o fechamento da vela.
    Em M1 permite até 12s (ainda muito abaixo da virada de 30s da IQ Option),
    absorvendo latência de Termux + Cloudflare Tunnel + múltiplos sinais simultâneos.
    """
    tf = max(60, int(timeframe_sec or 60))
    if tf <= 60:
        return MAX_ENTRY_DELAY_M1_SEC
    return min(20.0, max(MAX_ENTRY_DELAY_M1_SEC, tf * 0.08))


def _compute_iq_expiration_ts(
    exec_ts: float, expiration_min: int, market_type: str = "binary"
) -> int:
    """
    Calcula o timestamp exato de vencimento na IQ Option aplicando a regra dos 30 segundos:
    - Se faltam > 30s para o próximo fechamento cheio, vence no próximo slot;
    - Se faltam <= 30s, a corretora pula automaticamente para o slot seguinte.
    """
    dur = max(1, int(expiration_min or 1))
    now_sec = float(exec_ts)
    mkt = str(market_type or "binary").strip().lower()

    if mkt == "digital" and dur in (1, 5, 15):
        slot_sec = dur * 60
        next_slot = ((int(now_sec) // slot_sec) + 1) * slot_sec
        return int(next_slot + slot_sec if (next_slot - now_sec) <= 30.0 else next_slot)

    next_min = ((int(now_sec) // 60) + 1) * 60
    first_valid_min = next_min + 60 if (next_min - now_sec) <= 30.0 else next_min
    return int(first_valid_min + (dur - 1) * 60)


def _strip_op_suffix(symbol: str) -> str:
    clean = str(symbol or "").strip().upper()
    if clean.endswith("-OP"):
        return clean[:-3]
    if clean.endswith("-OPT"):
        return clean[:-4]
    return clean


def _is_unavailable_error_text(err_text: str) -> bool:
    low = str(err_text or "").strip().lower()
    if not low:
        return False
    return any(marker in low for marker in UNAVAILABLE_ERROR_MARKERS)


def _get_market_cooldown(asset_sym: str, market_type: str) -> tuple[bool, str]:
    """Verifica se `(ativo, mercado)` está em cooldown temporário por suspensão/fechamento."""
    key = (_strip_op_suffix(asset_sym), str(market_type or "binary").strip().lower())
    now_ts = time.time()
    with state_lock:
        cooldowns = state.get("market_cooldowns")
        if not isinstance(cooldowns, dict):
            return False, ""
        entry = cooldowns.get(key)
        if not entry:
            return False, ""
        until_ts, reason = entry
        if now_ts < float(until_ts):
            rem = max(1, int(float(until_ts) - now_ts))
            return True, f"{reason} (pausa {rem}s p/ não travar fila)"
        cooldowns.pop(key, None)
    return False, ""


def _set_market_cooldown(
    asset_sym: str,
    market_type: str,
    reason: str,
    duration_sec: float = UNAVAILABLE_COOLDOWN_SEC,
) -> None:
    key = (_strip_op_suffix(asset_sym), str(market_type or "binary").strip().lower())
    clean_reason = str(reason or "ativo suspenso/fechado na corretora").strip()[:160]
    with state_lock:
        cooldowns = state.setdefault("market_cooldowns", {})
        cooldowns[key] = (time.time() + max(15.0, float(duration_sec)), clean_reason)


def _clear_market_cooldown(asset_sym: str, market_type: str) -> None:
    key = (_strip_op_suffix(asset_sym), str(market_type or "binary").strip().lower())
    with state_lock:
        cooldowns = state.get("market_cooldowns")
        if isinstance(cooldowns, dict):
            cooldowns.pop(key, None)


def normalize_candle(raw: Any, timeframe_sec: int = 60) -> Optional[dict[str, Any]]:
    if not isinstance(raw, dict):
        return None

    open_p = _safe_float(raw.get("open"), -1.0)
    close_p = _safe_float(raw.get("close"), -1.0)
    if open_p <= 0 or close_p <= 0:
        return None

    raw_high = _safe_float(raw.get("high", raw.get("max", max(open_p, close_p))), max(open_p, close_p))
    raw_low = _safe_float(raw.get("low", raw.get("min", min(open_p, close_p))), min(open_p, close_p))
    high_p = max(raw_high, open_p, close_p)
    low_p = min(raw_low, open_p, close_p) if raw_low > 0 else min(open_p, close_p)
    vol = max(0.0, _safe_float(raw.get("volume"), 0.0))

    tf = max(1, int(timeframe_sec or 60))
    from_sec = _normalize_unix_sec(raw.get("from") or raw.get("time"))
    to_sec = _normalize_unix_sec(raw.get("to"))
    at_sec = _normalize_unix_sec(raw.get("at"))

    if from_sec <= 0 and to_sec > tf:
        from_sec = to_sec - tf
    elif from_sec <= 0 and at_sec > 0:
        from_sec = (at_sec // tf) * tf

    if from_sec <= 0:
        return None

    if to_sec <= from_sec:
        to_sec = from_sec + tf

    return {
        "time": from_sec,
        "from": from_sec,
        "to": to_sec,
        "open": open_p,
        "high": high_p,
        "low": low_p,
        "close": close_p,
        "volume": vol,
    }


def merge_candle_buffers(
    existing: list[dict[str, Any]],
    incoming: list[Any],
    timeframe_sec: int = 60,
    max_candles: int = INITIAL_CANDLES,
) -> list[dict[str, Any]]:
    by_from: dict[int, dict[str, Any]] = {}
    for c in existing:
        if isinstance(c, dict) and isinstance(c.get("from"), int):
            by_from[c["from"]] = c

    for item in incoming:
        norm = normalize_candle(item, timeframe_sec)
        if norm is not None:
            by_from[norm["from"]] = norm

    ordered = [by_from[k] for k in sorted(by_from.keys())]
    if len(ordered) > max_candles:
        return ordered[-max_candles:]
    return ordered


def read_actives_opcodes() -> list[str]:
    names: set[str] = set()
    if iq_constants is not None:
        actives_dict = getattr(iq_constants, "ACTIVES", None)
        if isinstance(actives_dict, dict):
            for k in actives_dict.keys():
                clean = str(k).strip().upper()
                if clean:
                    names.add(clean)
    if not names:
        names.update(DEFAULT_FALLBACK_ASSETS)
    return sorted(names)


def resolve_opcode_symbol(asset: str) -> tuple[str, bool]:
    clean = str(asset or "").strip().upper()
    if not clean:
        return "", False
    if iq_constants is None:
        return clean, True
    actives_dict = getattr(iq_constants, "ACTIVES", None)
    if not isinstance(actives_dict, dict) or not actives_dict:
        return clean, True
    if clean in actives_dict:
        return clean, True
    for key in actives_dict.keys():
        if str(key).strip().upper() == clean:
            return str(key), True
    return clean, False


def resolve_iq_asset_symbol(api: Any, asset: str) -> str:
    """Resolve o símbolo exato na tabela de opcodes da IQ Option preservando o case."""
    resolved, known = resolve_opcode_symbol(asset)
    if known and resolved:
        return resolved
    return str(asset or "").strip().upper()


def compute_ema_series(values: list[float], period: int) -> list[Optional[float]]:
    n = len(values)
    out: list[Optional[float]] = [None] * n
    if period <= 0 or n < period:
        return out
    k = 2.0 / (period + 1.0)
    ema_val = sum(values[:period]) / float(period)
    out[period - 1] = ema_val
    for i in range(period, n):
        ema_val = (values[i] * k) + (ema_val * (1.0 - k))
        out[i] = ema_val
    return out


def compute_rsi_last(values: list[float], period: int = 14) -> Optional[float]:
    if len(values) <= period:
        return None
    gains = 0.0
    losses = 0.0
    for i in range(1, period + 1):
        diff = values[i] - values[i - 1]
        if diff >= 0:
            gains += diff
        else:
            losses -= diff
    avg_gain = gains / float(period)
    avg_loss = losses / float(period)
    for i in range(period + 1, len(values)):
        diff = values[i] - values[i - 1]
        gain = diff if diff > 0 else 0.0
        loss = -diff if diff < 0 else 0.0
        avg_gain = ((avg_gain * (period - 1)) + gain) / float(period)
        avg_loss = ((avg_loss * (period - 1)) + loss) / float(period)
    if avg_loss == 0:
        return 100.0
    rs = avg_gain / avg_loss
    return 100.0 - (100.0 / (1.0 + rs))


def evaluate_consecutive_3(candles: list[dict[str, Any]], threshold: int = 3) -> Optional[str]:
    need = max(2, int(threshold))
    if len(candles) < need:
        return None
    recent = candles[-need:]
    if len(candles) >= 10:
        sample = candles[-10:]
        avg_range = sum(max(0.0, c["high"] - c["low"]) for c in sample) / float(len(sample))
        last_body = abs(recent[-1]["close"] - recent[-1]["open"])
        if avg_range > 0 and last_body < avg_range * 0.12:
            return None
    if all(c["close"] > c["open"] for c in recent):
        return "PUT"
    if all(c["close"] < c["open"] for c in recent):
        return "CALL"
    return None


def evaluate_score_pro_v5(candles: list[dict[str, Any]]) -> Optional[str]:
    """
    Motor em Python puro (sem NumPy/Pandas) com confluência de tendência (EMA 21/50/200),
    RSI 14, impulso MACD e confirmação de corpo/candle.
    """
    if len(candles) < 60:
        return None

    closes = [float(c["close"]) for c in candles]
    ema21 = compute_ema_series(closes, 21)
    ema50 = compute_ema_series(closes, 50)
    ema200 = compute_ema_series(closes, 200)
    ema12 = compute_ema_series(closes, 12)
    ema26 = compute_ema_series(closes, 26)
    rsi = compute_rsi_last(closes, 14)

    e21 = ema21[-1]
    e50 = ema50[-1]
    e50_prev = ema50[-4] if len(ema50) >= 4 else None
    if e21 is None or e50 is None or e50_prev is None or rsi is None:
        return None

    macd_vals = [a - b for a, b in zip(ema12, ema26) if a is not None and b is not None]
    if len(macd_vals) < 12:
        return None
    sig_vals = compute_ema_series(macd_vals, 9)
    if sig_vals[-1] is None or sig_vals[-2] is None:
        return None

    hist = macd_vals[-1] - sig_vals[-1]
    prev_hist = macd_vals[-2] - sig_vals[-2]

    last = candles[-1]
    body = abs(last["close"] - last["open"])
    rng = max(last["high"] - last["low"], 1e-9)
    if (body / rng) < 0.30:
        return None

    e200 = ema200[-1]
    macro_up = True if e200 is None else (e50 > e200)
    macro_down = True if e200 is None else (e50 < e200)

    score_call = 0
    if e21 > e50 and e50 >= e50_prev:
        score_call += 2
    if macro_up:
        score_call += 1
    if 42.0 <= rsi <= 68.0:
        score_call += 1
    if hist > prev_hist or macd_vals[-1] > sig_vals[-1]:
        score_call += 1
    if last["close"] > last["open"] and last["close"] > e21:
        score_call += 1

    if score_call >= 5 and last["close"] > last["open"]:
        return "CALL"

    score_put = 0
    if e21 < e50 and e50 <= e50_prev:
        score_put += 2
    if macro_down:
        score_put += 1
    if 32.0 <= rsi <= 58.0:
        score_put += 1
    if hist < prev_hist or macd_vals[-1] < sig_vals[-1]:
        score_put += 1
    if last["close"] < last["open"] and last["close"] < e21:
        score_put += 1

    if score_put >= 5 and last["close"] < last["open"]:
        return "PUT"

    return None


def evaluate_outcome(direction: str, entry_price: float, exit_price: float) -> str:
    diff = exit_price - entry_price
    if abs(diff) < 1e-9:
        return "TIE"
    if direction == "CALL":
        return "WIN" if diff > 0 else "LOSS"
    return "WIN" if diff < 0 else "LOSS"


def extract_chats_from_updates(updates_result: list[Any]) -> list[dict[str, str]]:
    chats: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in updates_result:
        if not isinstance(item, dict):
            continue
        chat = (
            (item.get("message") or {}).get("chat")
            or (item.get("edited_message") or {}).get("chat")
            or (item.get("channel_post") or {}).get("chat")
            or (item.get("edited_channel_post") or {}).get("chat")
            or (item.get("my_chat_member") or {}).get("chat")
            or (item.get("chat_member") or {}).get("chat")
            or ((item.get("callback_query") or {}).get("message") or {}).get("chat")
        )
        if isinstance(chat, dict) and chat.get("id") is not None:
            cid = str(chat["id"]).strip()
            if cid and cid not in seen:
                seen.add(cid)
                title = (
                    chat.get("title")
                    or chat.get("first_name")
                    or chat.get("username")
                    or cid
                )
                chats.append(
                    {
                        "chat_id": cid,
                        "title": str(title),
                        "type": str(chat.get("type") or "private"),
                    }
                )
    return chats


def send_telegram_html(
    token: str,
    chat_id: str,
    html_text: str,
    timeout_sec: float = TELEGRAM_SEND_TIMEOUT_SEC,
) -> tuple[bool, str]:
    clean_token = (token or "").strip()
    clean_chat = (chat_id or "").strip()
    if not clean_token or not clean_chat:
        return False, "Informe o Bot Token e o Chat ID do Telegram."

    url = f"https://api.telegram.org/bot{clean_token}/sendMessage"
    try:
        resp = requests.post(
            url,
            json={
                "chat_id": clean_chat,
                "text": html_text,
                "parse_mode": "HTML",
                "disable_web_page_preview": True,
            },
            timeout=max(2.0, float(timeout_sec)),
        )
        payload = resp.json() if resp.content else {}
        if resp.ok and isinstance(payload, dict) and payload.get("ok"):
            return True, ""
        desc = (
            str(payload.get("description"))
            if isinstance(payload, dict) and payload.get("description")
            else f"Erro HTTP {resp.status_code} ao enviar ao Telegram."
        )
        return False, desc
    except Exception as exc:
        return False, str(exc)


# ---------------------------------------------------------------------------
# Background Threads: Opcodes, Cache de Ativos Abertos e Resolução de Ordens
# ---------------------------------------------------------------------------
def _trigger_open_cache_refresh_async(api: Any, expected_session_id: str, force: bool = False) -> None:
    """Dispara renovação do cache `init_v2` em thread daemon sem bloquear o loop de 0.5s."""
    with state_lock:
        if state["session_id"] != expected_session_id or state["open_cache_refreshing"]:
            return
        cache = state.get("open_instruments_cache") or {}
        if not force and (time.time() - float(cache.get("updated_at") or 0.0)) < OPEN_CACHE_SYNC_INTERVAL_SEC:
            return
        state["open_cache_refreshing"] = True

    def _worker() -> None:
        try:
            _refresh_open_instruments_cache(api, force=True)
        except Exception:
            pass
        finally:
            with state_lock:
                state["open_cache_refreshing"] = False

    threading.Thread(target=_worker, daemon=True).start()


def _update_actives_opcode_daemon(api: Any, expected_session_id: str) -> None:
    """
    `api.update_ACTIVES_OPCODE()` leva ~15-20s na `iqoptionapi==7.1.1`.
    Roda em thread daemon logo após `/api/connect` para nunca travar o login,
    e também aquece o mapa de ativos abertos de Opções (turbo/binary) inclusive OTC.
    """
    try:
        _refresh_open_instruments_cache(api, force=True)
        if hasattr(api, "update_ACTIVES_OPCODE"):
            api.update_ACTIVES_OPCODE()
        updated_assets = read_actives_opcodes()
        with state_lock:
            if state["session_id"] == expected_session_id and updated_assets:
                state["available_assets"] = updated_assets
        _refresh_open_instruments_cache(api, force=True)
    except Exception:
        pass


def _check_risk_limit_locked() -> Optional[str]:
    stop_w = float(state.get("stop_win") or 0.0)
    stop_l = float(state.get("stop_loss") or 0.0)
    pnl = float(state.get("session_pnl") or 0.0)
    if stop_w > 0 and pnl >= stop_w:
        return f"Stop Win atingido (+${pnl:.2f} >= ${stop_w:.2f}). Monitoramento pausado."
    if stop_l > 0 and pnl <= -abs(stop_l):
        return f"Stop Loss atingido (-${abs(pnl):.2f} <= -${abs(stop_l):.2f}). Monitoramento pausado."
    return None


def _normalize_iq_money(raw_val: float, reference_stake: float) -> float:
    """
    A IQ Option envia alguns campos de `option-closed` em micro-unidades (`valor * 1_000_000`,
    ex.: `$200` chega como `200000000`). Normaliza automaticamente para dólares reais.
    """
    val = float(raw_val)
    ref = max(1.0, abs(float(reference_stake or 0.0)))
    if abs(val) >= ref * 1000.0 and abs(val / 1_000_000.0) <= ref * 25.0:
        return val / 1_000_000.0
    return val


def _extract_socket_option_closed(
    api: Any, oid_param: Any, amount: float, entry_price: float = 0.0
) -> Optional[tuple[str, float, Optional[float]]]:
    """
    Lê resultado exato direto de `api.api.socket_option_closed[oid]` (quando disponível)
    sem travar em loops infinitos da `iqoptionapi==7.1.1`.
    Retorna `(outcome, net_pnl, exit_price)` ou `None`.
    """
    inner = getattr(api, "api", None)
    closed_map = getattr(inner, "socket_option_closed", None) if inner is not None else None
    if not isinstance(closed_map, dict):
        return None
    raw = closed_map.get(oid_param)
    if raw is None and str(oid_param).isdigit():
        raw = closed_map.get(int(str(oid_param))) or closed_map.get(str(oid_param))
    if not isinstance(raw, dict):
        return None
    msg = raw.get("msg") if isinstance(raw.get("msg"), dict) else raw
    win_str = str(msg.get("win") or "").strip().lower()
    if win_str not in ("win", "loose", "loss", "equal", "tie"):
        return None

    fallback_stake = max(1.0, round(abs(_safe_float(amount, 2.0)), 2))
    raw_sum = msg.get("sum")
    if raw_sum is not None and _safe_float(raw_sum, 0.0) > 0:
        stake = _normalize_iq_money(_safe_float(raw_sum, fallback_stake), fallback_stake)
    elif msg.get("amount") is not None and _safe_float(msg.get("amount"), 0.0) > 0:
        stake = _normalize_iq_money(_safe_float(msg.get("amount"), fallback_stake), fallback_stake)
    else:
        stake = fallback_stake
    stake = round(abs(stake), 2)

    raw_win = msg.get("win_amount")
    if raw_win is None:
        raw_win = msg.get("profit_amount")
    win_amount = (
        _normalize_iq_money(_safe_float(raw_win, -1.0), stake)
        if raw_win is not None
        else -1.0
    )
    profit_income = _safe_float(msg.get("profit_income"), 0.0)

    if win_str == "win":
        if win_amount > stake:
            net_pnl = round(win_amount - stake, 2)
        elif profit_income > 100.0:
            net_pnl = round(stake * (profit_income - 100.0) / 100.0, 2)
        elif win_amount > 0:
            net_pnl = round(win_amount, 2)
        else:
            net_pnl = round(stake * 0.85, 2)
        out = "WIN"
    elif win_str in ("loose", "loss"):
        net_pnl = -round(abs(stake), 2)
        out = "LOSS"
    else:
        net_pnl = 0.0
        out = "TIE"

    raw_close_q = (
        msg.get("close_quote")
        if msg.get("close_quote") is not None
        else msg.get("close_value")
    )
    close_q = _safe_float(raw_close_q, 0.0)
    if close_q > 0 and entry_price > 0 and close_q > entry_price * 1000.0:
        close_q = close_q / 1_000_000.0
    return out, net_pnl, (close_q if close_q > 0 else None)


def _resolve_signal_outcome_daemon(
    expected_session_id: str,
    signal_id: str,
    asset: str,
    direction: str,
    entry_price: float,
    order_id: Optional[str],
    market_type: str,
    amount: float,
    expiration_min: int,
    timeframe_sec: int,
    entry_candle_to: int,
    target_exp_ts: Optional[int] = None,
    count_in_scoreboard: bool = True,
    notify_telegram: bool = True,
) -> None:
    """
    Aguarda o vencimento real da operação/sinal (`target_exp_ts`), consulta o resultado
    oficial da corretora (com P&L exato) e atualiza o placar e o Telegram.
    Garante fallback robusto via `get_candles` para nenhum registro ficar preso em PENDING.
    """
    try:
        outcome: Optional[str] = None
        pnl: Optional[float] = None
        exit_price: Optional[float] = None

        with state_lock:
            api = state["api"] if state["session_id"] == expected_session_id else None

        target_to = (
            int(target_exp_ts)
            if target_exp_ts and int(target_exp_ts) > 0
            else entry_candle_to + max(60, expiration_min * 60)
        )

        if order_id and api is not None:
            oid_param: Any = int(str(order_id)) if str(order_id).isdigit() else order_id
            now_broker = _get_broker_now_sec(api)
            pre_wait = max(0.0, (target_to - 2.0) - now_broker)
            if pre_wait > 0:
                time.sleep(min(pre_wait, float((expiration_min + 2) * 60)))

            with state_lock:
                if not state["connected"] or state["session_id"] != expected_session_id:
                    return

            if market_type == "digital":
                deadline = max(time.time() + 30.0, target_to + 40.0)
                while time.time() < deadline:
                    with state_lock:
                        if not state["connected"] or state["session_id"] != expected_session_id:
                            return
                    if hasattr(api, "check_win_digital_v2"):
                        ok_d, res_d, err_d = _call_with_timeout(
                            lambda: api.check_win_digital_v2(oid_param), 3.0
                        )
                        if ok_d and err_d is None and isinstance(res_d, tuple) and len(res_d) >= 2:
                            checked, gain = res_d[0], res_d[1]
                            if checked and gain is not None:
                                profit = round(_normalize_iq_money(float(gain), amount), 2)
                                pnl = profit
                                outcome = "WIN" if profit > 0 else "LOSS" if profit < 0 else "TIE"
                                break
                    time.sleep(1.5)
            else:
                # 1. Lê primeiro `socket_option_closed` até `target_to + 38s`
                deadline = max(time.time() + 30.0, target_to + 38.0)
                has_socket_map = isinstance(
                    getattr(getattr(api, "api", None), "socket_option_closed", None), dict
                )
                if has_socket_map:
                    while time.time() < deadline:
                        with state_lock:
                            if not state["connected"] or state["session_id"] != expected_session_id:
                                return
                        extracted = _extract_socket_option_closed(api, oid_param, amount, entry_price)
                        if extracted is not None:
                            outcome, pnl, exit_price = extracted
                            break
                        time.sleep(1.0)

                # 2. Fallback seguro via `check_win_v4` / `check_win_v3` com timeout rígido
                if pnl is None and hasattr(api, "check_win_v4"):
                    rem = max(6.0, min(16.0, deadline - time.time()))
                    ok_v4, res_v4, err_v4 = _call_with_timeout(
                        lambda: api.check_win_v4(oid_param), rem
                    )
                    if ok_v4 and err_v4 is None and isinstance(res_v4, tuple) and len(res_v4) >= 2:
                        status_str, gain = res_v4[0], res_v4[1]
                        st_lower = str(status_str or "").strip().lower()
                        norm_gain = _normalize_iq_money(_safe_float(gain, 0.0), amount)
                        if st_lower == "win":
                            pnl = round(abs(norm_gain), 2)
                            outcome = "WIN"
                        elif st_lower in ("loose", "loss"):
                            pnl = round(-abs(norm_gain) if norm_gain != 0 else -abs(amount), 2)
                            outcome = "LOSS"
                        elif st_lower in ("equal", "tie"):
                            pnl = 0.0
                            outcome = "TIE"

                if pnl is None and hasattr(api, "check_win_v3"):
                    ok_v3, raw_v3, err_v3 = _call_with_timeout(
                        lambda: api.check_win_v3(oid_param), 5.0
                    )
                    if ok_v3 and err_v3 is None and raw_v3 is not None:
                        profit = round(_normalize_iq_money(float(raw_v3), amount), 2)
                        pnl = profit
                        outcome = "WIN" if profit > 0 else "LOSS" if profit < 0 else "TIE"

        # Somente Sinal OU fallback via candle fechado (evita registros travados em Aguardando)
        if outcome is None:
            now_broker = _get_broker_now_sec(api) if api is not None else time.time()
            wait_sec = max(0.0, (target_to + 1.5) - now_broker)
            if wait_sec > 0:
                time.sleep(min(wait_sec, float((expiration_min + 2) * 60)))

            closed_bar: Optional[dict[str, Any]] = None
            poll_deadline = time.time() + 30.0
            direct_fetch_count = 0

            while time.time() < poll_deadline:
                with state_lock:
                    if state["session_id"] != expected_session_id:
                        return
                    buf = list(state["candles_buffer"].get(asset) or [])

                now_check = _get_broker_now_sec(api) if api is not None else time.time()
                exact_bar = None
                for bar in buf:
                    b_to = int(bar.get("to") or 0)
                    if b_to == target_to and now_check >= b_to + 1:
                        exact_bar = bar
                        break
                if exact_bar is None:
                    for bar in buf:
                        b_to = int(bar.get("to") or 0)
                        if b_to >= target_to and now_check >= b_to + 1:
                            exact_bar = bar
                            break

                has_newer = any(int(b.get("to") or 0) > target_to for b in buf)
                if exact_bar is not None and (has_newer or now_check >= int(exact_bar["to"]) + 3):
                    closed_bar = exact_bar
                    break

                remaining_poll = poll_deadline - time.time()
                if (
                    api is not None
                    and direct_fetch_count < 2
                    and (
                        (direct_fetch_count == 0 and remaining_poll <= 22.0)
                        or (direct_fetch_count == 1 and remaining_poll <= 10.0)
                    )
                ):
                    direct_fetch_count += 1
                    iq_sym = resolve_iq_asset_symbol(api, asset)
                    ok_gc, raw_gc, err_gc = _call_with_timeout(
                        lambda s=iq_sym: api.get_candles(s, timeframe_sec, 6, time.time()), 4.0
                    )
                    if ok_gc and err_gc is None and isinstance(raw_gc, list) and raw_gc:
                        merged_gc = merge_candle_buffers([], raw_gc, timeframe_sec, 12)
                        for bar in merged_gc:
                            b_to = int(bar.get("to") or 0)
                            if b_to >= target_to and time.time() >= b_to + 1:
                                closed_bar = bar
                                break
                        if closed_bar is not None:
                            break

                time.sleep(1.0)

            # Último recurso caso nenhuma vela exata tenha chegado: usa a vela mais recente >= target_to
            if closed_bar is None:
                with state_lock:
                    buf_final = list(state["candles_buffer"].get(asset) or [])
                for bar in reversed(buf_final):
                    if int(bar.get("to") or 0) >= target_to:
                        closed_bar = bar
                        break

            if closed_bar is not None:
                exit_price = float(closed_bar["close"])
                outcome = evaluate_outcome(direction, entry_price, exit_price)

        if outcome is None:
            return

        new_balance: Optional[float] = None
        if pnl is not None and api is not None:
            ok_b, bal_val, err_b = _call_with_timeout(api.get_balance, 3.0)
            if ok_b and err_b is None and bal_val is not None:
                new_balance = round(float(bal_val), 2)

        tg_token = ""
        tg_chat = ""
        stop_alert: Optional[str] = None
        wins_now = 0
        losses_now = 0
        pnl_now = 0.0

        with state_lock:
            if state["session_id"] != expected_session_id:
                return
            if count_in_scoreboard:
                if outcome == "WIN":
                    state["wins"] = int(state["wins"]) + 1
                elif outcome == "LOSS":
                    state["losses"] = int(state["losses"]) + 1
                else:
                    state["ties"] = int(state["ties"]) + 1

            if pnl is not None:
                state["session_pnl"] = round(float(state["session_pnl"]) + pnl, 2)
            if new_balance is not None:
                state["balance"] = new_balance

            for sig in state["signals"]:
                if sig.get("id") == signal_id:
                    sig["result"] = outcome
                    sig["pnl"] = pnl
                    sig["exit_price"] = exit_price
                    break

            if state["auto_trade"] and state["monitoring"] and pnl is not None:
                hit = _check_risk_limit_locked()
                if hit:
                    state["monitoring"] = False
                    state["stop_reason"] = hit
                    state["last_error"] = hit
                    stop_event.set()
                    stop_alert = hit

            tg_token = str(state["telegram_token"] or "")
            tg_chat = str(state["telegram_chat_id"] or "")
            wins_now = int(state["wins"])
            losses_now = int(state["losses"])
            pnl_now = float(state["session_pnl"])

        if notify_telegram and tg_token and tg_chat:
            badge = "✅ WIN" if outcome == "WIN" else "❌ LOSS" if outcome == "LOSS" else "⚪ EMPATE"
            msg_lines = [
                f"<b>{badge} — {html.escape(asset)} ({html.escape(direction)})</b>",
                f"• Entrada: <code>{entry_price:.5f}</code>",
            ]
            if exit_price is not None:
                msg_lines.append(f"• Saída: <code>{exit_price:.5f}</code>")
            if pnl is not None and order_id:
                sign = "+" if pnl >= 0 else "-"
                msg_lines.append(f"• Ordem #{html.escape(str(order_id))}: <b>{sign}${abs(pnl):.2f}</b>")
            pnl_sign = "+" if pnl_now >= 0 else "-"
            msg_lines.append(
                f"• Placar: <b>{wins_now}W / {losses_now}L</b> | P&amp;L: <code>{pnl_sign}${abs(pnl_now):.2f}</code>"
            )
            res_tg_ok, _ = send_telegram_html(tg_token, tg_chat, "\n".join(msg_lines))
            if res_tg_ok:
                with state_lock:
                    for sig in state["signals"]:
                        if sig.get("id") == signal_id:
                            sig["result_telegram_sent"] = True
                            break

            if stop_alert:
                send_telegram_html(
                    tg_token,
                    tg_chat,
                    f"🛑 <b>TRAVA DE RISCO</b>\n{html.escape(stop_alert)}",
                )
    except Exception:
        pass


def _is_valid_order_id(oid: Any) -> bool:
    if oid is None or isinstance(oid, (bool, dict, list, tuple, set)):
        return False
    if isinstance(oid, (int, float)):
        return oid > 0 and oid == oid
    s = str(oid).strip()
    if not s or " " in s or len(s) > 64:
        return False
    if s.lower() in ("none", "false", "true", "null", "0", "error", "failed", "nan"):
        return False
    return True


def _call_with_timeout(fn: Any, timeout_sec: float) -> tuple[bool, Any, Optional[Exception]]:
    """
    Executa chamadas síncronas da `iqoptionapi==7.1.1` em thread daemon com timeout rígido,
    impedindo travamentos infinitos internos da biblioteca.
    """
    done = threading.Event()
    box: dict[str, Any] = {"val": None, "err": None}

    def _runner() -> None:
        try:
            box["val"] = fn()
        except Exception as exc:
            box["err"] = exc
        finally:
            done.set()

    t = threading.Thread(target=_runner, daemon=True)
    t.start()
    if not done.wait(max(0.2, float(timeout_sec))):
        return False, None, None
    return True, box["val"], box["err"]


def _ensure_iq_session_ready(api: Any, account_mode: str) -> tuple[bool, str]:
    """Garante que o WebSocket da IQ Option está ativo e sincronizado na conta correta."""
    try:
        # Caminho rápido em memória: se o WebSocket já está marcado como vivo, retorna em 0ms
        inner = getattr(api, "api", None)
        ws_alive = getattr(inner, "websocket_alive", None) if inner is not None else None
        if ws_alive is True:
            return True, ""

        if hasattr(api, "check_connect"):
            ok_chk, is_conn, err_chk = _call_with_timeout(api.check_connect, 2.0)
            if not ok_chk:
                return False, "Tempo limite ao verificar conexão com a IQ Option."
            if err_chk is not None:
                return False, f"Erro ao verificar conexão com IQ Option: {err_chk}"
            if not is_conn:
                ok_rec, res, err_rec = _call_with_timeout(api.connect, 4.0)
                if not ok_rec:
                    return False, "Tempo limite ao reconectar na IQ Option."
                if err_rec is not None:
                    return False, f"Erro ao reconectar na IQ Option: {err_rec}"
                check = res[0] if isinstance(res, tuple) and len(res) >= 1 else bool(res)
                if not check:
                    reason = res[1] if isinstance(res, tuple) and len(res) >= 2 else "Sessão desconectada."
                    return False, f"Falha ao reconectar na IQ Option: {reason}"
                if hasattr(api, "change_balance"):
                    _call_with_timeout(lambda: api.change_balance(account_mode), 2.0)
        return True, ""
    except Exception as exc:
        return False, f"Erro ao verificar conexão com IQ Option: {exc}"


def _is_schedule_open(schedule: Any, now_ts: float) -> bool:
    if not isinstance(schedule, list) or len(schedule) == 0:
        return True
    for window in schedule:
        start_ts = 0.0
        end_ts = 0.0
        if isinstance(window, (list, tuple)) and len(window) >= 2:
            start_ts = _safe_float(window[0], 0.0)
            end_ts = _safe_float(window[1], 0.0)
        elif isinstance(window, dict):
            start_ts = _safe_float(window.get("open", window.get("from", 0.0)), 0.0)
            end_ts = _safe_float(window.get("close", window.get("to", 0.0)), 0.0)
        else:
            continue
        if start_ts > 1e12:
            start_ts /= 1000.0
        if end_ts > 1e12:
            end_ts /= 1000.0
        if start_ts <= now_ts <= end_ts:
            return True
    return False


def _register_opcode_symbol(symbol_key: str, active_id: int) -> None:
    """Garante que `iq_constants.ACTIVES[symbol_key]` aponta para o `active_id` aberto da opção."""
    if iq_constants is None or active_id <= 0 or not symbol_key:
        return
    actives_dict = getattr(iq_constants, "ACTIVES", None)
    if isinstance(actives_dict, dict):
        actives_dict[symbol_key] = int(active_id)


def _find_actives_key_case_insensitive(target_upper: str) -> Optional[str]:
    if iq_constants is None or not target_upper:
        return None
    actives_dict = getattr(iq_constants, "ACTIVES", None)
    if not isinstance(actives_dict, dict):
        return None
    if target_upper in actives_dict:
        return target_upper
    for k in actives_dict.keys():
        if str(k).strip().upper() == target_upper:
            return str(k)
    return None


def _refresh_open_instruments_cache(api: Any, force: bool = False) -> dict[str, Any]:
    """
    Atualiza o cache de instrumentos abertos (`turbo` e `binary`, normais e OTC) em background
    via `get_all_init_v2()` e limpa cooldowns de ativos que voltaram a ficar abertos.
    """
    now_ts = time.time()
    with state_lock:
        cache = state.get("open_instruments_cache") or {}
        if not force and (now_ts - float(cache.get("updated_at") or 0.0)) < OPEN_CACHE_TTL_SEC:
            return cache

    turbo_map: dict[str, list[dict[str, Any]]] = {}
    binary_map: dict[str, list[dict[str, Any]]] = {}

    def _add_entry(
        bucket: dict[str, list[dict[str, Any]]],
        raw_name: str,
        active_id: int,
        is_open: bool,
    ) -> None:
        clean_name = str(raw_name or "").replace("front.", "").strip()
        if not clean_name or active_id <= 0:
            return
        upper_name = clean_name.upper()
        base_name = _strip_op_suffix(upper_name)
        entry = {
            "symbol": clean_name,
            "upper": upper_name,
            "active_id": int(active_id),
            "open": bool(is_open),
        }
        for key in (upper_name, base_name):
            items = bucket.setdefault(key, [])
            if not any(it["active_id"] == entry["active_id"] and it["upper"] == entry["upper"] for it in items):
                items.append(entry)

    init_fn = getattr(api, "get_all_init_v2", None)
    if callable(init_fn):
        ok_init, init_data, err_init = _call_with_timeout(init_fn, 10.0)
        if ok_init and err_init is None and isinstance(init_data, dict):
            for market_key, target_map in (("turbo", turbo_map), ("binary", binary_map)):
                actives = (init_data.get(market_key) or {}).get("actives")
                if isinstance(actives, dict):
                    for aid_key, info in actives.items():
                        if not isinstance(info, dict):
                            continue
                        aid = _safe_int(info.get("id", aid_key), 0)
                        raw_nm = str(info.get("name") or info.get("ticker") or "").strip()
                        enabled = bool(info.get("enabled", False))
                        suspended = bool(info.get("is_suspended", False))
                        sched_ok = _is_schedule_open(info.get("schedule"), now_ts)
                        _add_entry(target_map, raw_nm, aid, enabled and (not suspended) and sched_ok)

    for m_map in (turbo_map, binary_map):
        for key, items in m_map.items():
            items.sort(key=lambda it: (0 if it["open"] else 1, 0 if it["upper"].endswith("-OP") else 1))

    if turbo_map or binary_map:
        new_cache = {
            "updated_at": now_ts,
            "turbo": turbo_map,
            "binary": binary_map,
            "digital": {},
        }
        with state_lock:
            state["open_instruments_cache"] = new_cache
            # Se algum ativo voltou a ficar aberto em Turbo, libera eventual cooldown antigo de binary
            cooldowns = state.get("market_cooldowns")
            if isinstance(cooldowns, dict):
                for base_k, entries in turbo_map.items():
                    if any(bool(e.get("open")) for e in entries):
                        cooldowns.pop((_strip_op_suffix(base_k), "binary"), None)
        return new_cache

    with state_lock:
        return state.get("open_instruments_cache") or {}


def _get_cached_binary_open_status(iq_symbol: str, expiration_min: int) -> tuple[Optional[bool], str]:
    """
    Consulta o cache `init_v2` respeitando estritamente o bucket da expiração:
    - Expiração <= 5m: verifica `turbo` primeiro (não aceita `binary` 15m+ como substituto!).
    - Expiração > 5m: verifica `binary` primeiro.
    Retorna `(True, "")`, `(False, motivo)` ou `(None, "")` se desconhecido.
    """
    with state_lock:
        cache = state.get("open_instruments_cache") or {}

    updated_at = float(cache.get("updated_at") or 0.0)
    if updated_at <= 0 or (time.time() - updated_at) > (OPEN_CACHE_TTL_SEC * 2.0):
        return None, ""

    upper_sym = str(iq_symbol or "").strip().upper()
    base_sym = _strip_op_suffix(upper_sym)
    primary_bucket = "turbo" if expiration_min <= 5 else "binary"
    secondary_bucket = "binary" if primary_bucket == "turbo" else "turbo"

    # 1. Verifica estritamente o bucket compatível com a expiração
    primary_entries: list[dict[str, Any]] = []
    bucket_p = cache.get(primary_bucket) or {}
    for lookup in (upper_sym, base_sym):
        entries = bucket_p.get(lookup) or []
        if entries:
            primary_entries.extend(entries)

    if primary_entries:
        if any(bool(it.get("open")) for it in primary_entries):
            return True, ""
        label = "Turbo (1m-5m)" if primary_bucket == "turbo" else "Binárias (>5m)"
        return False, f"{base_sym}: suspenso/fechado em {label} neste horário"

    # 2. Só olha o bucket secundário se o ativo nem existir no bucket primário
    secondary_entries: list[dict[str, Any]] = []
    bucket_s = cache.get(secondary_bucket) or {}
    for lookup in (upper_sym, base_sym):
        entries = bucket_s.get(lookup) or []
        if entries:
            secondary_entries.extend(entries)

    if secondary_entries:
        if any(bool(it.get("open")) for it in secondary_entries):
            return True, ""
        return False, f"{base_sym}: suspenso/fechado em Binárias/Turbo neste horário"

    return None, ""


def _resolve_binary_candidates(
    api: Any, iq_symbol: str, expiration_min: int
) -> list[str]:
    """
    Resolução instantânea (100% em memória) dos símbolos candidatos em Binária/Turbo do
    MESMO mercado (nunca cruza OTC <-> Normal), priorizando o bucket exato da expiração.
    """
    with state_lock:
        cache = state.get("open_instruments_cache") or {}

    upper_sym = str(iq_symbol or "").strip().upper()
    base_sym = _strip_op_suffix(upper_sym)
    is_otc = base_sym.endswith("-OTC")

    primary_bucket = "turbo" if expiration_min <= 5 else "binary"
    secondary_bucket = "binary" if primary_bucket == "turbo" else "turbo"

    candidates: list[str] = []
    seen_ids: set[int] = set()
    seen_syms: set[str] = set()

    def _add_candidate(sym_key: str, active_id: int = 0) -> None:
        if not sym_key:
            return
        key_upper = sym_key.upper()
        if active_id > 0:
            if active_id in seen_ids:
                return
            seen_ids.add(active_id)
            _register_opcode_symbol(sym_key, active_id)
        if key_upper not in seen_syms:
            seen_syms.add(key_upper)
            candidates.append(sym_key)

    # 1. Entradas ABERTAS no bucket primário; só usa secundário se primário não tiver entradas abertas
    buckets_to_scan = [primary_bucket]
    if not any(
        bool(e.get("open"))
        for lookup in (upper_sym, base_sym)
        for e in (cache.get(primary_bucket) or {}).get(lookup) or []
    ):
        buckets_to_scan.append(secondary_bucket)

    for bucket_name in buckets_to_scan:
        bucket = cache.get(bucket_name) or {}
        for lookup in (upper_sym, base_sym):
            for entry in bucket.get(lookup) or []:
                if not entry.get("open"):
                    continue
                entry_sym = str(entry["symbol"])
                entry_aid = int(entry.get("active_id") or 0)
                existing_base_aid = 0
                if iq_constants is not None and isinstance(getattr(iq_constants, "ACTIVES", None), dict):
                    existing_base_aid = _safe_int(iq_constants.ACTIVES.get(entry_sym), 0)
                if entry_aid > 0 and existing_base_aid > 0 and existing_base_aid != entry_aid:
                    alias_sym = f"{base_sym}-opt" if is_otc else f"{base_sym}-op"
                    _add_candidate(alias_sym, entry_aid)
                else:
                    _add_candidate(entry_sym, entry_aid)

    # 2. Variante `<PAR>-op` da tabela ACTIVES
    op_key = _find_actives_key_case_insensitive(f"{base_sym}-OP")
    if op_key:
        _add_candidate(op_key)

    # 3. Símbolo original informado
    _add_candidate(iq_symbol)

    return candidates[:2]


def _resolve_digital_candidates(api: Any, iq_symbol: str) -> list[tuple[str, int]]:
    """
    Resolução instantânea (100% em memória) dos candidatos `(symbol, active_id)` em Digital
    do MESMO mercado (nunca cruza OTC <-> Normal).
    """
    upper_sym = str(iq_symbol or "").strip().upper()
    base_sym = _strip_op_suffix(upper_sym)

    actives_dict = (
        getattr(iq_constants, "ACTIVES", None) if iq_constants is not None else None
    )

    candidates: list[tuple[str, int]] = []
    seen_syms: set[str] = set()

    def _lookup_aid(sym_key: str) -> int:
        if not isinstance(actives_dict, dict):
            return 0
        direct = _safe_int(actives_dict.get(sym_key), 0)
        if direct > 0:
            return direct
        matched = _find_actives_key_case_insensitive(sym_key.upper())
        return _safe_int(actives_dict.get(matched), 0) if matched else 0

    def _add_dig(sym_key: str, active_id: int = 0) -> None:
        if not sym_key:
            return
        resolved_aid = int(active_id) if active_id > 0 else _lookup_aid(sym_key)
        key_up = sym_key.upper()
        if key_up not in seen_syms:
            seen_syms.add(key_up)
            candidates.append((sym_key, resolved_aid))

    matched_base = _find_actives_key_case_insensitive(base_sym) or base_sym
    _add_dig(matched_base)
    if upper_sym != base_sym:
        _add_dig(iq_symbol)

    return candidates[:2]


def _try_buy_binary(
    api: Any, iq_symbol: str, amount: float, action: str, expiration_min: int
) -> tuple[bool, Optional[str], bool, str]:
    """
    Tenta abrir ordem Binária/Turbo com proteção contra cooldown, ID duplicado e timeout curto.
    Retorna `(ok, order_id, timed_out, error_message)`.
    REGRA DE SEGURANÇA: se ocorrer timeout após envio à corretora, NÃO tenta fallback
    para evitar ordens duplicadas.
    """
    if not hasattr(api, "buy"):
        return False, None, False, "Método binary buy indisponível na biblioteca."

    in_cd, cd_reason = _get_market_cooldown(iq_symbol, "binary")
    if in_cd:
        return False, None, False, cd_reason

    is_open_cached, closed_reason = _get_cached_binary_open_status(iq_symbol, expiration_min)
    if is_open_cached is False:
        _set_market_cooldown(iq_symbol, "binary", closed_reason, duration_sec=90.0)
        return False, None, False, closed_reason

    candidates = _resolve_binary_candidates(api, iq_symbol, expiration_min)
    errors: list[str] = []
    inner_api = getattr(api, "api", None)

    for cand_sym in candidates:
        prev_buy_oid = getattr(inner_api, "buy_order_id", None) if inner_api is not None else None
        completed, res, exc = _call_with_timeout(
            lambda sym=cand_sym: api.buy(amount, sym, action, expiration_min),
            ORDER_ATTEMPT_TIMEOUT_SEC,
        )
        if not completed:
            inner_oid = getattr(inner_api, "buy_order_id", None) if inner_api is not None else None
            if _is_valid_order_id(inner_oid) and str(inner_oid) != str(prev_buy_oid):
                return True, str(inner_oid), False, ""
            return (
                False,
                None,
                True,
                f"{cand_sym}: corretora demorou >{ORDER_ATTEMPT_TIMEOUT_SEC:.0f}s para confirmar (reenvio bloqueado)",
            )
        if exc is not None:
            if isinstance(exc, KeyError):
                errors.append(f"{cand_sym}: opcode ausente")
            else:
                errors.append(f"{cand_sym}: {exc}")
            continue

        if isinstance(res, tuple) and len(res) >= 2:
            ok_buy, oid = res[0], res[1]
            if ok_buy and _is_valid_order_id(oid):
                _clear_market_cooldown(iq_symbol, "binary")
                return True, str(oid), False, ""
            errors.append(f"{cand_sym}: {oid or 'recusada'}")
        elif _is_valid_order_id(res):
            _clear_market_cooldown(iq_symbol, "binary")
            return True, str(res), False, ""
        else:
            errors.append(f"{cand_sym}: resposta inválida ({res})")

    err_joined = "; ".join(errors) if errors else "Ordem binária recusada pela corretora."
    if _is_unavailable_error_text(err_joined):
        _set_market_cooldown(iq_symbol, "binary", err_joined)
    return False, None, False, err_joined


def _build_digital_spot_instrument_id_utc(
    active_id: int, action: str, expiration_min: int, server_ts: Optional[float] = None
) -> Optional[str]:
    """Monta `do{active_id}A{YYYYMMDD}D{HHMM}00T{duration}M{C|P}SPT` estritamente em UTC."""
    if active_id <= 0 or expiration_min not in (1, 5, 15):
        return None
    side_char = "C" if action == "call" else ("P" if action == "put" else "")
    if not side_char:
        return None
    now_sec = int(server_ts if (server_ts is not None and server_ts > 0) else time.time())
    slot_sec = expiration_min * 60
    next_slot = ((now_sec // slot_sec) + 1) * slot_sec
    exp_ts = next_slot + slot_sec if (next_slot - now_sec) <= 30 else next_slot
    dt_utc = datetime.fromtimestamp(exp_ts, tz=timezone.utc)
    return (
        f"do{int(active_id)}A{dt_utc.strftime('%Y%m%d')}"
        f"D{dt_utc.strftime('%H%M')}00T{expiration_min}M{side_char}SPT"
    )


def _try_buy_digital_spot_utc(
    api: Any, active_id: int, amount: float, action: str, expiration_min: int
) -> tuple[bool, Optional[str], bool, str]:
    """Fallback Digital Spot v2 em UTC puro (usado apenas se `strike_list` não existir na API)."""
    inner_api = getattr(api, "api", None)
    place_v2 = getattr(inner_api, "place_digital_option_v2", None) if inner_api is not None else None
    if not callable(place_v2) or active_id <= 0:
        return False, None, False, ""

    server_ts = _get_broker_now_sec(api)
    inst_id = _build_digital_spot_instrument_id_utc(active_id, action, expiration_min, server_ts)
    if not inst_id:
        return False, None, False, f"expiração {expiration_min}m não suportada em Digital"

    def _run_utc_v2() -> tuple[bool, Optional[str], bool, str]:
        inner_api.digital_option_placed_id = None
        place_v2(inst_id, int(active_id), amount)
        deadline = time.time() + DIGITAL_BUY_TIMEOUT_SEC
        while getattr(inner_api, "digital_option_placed_id", None) is None:
            if time.time() >= deadline:
                return False, None, True, f"tempo limite ({DIGITAL_BUY_TIMEOUT_SEC:.1f}s)"
            time.sleep(0.05)
        placed = getattr(inner_api, "digital_option_placed_id", None)
        if _is_valid_order_id(placed):
            return True, str(placed), False, ""
        if isinstance(placed, dict):
            msg = placed.get("message") or placed.get("msg") or str(placed)
            return False, None, False, str(msg)
        return False, None, False, str(placed or "recusada")

    completed, val, exc = _call_with_timeout(_run_utc_v2, DIGITAL_BUY_TIMEOUT_SEC + 0.5)
    if not completed:
        return False, None, True, f"tempo limite ({DIGITAL_BUY_TIMEOUT_SEC:.1f}s)"
    if exc is not None:
        return False, None, False, str(exc)
    if isinstance(val, tuple) and len(val) == 4:
        return val
    return False, None, False, "falha ao abrir digital UTC"


def _unsubscribe_strike_async(api: Any, cand_sym: str, expiration_min: int) -> None:
    """Cancela inscrição de strike list em background para nunca segurar `iq_action_lock`."""
    if not hasattr(api, "unsubscribe_strike_list"):
        return

    def _worker() -> None:
        try:
            api.unsubscribe_strike_list(cand_sym, expiration_min)
        except Exception:
            pass

    threading.Thread(target=_worker, daemon=True).start()


def _try_buy_digital_via_strike_list(
    api: Any, cand_sym: str, amount: float, action: str, expiration_min: int
) -> tuple[bool, Optional[str], bool, str, bool]:
    """
    Executa Digital via strike list com timeouts curtos e independentes em cada etapa:
    1. `subscribe_strike_list` com teto rígido de 1.5s (na `iqoptionapi==7.1.1`, ativos sem
       Digital como certas criptos fazem `subscribe_strike_list` travar indefinidamente!).
    2. Leitura do strike list ao vivo por até 1.2s (somente leitura).
    3. Envio da ordem com `place_digital_option` + loop limitado de 3.5s (evita spin-loop
       infinito de 100% CPU do `api.buy_digital` quando a corretora ignora ordem em ativo fechado).
    Retorna `(ok, order_id, timed_out, error_message, strike_available)`.
    """
    if not (
        hasattr(api, "subscribe_strike_list")
        and hasattr(api, "get_realtime_strike_list")
        and hasattr(api, "buy_digital")
    ):
        return False, None, False, "", False

    if expiration_min not in (1, 5, 15):
        return False, None, False, f"Digital só suporta expiração 1m/5m/15m (solicitado {expiration_min}m)", True

    # Etapa 1: inscrição com timeout rígido (nenhuma ordem foi enviada se expirar aqui)
    ok_sub, _, err_sub = _call_with_timeout(
        lambda: api.subscribe_strike_list(cand_sym, expiration_min),
        STRIKE_SUBSCRIBE_TIMEOUT_SEC,
    )
    if not ok_sub:
        _unsubscribe_strike_async(api, cand_sym, expiration_min)
        return (
            False,
            None,
            False,
            f"ativo sem strike list em Digital ({expiration_min}m)",
            True,
        )
    if err_sub is not None:
        _unsubscribe_strike_async(api, cand_sym, expiration_min)
        return False, None, False, str(err_sub), True

    try:
        # Etapa 2: leitura do strike list ao vivo (somente leitura, máx 1.2s)
        strike_data: Any = None
        deadline = time.time() + STRIKE_LIST_WAIT_SEC
        while time.time() < deadline:
            ok_rl, rl_val, err_rl = _call_with_timeout(
                lambda: api.get_realtime_strike_list(cand_sym, expiration_min), 0.4
            )
            if ok_rl and err_rl is None and isinstance(rl_val, dict) and len(rl_val) > 0:
                strike_data = rl_val
                break
            time.sleep(0.10)

        if not isinstance(strike_data, dict) or not strike_data:
            return (
                False,
                None,
                False,
                f"ativo fechado/indisponível em Digital ({expiration_min}m)",
                True,
            )

        spot_inst: Optional[str] = None
        valid_entries: list[tuple[float, str]] = []
        for strike_key, sides in strike_data.items():
            if not isinstance(sides, dict):
                continue
            inst_id = sides.get(action) or sides.get(action.upper())
            if isinstance(inst_id, str) and inst_id.strip():
                clean_inst = inst_id.strip()
                if str(strike_key).strip().upper() == "SPT" or clean_inst.upper().endswith("SPT"):
                    spot_inst = clean_inst
                valid_entries.append((_safe_float(strike_key, 0.0), clean_inst))

        if spot_inst:
            chosen_inst = spot_inst
        elif valid_entries:
            valid_entries.sort(key=lambda pair: pair[0])
            chosen_inst = valid_entries[len(valid_entries) // 2][1]
        else:
            return False, None, False, "nenhum instrument_id disponível no strike list", True

        # Etapa 3: envio controlado (sem spin-loop infinito de CPU da `iqoptionapi`)
        inner_api = getattr(api, "api", None)
        place_fn = getattr(inner_api, "place_digital_option", None) if inner_api is not None else None
        if callable(place_fn):
            def _run_place_digital() -> tuple[bool, Optional[str], bool, str, bool]:
                inner_api.digital_option_placed_id = None
                place_fn(chosen_inst, amount)
                buy_deadline = time.time() + DIGITAL_BUY_TIMEOUT_SEC
                while getattr(inner_api, "digital_option_placed_id", None) is None:
                    if time.time() >= buy_deadline:
                        return (
                            False,
                            None,
                            True,
                            f"corretora demorou >{DIGITAL_BUY_TIMEOUT_SEC:.1f}s em Digital (reenvio bloqueado)",
                            True,
                        )
                    time.sleep(0.05)
                placed = getattr(inner_api, "digital_option_placed_id", None)
                if _is_valid_order_id(placed):
                    return True, str(placed), False, "", True
                if isinstance(placed, dict):
                    msg = placed.get("message") or placed.get("msg") or str(placed)
                    return False, None, False, str(msg), True
                return False, None, False, str(placed or "recusada em Digital"), True

            ok_p, val_p, err_p = _call_with_timeout(_run_place_digital, DIGITAL_BUY_TIMEOUT_SEC + 0.4)
            if not ok_p:
                return (
                    False,
                    None,
                    True,
                    f"corretora demorou >{DIGITAL_BUY_TIMEOUT_SEC:.1f}s em Digital (reenvio bloqueado)",
                    True,
                )
            if err_p is not None:
                return False, None, False, str(err_p), True
            if isinstance(val_p, tuple) and len(val_p) == 5:
                return val_p
            return False, None, False, "falha ao enviar ordem Digital", True

        # Fallback caso a biblioteca não exponha `place_digital_option` diretamente
        ok_bd, res_bd, err_bd = _call_with_timeout(
            lambda: api.buy_digital(amount, chosen_inst),
            DIGITAL_BUY_TIMEOUT_SEC,
        )
        if not ok_bd:
            return (
                False,
                None,
                True,
                f"corretora demorou >{DIGITAL_BUY_TIMEOUT_SEC:.1f}s em Digital (reenvio bloqueado)",
                True,
            )
        if err_bd is not None:
            return False, None, False, str(err_bd), True
        if isinstance(res_bd, tuple) and len(res_bd) >= 2:
            ok_buy, oid = res_bd[0], res_bd[1]
            if ok_buy and _is_valid_order_id(oid):
                return True, str(oid), False, "", True
            return False, None, False, str(oid or "recusada no strike list"), True
        if _is_valid_order_id(res_bd):
            return True, str(res_bd), False, "", True
        return False, None, False, f"resposta inválida ({res_bd})", True
    finally:
        _unsubscribe_strike_async(api, cand_sym, expiration_min)


def _try_buy_digital(
    api: Any, iq_symbol: str, amount: float, action: str, expiration_min: int
) -> tuple[bool, Optional[str], bool, str]:
    """
    Executa Digital com cooldown automático para ativos fechados/sem strike list,
    eliminando travamentos repetidos na fila de ordens.
    """
    in_cd, cd_reason = _get_market_cooldown(iq_symbol, "digital")
    if in_cd:
        return False, None, False, cd_reason

    candidates = _resolve_digital_candidates(api, iq_symbol)
    errors: list[str] = []

    for cand_sym, cand_aid in candidates:
        ok_sl, oid_sl, to_sl, err_sl, sl_supported = _try_buy_digital_via_strike_list(
            api, cand_sym, amount, action, expiration_min
        )
        if ok_sl and oid_sl is not None:
            _clear_market_cooldown(iq_symbol, "digital")
            return True, oid_sl, False, ""
        if to_sl:
            _set_market_cooldown(iq_symbol, "digital", f"{cand_sym}: {err_sl}", duration_sec=120.0)
            return False, None, True, f"{cand_sym} strike: {err_sl}"
        if sl_supported:
            errors.append(f"{cand_sym}: {err_sl}")
            continue

        if cand_aid > 0:
            ok_utc, oid_utc, to_utc, err_utc = _try_buy_digital_spot_utc(
                api, cand_aid, amount, action, expiration_min
            )
            if ok_utc and oid_utc is not None:
                _clear_market_cooldown(iq_symbol, "digital")
                return True, oid_utc, False, ""
            if to_utc:
                _set_market_cooldown(iq_symbol, "digital", f"{cand_sym}: {err_utc}", duration_sec=120.0)
                return (
                    False,
                    None,
                    True,
                    f"{cand_sym} utc-v2: corretora demorou >{DIGITAL_BUY_TIMEOUT_SEC:.1f}s (reenvio bloqueado)",
                )
            if err_utc:
                errors.append(f"{cand_sym} utc-v2: {err_utc}")

    err_joined = "; ".join(errors) if errors else "Digital indisponível para este ativo."
    if _is_unavailable_error_text(err_joined):
        _set_market_cooldown(iq_symbol, "digital", err_joined)
    return False, None, False, err_joined


def execute_iq_order(
    api: Any,
    iq_symbol: str,
    amount: float,
    direction: str,
    expiration_min: int,
    market_type: str = "binary",
    account_mode: str = "PRACTICE",
) -> tuple[bool, Optional[str], str, str]:
    """
    Executa ordem na IQ Option com direção em minúsculo ("call" / "put") e fallback seguro
    entre Binary/Turbo e Digital APENAS quando a corretora recusa explicitamente (nunca após timeout).
    Retorna `(ok, order_id, executed_market_type, error_message)`.
    """
    action = str(direction or "").strip().lower()
    if action not in ("call", "put"):
        return False, None, market_type, f"Direção inválida: {direction}"

    preferred = "digital" if str(market_type or "").strip().lower() == "digital" else "binary"
    fallback = "binary" if preferred == "digital" else "digital"

    # Saída instantânea (0ms) se ambos os mercados estiverem em cooldown para este ativo
    cd1, reason1 = _get_market_cooldown(iq_symbol, preferred)
    cd2, reason2 = _get_market_cooldown(iq_symbol, fallback)
    if cd1 and cd2:
        return (
            False,
            None,
            preferred,
            f"{preferred.upper()}: {reason1} | fallback {fallback.upper()}: {reason2}",
        )

    ready, conn_err = _ensure_iq_session_ready(api, account_mode)
    if not ready:
        return False, None, market_type, conn_err

    safe_amount = max(1.0, round(_safe_float(amount, 2.0), 2))
    safe_exp = max(1, _safe_int(expiration_min, 1))

    first_fn = _try_buy_digital if preferred == "digital" else _try_buy_binary
    second_fn = _try_buy_binary if preferred == "digital" else _try_buy_digital

    ok1, oid1, to1, err1 = first_fn(api, iq_symbol, safe_amount, action, safe_exp)
    if ok1 and oid1 is not None:
        return True, oid1, preferred, ""
    if to1:
        return False, None, preferred, f"{preferred.upper()}: {err1}"

    ok2, oid2, to2, err2 = second_fn(api, iq_symbol, safe_amount, action, safe_exp)
    if ok2 and oid2 is not None:
        return True, oid2, fallback, ""

    return False, None, preferred, f"{preferred.upper()}: {err1} | fallback {fallback.upper()}: {err2}"


def _stop_current_monitor_thread(join_timeout: float = 3.0) -> None:
    global monitor_thread
    stop_event.set()
    t = monitor_thread
    if t is not None and t.is_alive() and t is not threading.current_thread():
        t.join(timeout=join_timeout)
    monitor_thread = None


def monitor_loop(run_event: threading.Event, expected_session_id: str) -> None:
    """
    Thread daemon de monitoramento multi-ativo (até 10 ativos):
    1. Busca `INITIAL_CANDLES = 350` velas históricas por ativo válido (com timeout).
    2. Abre `start_candles_stream(asset, tf, 30)` com pausa de `0.15s` entre ativos.
    3. Atualiza todos os ativos abertos a cada `0.5s` via `get_realtime_candles(asset, tf)`.
    4. Auto-recupera streams que pararem de receber ticks após quedas rápidas de rede.
    5. Renova periodicamente `open_instruments_cache` em background (sem travar o loop).
    """
    with state_lock:
        api = state["api"]
        assets_list = list(state["assets"])
        tf = int(state["timeframe"] or 60)

    if api is None or not assets_list:
        return

    opened_streams: list[tuple[str, str]] = []
    last_balance_sync = time.time()
    last_bar_sig: dict[str, tuple[int, float, float, float]] = {}
    last_recovery_ts: dict[str, float] = {}

    _trigger_open_cache_refresh_async(api, expected_session_id, force=False)

    try:
        # 1. Inicialização de histórico (350 velas) + abertura de stream com timeout
        for asset_name in assets_list:
            if run_event.is_set():
                break

            iq_symbol, known_opcode = resolve_opcode_symbol(asset_name)
            if not known_opcode:
                with state_lock:
                    if state["session_id"] == expected_session_id:
                        state["asset_errors"][asset_name] = (
                            f"Ativo {asset_name} não encontrado na tabela de opcodes da IQ Option."
                        )
                continue

            ok_hist, raw_candles, exc_hist = _call_with_timeout(
                lambda s=iq_symbol: api.get_candles(s, tf, INITIAL_CANDLES, time.time()),
                8.0,
            )
            if not ok_hist or exc_hist is not None:
                err_txt = str(exc_hist) if exc_hist is not None else "tempo limite ao buscar histórico"
                with state_lock:
                    if state["session_id"] == expected_session_id:
                        state["asset_errors"][asset_name] = (
                            f"Falha ao buscar velas de {asset_name}: {err_txt}"
                        )
                continue

            merged = merge_candle_buffers([], list(raw_candles or []), tf, INITIAL_CANDLES)
            if not merged:
                with state_lock:
                    if state["session_id"] == expected_session_id:
                        state["asset_errors"][asset_name] = (
                            f"Nenhuma vela retornada para {asset_name} (mercado fechado ou indisponível)."
                        )
                continue

            now_sec = int(_get_broker_now_sec(api))
            max_stale_lag = max(300, tf * 4)
            is_stale_closed = (now_sec - int(merged[-1]["to"])) > max_stale_lag

            with state_lock:
                if state["session_id"] == expected_session_id:
                    state["candles_buffer"][asset_name] = merged
                    state["last_candle_by_asset"][asset_name] = merged[-1]
                    if is_stale_closed:
                        state["asset_errors"][asset_name] = (
                            f"Mercado fechado para {asset_name} (última vela sem pregão ativo)."
                        )
                    else:
                        state["asset_errors"].pop(asset_name, None)

            if is_stale_closed:
                continue

            ok_st, _, exc_st = _call_with_timeout(
                lambda s=iq_symbol: api.start_candles_stream(s, tf, 30),
                4.0,
            )
            if not ok_st or exc_st is not None:
                err_txt = str(exc_st) if exc_st is not None else "tempo limite ao iniciar stream"
                with state_lock:
                    if state["session_id"] == expected_session_id:
                        state["asset_errors"][asset_name] = (
                            f"Falha ao iniciar stream de {asset_name}: {err_txt}"
                        )
                continue

            opened_streams.append((asset_name, iq_symbol))
            last_bar_sig[asset_name] = (
                int(merged[-1]["to"]),
                float(merged[-1]["close"]),
                float(merged[-1]["volume"]),
                time.time(),
            )

            if run_event.wait(STREAM_INIT_DELAY_SEC):
                break

        # 2. Loop contínuo a cada 0.5s lendo `get_realtime_candles`
        while not run_event.is_set():
            cycle_start = time.time()

            with state_lock:
                if (
                    not state["connected"]
                    or not state["monitoring"]
                    or state["api"] is None
                    or state["session_id"] != expected_session_id
                ):
                    break
                strategy_name = str(state["strategy"] or "score_pro_v5")
                auto_trade = bool(state["auto_trade"])
                market_type = str(state["market_type"] or "binary")
                amount = float(state["amount"] or 2.0)
                expiration_min = int(state["expiration"] or 1)
                account_mode = str(state["mode"] or "PRACTICE")
                tg_token = str(state["telegram_token"] or "")
                tg_chat = str(state["telegram_chat_id"] or "")

            now_broker_cycle = _get_broker_now_sec(api)

            for asset_name, iq_symbol in opened_streams:
                if run_event.is_set():
                    break

                try:
                    rt_raw = api.get_realtime_candles(iq_symbol, tf)
                    rt_items = list(rt_raw.values()) if isinstance(rt_raw, dict) else []
                except Exception as exc:
                    with state_lock:
                        if state["session_id"] == expected_session_id:
                            state["asset_errors"][asset_name] = (
                                f"Erro de leitura em tempo real ({asset_name}): {exc}"
                            )
                    continue

                updated_buf: list[dict[str, Any]] = []
                last_sig_to = 0
                if rt_items:
                    with state_lock:
                        if state["session_id"] != expected_session_id:
                            break
                        prev_buf = list(state["candles_buffer"].get(asset_name) or [])
                        updated_buf = merge_candle_buffers(prev_buf, rt_items, tf, INITIAL_CANDLES)
                        if updated_buf:
                            state["candles_buffer"][asset_name] = updated_buf
                            state["last_candle_by_asset"][asset_name] = updated_buf[-1]
                            state["asset_errors"].pop(asset_name, None)
                        last_sig_to = int(state["last_signal_bar"].get(asset_name) or 0)

                # Detecção e auto-recuperação de stream congelado (pós-queda de rede móvel)
                now_local = time.time()
                if updated_buf:
                    latest_b = updated_buf[-1]
                    sig_now = (int(latest_b["to"]), float(latest_b["close"]), float(latest_b["volume"]))
                    prev_sig = last_bar_sig.get(asset_name)
                    if prev_sig is None or sig_now != prev_sig[:3]:
                        last_bar_sig[asset_name] = (sig_now[0], sig_now[1], sig_now[2], now_local)
                    else:
                        stale_age = now_local - prev_sig[3]
                        bar_lag = now_broker_cycle - int(latest_b["to"])
                        last_rec = last_recovery_ts.get(asset_name, 0.0)
                        if (
                            (stale_age >= max(STREAM_STALE_SEC, tf * 0.85) or bar_lag >= 12.0)
                            and (now_local - last_rec) >= STREAM_RECOVERY_COOLDOWN_SEC
                        ):
                            last_recovery_ts[asset_name] = now_local
                            ok_rf, fresh_raw, err_rf = _call_with_timeout(
                                lambda s=iq_symbol: api.get_candles(s, tf, 8, time.time()),
                                3.0,
                            )
                            if ok_rf and err_rf is None and isinstance(fresh_raw, list) and fresh_raw:
                                with state_lock:
                                    if state["session_id"] == expected_session_id:
                                        cur_b = list(state["candles_buffer"].get(asset_name) or [])
                                        updated_buf = merge_candle_buffers(cur_b, fresh_raw, tf, INITIAL_CANDLES)
                                        if updated_buf:
                                            state["candles_buffer"][asset_name] = updated_buf
                                            state["last_candle_by_asset"][asset_name] = updated_buf[-1]
                                            lb = updated_buf[-1]
                                            last_bar_sig[asset_name] = (
                                                int(lb["to"]),
                                                float(lb["close"]),
                                                float(lb["volume"]),
                                                time.time(),
                                            )
                            _call_with_timeout(
                                lambda s=iq_symbol: api.start_candles_stream(s, tf, 30),
                                2.0,
                            )

                if not updated_buf:
                    continue

                # Estratégias avaliadas no frontend disparam EXCLUSIVAMENTE via POST /api/trade/execute
                if strategy_name in (
                    "quadcode_script",
                    "js_script",
                    "sma100_macd_rsi",
                    "consecutive_candles",
                    "client_script",
                ):
                    continue

                # Avaliação server-side estritamente em VELAS FECHADAS (com trava de atraso)
                now_broker = _get_broker_now_sec(api)
                closed_buf = [b for b in updated_buf if int(b["to"]) <= int(now_broker)]
                if not closed_buf:
                    continue

                last_closed = closed_buf[-1]
                bar_to = int(last_closed["to"])
                max_delay = _max_entry_delay_for_tf(tf)

                if bar_to > last_sig_to and (now_broker - bar_to) <= max_delay:
                    if strategy_name == "consecutive_3":
                        direction = evaluate_consecutive_3(closed_buf, 3)
                        strat_label = "Velas Consecutivas (3x)"
                    else:
                        direction = evaluate_score_pro_v5(closed_buf)
                        strat_label = "Score Pro V5"

                    if direction in ("CALL", "PUT"):
                        dedupe_key = (asset_name, tf, bar_to, direction)
                        with state_lock:
                            if state["session_id"] != expected_session_id or not state["monitoring"]:
                                break
                            if (
                                int(state["last_signal_bar"].get(asset_name) or 0) >= bar_to
                                or dedupe_key in state["executed_trade_keys"]
                            ):
                                continue
                            state["last_signal_bar"][asset_name] = bar_to
                            state["executed_trade_keys"].add(dedupe_key)
                            risk_hit = _check_risk_limit_locked() if auto_trade else None

                        if risk_hit:
                            with state_lock:
                                state["monitoring"] = False
                                state["stop_reason"] = risk_hit
                                state["last_error"] = risk_hit
                            run_event.set()
                            break

                        order_id: Optional[str] = None
                        order_executed = False
                        executed_market = market_type
                        order_error = ""
                        exec_ts = _get_broker_now_sec(api)
                        target_exp_ts = bar_to + max(60, expiration_min * 60)

                        if auto_trade:
                            cd_b, r_b = _get_market_cooldown(iq_symbol, "binary")
                            cd_d, r_d = _get_market_cooldown(iq_symbol, "digital")
                            if cd_b and cd_d:
                                order_error = f"BINARY: {r_b} | DIGITAL: {r_d}"
                            else:
                                lock_acquired = iq_action_lock.acquire(timeout=ORDER_LOCK_TIMEOUT_SEC)
                                if lock_acquired:
                                    try:
                                        now_after_lock = _get_broker_now_sec(api)
                                        lag_after_lock = now_after_lock - bar_to
                                        if lag_after_lock > max_delay:
                                            order_error = (
                                                f"Sinal atrasado (+{lag_after_lock:.1f}s > {max_delay:.0f}s) "
                                                "após fila; ordem bloqueada para evitar slippage."
                                            )
                                        else:
                                            exec_ts = now_after_lock
                                            ok_buy, oid, used_mkt, buy_err = execute_iq_order(
                                                api,
                                                iq_symbol,
                                                amount,
                                                direction,
                                                expiration_min,
                                                market_type,
                                                account_mode,
                                            )
                                            if ok_buy and oid is not None:
                                                order_id = oid
                                                order_executed = True
                                                executed_market = used_mkt
                                                target_exp_ts = _compute_iq_expiration_ts(
                                                    exec_ts, expiration_min, executed_market
                                                )
                                            else:
                                                order_error = buy_err or "Corretora recusou a abertura da ordem."
                                                with state_lock:
                                                    state["last_error"] = (
                                                        f"Falha ao executar ordem em {asset_name}: {order_error}"
                                                    )
                                    finally:
                                        iq_action_lock.release()
                                else:
                                    order_error = "Fila de ordens ocupada na corretora (tempo limite de espera)."
                                    with state_lock:
                                        state["last_error"] = (
                                            f"Falha ao executar ordem em {asset_name}: {order_error}"
                                        )

                        tg_sent = False
                        tg_error: Optional[str] = None
                        if tg_token and tg_chat:
                            emoji = "🟢" if direction == "CALL" else "🔴"
                            order_line = (
                                f"Ordem #{html.escape(str(order_id))} ({executed_market.upper()} ${amount:.2f})"
                                if order_executed and order_id
                                else (
                                    f"⚠️ Ordem não aberta: {html.escape(order_error)}"
                                    if auto_trade and order_error
                                    else "Somente Sinal"
                                )
                            )
                            html_msg = (
                                f"<b>{emoji} SINAL {direction} — {html.escape(asset_name)}</b>\n"
                                f"• Timeframe: <code>M{max(1, tf // 60)} ({tf}s)</code> | Exp: <code>{expiration_min}m</code>\n"
                                f"• Preço (vela fechada): <code>{float(last_closed['close']):.5f}</code>\n"
                                f"• Estratégia: {html.escape(strat_label)}\n"
                                f"• Conta: <b>{html.escape(account_mode)}</b> | {order_line}"
                            )
                            tg_sent, tg_err_desc = send_telegram_html(tg_token, tg_chat, html_msg)
                            if not tg_sent:
                                tg_error = tg_err_desc
                        else:
                            tg_error = "Bot Token ou Chat ID do Telegram não configurado."

                        sig_id = str(uuid.uuid4())
                        sig_entry = {
                            "id": sig_id,
                            "timestamp": datetime.now(timezone.utc).isoformat(),
                            "asset": asset_name,
                            "timeframe": tf,
                            "direction": direction,
                            "price": float(last_closed["close"]),
                            "telegram_sent": tg_sent,
                            "telegram_error": tg_error,
                            "order_id": order_id,
                            "order_executed": order_executed,
                            "order_error": order_error or None,
                            "amount": amount if order_executed else None,
                            "result": "PENDING",
                            "source": strat_label,
                            "account_mode": account_mode,
                            "market_type": executed_market if order_executed else None,
                            "expiration": expiration_min,
                            "entry_candle_to": bar_to,
                            "expiration_ts": target_exp_ts,
                            "trigger_seconds_left": 0,
                        }

                        with state_lock:
                            if state["session_id"] == expected_session_id:
                                state["signals"].insert(0, sig_entry)
                                state["signals"] = state["signals"][:MAX_SIGNALS]

                        order_failed = bool(auto_trade and not order_executed)
                        threading.Thread(
                            target=_resolve_signal_outcome_daemon,
                            args=(
                                expected_session_id,
                                sig_id,
                                asset_name,
                                direction,
                                float(last_closed["close"]),
                                order_id,
                                executed_market,
                                amount,
                                expiration_min,
                                tf,
                                bar_to,
                                target_exp_ts,
                                not order_failed,
                                not order_failed,
                            ),
                            daemon=True,
                        ).start()

            # Renovação periódica e não-bloqueante do cache de ativos abertos
            _trigger_open_cache_refresh_async(api, expected_session_id, force=False)

            # Sincronização periódica de saldo em background (sem bloquear rotas GET)
            if (time.time() - last_balance_sync) >= BALANCE_SYNC_INTERVAL_SEC:
                last_balance_sync = time.time()
                try:
                    ok_bal, latest_bal_raw, err_bal = _call_with_timeout(api.get_balance, 2.5)
                    if ok_bal and err_bal is None and latest_bal_raw is not None:
                        latest_bal = round(float(latest_bal_raw), 2)
                        with state_lock:
                            if state["session_id"] == expected_session_id and state["connected"]:
                                state["balance"] = latest_bal
                except Exception:
                    pass

            elapsed = time.time() - cycle_start
            run_event.wait(max(0.05, MONITOR_INTERVAL_SEC - elapsed))
    finally:
        for _, iq_symbol in opened_streams:
            try:
                api.stop_candles_stream(iq_symbol, tf)
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Helpers de Parsing de Payload JSON
# ---------------------------------------------------------------------------
def _json_body() -> dict[str, Any]:
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def _extract_monitor_assets(body: dict[str, Any]) -> list[str]:
    raw_candidates: Any = None
    for alias in ("assets", "active_assets", "monitored_assets", "monitors", "pairs"):
        val = body.get(alias)
        if isinstance(val, list) and len(val) > 0:
            raw_candidates = val
            break

    extracted: list[str] = []
    seen: set[str] = set()

    if isinstance(raw_candidates, list):
        for item in raw_candidates:
            if isinstance(item, str):
                clean = item.strip().upper()
                if clean and clean not in seen:
                    seen.add(clean)
                    extracted.append(clean)
            elif isinstance(item, dict):
                if item.get("enabled") is False:
                    continue
                sym = str(item.get("asset") or item.get("symbol") or "").strip().upper()
                if sym and sym not in seen:
                    seen.add(sym)
                    extracted.append(sym)
            if len(extracted) >= MAX_ASSETS:
                break

    if not extracted:
        single = str(
            body.get("focused_asset") or body.get("focus_asset") or body.get("asset") or ""
        ).strip().upper()
        if single:
            extracted.append(single)

    return extracted[:MAX_ASSETS]


# ---------------------------------------------------------------------------
# Rotas HTTP (Contrato Completo 1..14)
# ---------------------------------------------------------------------------
@app.route("/", methods=["GET"])
@app.route("/health", methods=["GET"])
def health_check() -> Response:
    return jsonify(
        {
            "ok": True,
            "service": SERVICE_NAME,
            "max_assets": MAX_ASSETS,
        }
    )


@app.route("/api/connect", methods=["POST"])
def api_connect() -> tuple[Response, int] | Response:
    if IQ_Option is None:
        return (
            jsonify(
                {
                    "connected": False,
                    "message": "Biblioteca iqoptionapi==7.1.1 não instalada no ambiente Python.",
                }
            ),
            500,
        )

    body = _json_body()
    email = str(body.get("email") or "").strip()
    password = str(body.get("password") or "")
    two_fa_code = str(body.get("two_fa_code") or "").strip()
    tg_token = str(body.get("telegram_token") or body.get("bot_token") or "").strip()
    tg_chat_id = str(body.get("telegram_chat_id") or body.get("chat_id") or "").strip()

    if not email or not password:
        return (
            jsonify(
                {
                    "connected": False,
                    "message": "Informe o e-mail e a senha da IQ Option.",
                }
            ),
            400,
        )

    _stop_current_monitor_thread()

    with state_lock:
        pending_api = state.get("pending_2fa_api")

    with iq_action_lock:
        try:
            if two_fa_code and pending_api is not None and hasattr(pending_api, "connect_2fa"):
                api = pending_api
                check, reason = api.connect_2fa(two_fa_code)
            else:
                api = IQ_Option(email, password)
                if hasattr(api, "set_max_reconnect"):
                    api.set_max_reconnect(5)
                if two_fa_code:
                    try:
                        check, reason = api.connect(two_fa_code)
                    except TypeError:
                        check, reason = api.connect()
                        if (
                            not check
                            and "2fa" in str(reason or "").lower()
                            and hasattr(api, "connect_2fa")
                        ):
                            check, reason = api.connect_2fa(two_fa_code)
                else:
                    check, reason = api.connect()
        except Exception as exc:
            return (
                jsonify(
                    {
                        "connected": False,
                        "message": f"Erro ao conectar na IQ Option: {exc}",
                    }
                ),
                502,
            )

        if not check:
            reason_str = str(reason or "Falha de autenticação na IQ Option.")
            if "2fa" in reason_str.lower() or "sms" in reason_str.lower():
                with state_lock:
                    state["pending_2fa_api"] = api
                    state["connected"] = False
                    if tg_token:
                        state["telegram_token"] = tg_token
                    if tg_chat_id:
                        state["telegram_chat_id"] = tg_chat_id
                return jsonify(
                    {
                        "connected": False,
                        "requires_2fa": True,
                        "message": "Codigo 2FA enviado por SMS.",
                    }
                )

            with state_lock:
                state["pending_2fa_api"] = None
                state["connected"] = False
                state["api"] = None
            return jsonify({"connected": False, "message": reason_str}), 401

        # Regra de segurança: iniciar SEMPRE na conta PRACTICE
        api.change_balance("PRACTICE")
        try:
            balance_val = round(float(api.get_balance()), 2)
        except Exception:
            balance_val = 0.0

    initial_opcodes = read_actives_opcodes()
    new_session_id = str(uuid.uuid4())

    with timesync_lock:
        timesync_tracker["last_srv_ts"] = 0.0
        timesync_tracker["last_change_local"] = 0.0

    with state_lock:
        state["session_id"] = new_session_id
        state["api"] = api
        state["pending_2fa_api"] = None
        state["connected"] = True
        state["monitoring"] = False
        state["mode"] = "PRACTICE"
        state["balance"] = balance_val
        state["session_pnl"] = 0.0
        state["wins"] = 0
        state["losses"] = 0
        state["ties"] = 0
        state["stop_reason"] = ""
        state["last_error"] = ""
        state["asset_errors"] = {}
        state["candles_buffer"] = {}
        state["last_candle_by_asset"] = {}
        state["last_signal_bar"] = {}
        state["market_cooldowns"] = {}
        state["open_cache_refreshing"] = False
        state["available_assets"] = initial_opcodes
        if tg_token:
            state["telegram_token"] = tg_token
        if tg_chat_id:
            state["telegram_chat_id"] = tg_chat_id

    threading.Thread(
        target=_update_actives_opcode_daemon,
        args=(api, new_session_id),
        daemon=True,
    ).start()

    return jsonify(
        {
            "connected": True,
            "mode": "PRACTICE",
            "balance": balance_val,
            "message": "Conectado em PRACTICE.",
        }
    )


@app.route("/api/disconnect", methods=["POST"])
def api_disconnect() -> Response:
    _stop_current_monitor_thread()

    with state_lock:
        old_api = state["api"]
        state["session_id"] = ""
        state["api"] = None
        state["pending_2fa_api"] = None
        state["connected"] = False
        state["monitoring"] = False
        state["mode"] = "PRACTICE"
        state["assets"] = []
        state["candles_buffer"] = {}
        state["last_candle_by_asset"] = {}
        state["asset_errors"] = {}
        state["last_signal_bar"] = {}
        state["market_cooldowns"] = {}
        state["last_error"] = ""
        state["open_cache_refreshing"] = False

    if old_api is not None:
        try:
            if hasattr(old_api, "close"):
                old_api.close()
        except Exception:
            pass

    return jsonify({"connected": False, "message": "Desconectado."})


@app.route("/api/assets", methods=["GET"])
def api_assets() -> Response:
    with state_lock:
        assets_snapshot = set(state["available_assets"])
        open_cache = state.get("open_instruments_cache") or {}
        for m_key in ("turbo", "binary", "digital"):
            m_map = open_cache.get(m_key)
            if isinstance(m_map, dict):
                for sym_key in m_map.keys():
                    clean = str(sym_key or "").strip().upper()
                    if clean and "OTC" in clean:
                        assets_snapshot.add(clean)
    if not assets_snapshot:
        assets_snapshot.update(read_actives_opcodes())
    assets_snapshot.update(DEFAULT_FALLBACK_ASSETS)
    otc_only = sorted(s for s in assets_snapshot if "OTC" in str(s).upper())
    return jsonify({"assets": otc_only})


@app.route("/api/account/balance", methods=["GET"])
def api_account_balance() -> Response:
    with state_lock:
        payload = {
            "mode": state["mode"],
            "balance": round(float(state["balance"]), 2),
            "session_pnl": round(float(state["session_pnl"]), 2),
            "wins": int(state["wins"]),
            "losses": int(state["losses"]),
        }
    return jsonify(payload)


@app.route("/api/account/mode", methods=["POST"])
def api_account_mode() -> tuple[Response, int] | Response:
    body = _json_body()
    mode = str(body.get("mode") or "").strip().upper()
    if mode not in ("PRACTICE", "REAL"):
        return jsonify({"ok": False, "message": "Modo inválido. Use PRACTICE ou REAL."}), 400

    with state_lock:
        api = state["api"]
        is_connected = bool(state["connected"])

    if not is_connected or api is None:
        return jsonify({"ok": False, "message": "Conecte-se à IQ Option primeiro."}), 401

    with iq_action_lock:
        try:
            api.change_balance(mode)
            bal = round(float(api.get_balance()), 2)
        except Exception as exc:
            return jsonify({"ok": False, "message": f"Falha ao trocar conta: {exc}"}), 502

    with state_lock:
        state["mode"] = mode
        state["balance"] = bal
        state["stop_reason"] = ""
        state["last_error"] = ""

    return jsonify({"ok": True, "mode": mode, "balance": bal})


@app.route("/api/monitor/start", methods=["POST"])
def api_monitor_start() -> tuple[Response, int] | Response:
    global monitor_thread

    with state_lock:
        is_connected = bool(state["connected"] and state["api"] is not None)
        session_id = str(state["session_id"])

    if not is_connected:
        return (
            jsonify({"ok": False, "message": "Conecte-se à IQ Option antes de monitorar."}),
            401,
        )

    body = _json_body()
    active_assets = _extract_monitor_assets(body)
    if not active_assets:
        return (
            jsonify({"ok": False, "message": "Informe pelo menos 1 ativo para monitorar."}),
            400,
        )

    requested_focus = str(
        body.get("focused_asset") or body.get("focus_asset") or body.get("asset") or ""
    ).strip().upper()
    focused_asset = (
        requested_focus if requested_focus in active_assets else active_assets[0]
    )

    timeframe = max(60, _safe_int(body.get("timeframe"), 60))
    raw_strategy = str(body.get("strategy") or "quadcode_script").strip().lower()
    if raw_strategy == "consecutive_3":
        strategy = "consecutive_3"
    elif raw_strategy in (
        "quadcode_script",
        "js_script",
        "sma100_macd_rsi",
        "consecutive_candles",
        "client_script",
    ):
        strategy = raw_strategy
    else:
        strategy = "score_pro_v5"
    auto_trade = bool(body.get("auto_trade", False))
    raw_market = str(body.get("market_type") or "binary").strip().lower()
    market_type = "digital" if raw_market == "digital" else "binary"
    amount = max(1.0, round(_safe_float(body.get("amount"), 2.0), 2))
    expiration = max(1, _safe_int(body.get("expiration"), max(1, timeframe // 60)))
    stop_win = max(0.0, round(_safe_float(body.get("stop_win"), 0.0), 2))
    stop_loss = max(0.0, round(_safe_float(body.get("stop_loss"), 0.0), 2))
    tg_token = str(body.get("telegram_token") or body.get("bot_token") or "").strip()
    tg_chat_id = str(body.get("telegram_chat_id") or body.get("chat_id") or "").strip()

    _stop_current_monitor_thread()

    run_event = threading.Event()
    global stop_event
    stop_event = run_event

    with state_lock:
        same_tf = int(state["timeframe"] or 60) == timeframe
        prev_buffers = dict(state["candles_buffer"]) if same_tf else {}
        prev_last = dict(state["last_candle_by_asset"]) if same_tf else {}

        state["assets"] = active_assets
        state["focused_asset"] = focused_asset
        state["timeframe"] = timeframe
        state["strategy"] = strategy
        state["auto_trade"] = auto_trade
        state["market_type"] = market_type
        state["amount"] = amount
        state["expiration"] = expiration
        state["stop_win"] = stop_win
        state["stop_loss"] = stop_loss
        state["stop_reason"] = ""
        state["last_error"] = ""
        state["asset_errors"] = {}
        state["last_signal_bar"] = {}
        state["executed_trade_keys"] = set()
        state["market_cooldowns"] = {}
        state["candles_buffer"] = {
            a: prev_buffers[a] for a in active_assets if a in prev_buffers
        }
        state["last_candle_by_asset"] = {
            a: prev_last[a] for a in active_assets if a in prev_last
        }
        if tg_token:
            state["telegram_token"] = tg_token
        if tg_chat_id:
            state["telegram_chat_id"] = tg_chat_id
        state["monitoring"] = True

    monitor_thread = threading.Thread(
        target=monitor_loop,
        args=(run_event, session_id),
        daemon=True,
    )
    monitor_thread.start()

    return jsonify(
        {
            "ok": True,
            "asset": focused_asset,
            "assets": active_assets,
            "message": (
                f"Monitoramento iniciado em {len(active_assets)} ativo(s): "
                f"{', '.join(active_assets)}"
            ),
        }
    )


@app.route("/api/monitor/focus", methods=["POST"])
def api_monitor_focus() -> tuple[Response, int] | Response:
    body = _json_body()
    target_asset = str(body.get("asset") or body.get("focused_asset") or "").strip().upper()
    if not target_asset:
        return jsonify({"ok": False, "message": "Informe o ativo para focar."}), 400

    with state_lock:
        state["focused_asset"] = target_asset

    return jsonify({"ok": True, "asset": target_asset})


@app.route("/api/monitor/stop", methods=["POST"])
def api_monitor_stop() -> Response:
    with state_lock:
        state["monitoring"] = False
    _stop_current_monitor_thread()
    return jsonify({"ok": True, "message": "Monitoramento pausado."})


@app.route("/api/status", methods=["GET"])
def api_status() -> Response:
    """Leitura 100% em memória protegida por `state_lock` (nunca bloqueia na IQ Option)."""
    query_asset = (request.args.get("asset") or "").strip().upper()

    with state_lock:
        api = state["api"]
        active_assets = list(state["assets"])
        focused = query_asset or str(state["focused_asset"] or "")
        if not focused and active_assets:
            focused = active_assets[0]

        candles_by_asset: dict[str, list[dict[str, Any]]] = {}
        last_candle_by_asset: dict[str, dict[str, Any]] = {}

        for sym, buf in state["candles_buffer"].items():
            sliced = list(buf[-STATUS_CANDLES:])
            candles_by_asset[sym] = sliced
            if sliced:
                last_candle_by_asset[sym] = sliced[-1]

        for sym, last_c in state["last_candle_by_asset"].items():
            if sym not in last_candle_by_asset and isinstance(last_c, dict):
                last_candle_by_asset[sym] = last_c

        focused_candles = candles_by_asset.get(focused, [])
        focused_last = last_candle_by_asset.get(focused)

        payload = {
            "connected": bool(state["connected"]),
            "monitoring": bool(state["monitoring"]),
            "mode": str(state["mode"]),
            "balance": round(float(state["balance"]), 2),
            "session_pnl": round(float(state["session_pnl"]), 2),
            "wins": int(state["wins"]),
            "losses": int(state["losses"]),
            "ties": int(state["ties"]),
            "asset": focused,
            "assets": active_assets,
            "timeframe": int(state["timeframe"]),
            "auto_trade": bool(state["auto_trade"]),
            "last_candle": focused_last,
            "candles": focused_candles,
            "candles_by_asset": candles_by_asset,
            "last_candle_by_asset": last_candle_by_asset,
            "asset_errors": dict(state["asset_errors"]),
            "last_error": str(state["last_error"] or ""),
            "server_time": round(_get_broker_now_sec(api) if api is not None else time.time(), 3),
        }

    return jsonify(payload)


@app.route("/api/candles", methods=["GET"])
def api_candles() -> Response:
    req_asset = (request.args.get("asset") or "").strip().upper()
    limit = min(INITIAL_CANDLES, max(1, _safe_int(request.args.get("limit"), STATUS_CANDLES)))

    with state_lock:
        if req_asset:
            candles = list((state["candles_buffer"].get(req_asset) or [])[-limit:])
            return jsonify({"asset": req_asset, "candles": candles})

        focused = str(state["focused_asset"] or "")
        if not focused and state["assets"]:
            focused = state["assets"][0]
        candles_by_asset = {
            sym: list(buf[-limit:]) for sym, buf in state["candles_buffer"].items()
        }
        focused_candles = candles_by_asset.get(focused, [])

    return jsonify(
        {
            "asset": focused,
            "candles": focused_candles,
            "candles_by_asset": candles_by_asset,
        }
    )


@app.route("/api/signals", methods=["GET"])
def api_signals() -> Response:
    with state_lock:
        signals_snapshot = list(state["signals"][:MAX_SIGNALS])
    return jsonify({"signals": signals_snapshot})


@app.route("/api/trade/execute", methods=["POST"])
@app.route("/api/order/execute", methods=["POST"])
def api_trade_execute() -> tuple[Response, int] | Response:
    """
    Recebe sinal confirmado no fechamento da vela vindo do motor QuadCode Lua ou frontend,
    valida a janela de entrada (`-4s..+12s` em M1), evita lock contention em ativos suspensos,
    executa a ordem na IQ Option, envia Telegram e agenda a resolução no vencimento real.
    """
    body = _json_body()
    asset_name = str(body.get("asset") or "").strip().upper()
    direction = str(body.get("direction") or "").strip().upper()
    if not asset_name or direction not in ("CALL", "PUT"):
        return (
            jsonify(
                {
                    "ok": False,
                    "order_executed": False,
                    "message": "Informe asset válido e direction ('CALL' ou 'PUT').",
                }
            ),
            400,
        )

    with state_lock:
        api = state["api"]
        is_connected = bool(state["connected"] and api is not None)
        expected_session_id = str(state["session_id"])
        account_mode = str(state["mode"] or "PRACTICE")
        default_tf = int(state["timeframe"] or 60)
        default_auto_trade = bool(state["auto_trade"])
        default_market = str(state["market_type"] or "binary")
        default_amount = float(state["amount"] or 2.0)
        default_exp = int(state["expiration"] or max(1, default_tf // 60))
        default_tg_token = str(state["telegram_token"] or "")
        default_tg_chat = str(state["telegram_chat_id"] or "")
        asset_buf = list(state["candles_buffer"].get(asset_name) or [])

    if not is_connected or api is None:
        return (
            jsonify(
                {
                    "ok": False,
                    "order_executed": False,
                    "message": "Conecte-se à IQ Option antes de executar ordens.",
                }
            ),
            401,
        )

    timeframe = max(60, _safe_int(body.get("timeframe"), default_tf))
    expiration_min = max(
        1,
        _safe_int(
            body.get("expiration"),
            max(1, timeframe // 60) if body.get("timeframe") else default_exp,
        ),
    )

    now_broker = _get_broker_now_sec(api)
    max_delay = _max_entry_delay_for_tf(timeframe)

    # Identifica a última vela realmente fechada no buffer
    last_closed_bar: Optional[dict[str, Any]] = None
    for bar in reversed(asset_buf):
        if int(bar.get("to") or 0) <= int(now_broker):
            last_closed_bar = bar
            break
    last_any_bar = asset_buf[-1] if asset_buf else None
    ref_bar = last_closed_bar or last_any_bar

    price = _safe_float(
        body.get("price"),
        float(ref_bar["close"]) if isinstance(ref_bar, dict) and ref_bar.get("close") is not None else 0.0,
    )

    raw_entry_to = _normalize_unix_sec(body.get("entry_candle_to"))
    if raw_entry_to > 0:
        entry_candle_to = raw_entry_to
        # Reconciliação inteligente: se o frontend mandou o `to` da vela aberta (+timeframe),
        # mas o preço bate exatamente com o fechamento da última vela fechada dentro da janela,
        # ajusta automaticamente para a vela fechada para não perder a operação.
        if (
            isinstance(last_closed_bar, dict)
            and entry_candle_to == int(last_closed_bar["to"]) + timeframe
            and price > 0
            and abs(price - float(last_closed_bar["close"])) <= max(1e-6, price * 1e-5)
            and 0.0 <= (now_broker - int(last_closed_bar["to"])) <= max_delay
        ):
            entry_candle_to = int(last_closed_bar["to"])
    elif isinstance(ref_bar, dict) and ref_bar.get("to"):
        entry_candle_to = int(ref_bar["to"])
    else:
        entry_candle_to = (int(now_broker) // timeframe) * timeframe

    auto_trade = (
        bool(body["auto_trade"]) if isinstance(body.get("auto_trade"), bool) else default_auto_trade
    )
    raw_market = str(body.get("market_type") or default_market).strip().lower()
    market_type = "digital" if raw_market == "digital" else "binary"
    amount = max(1.0, round(_safe_float(body.get("amount"), default_amount), 2))
    source_label = str(body.get("script_name") or body.get("source") or "QuadCode Lua").strip()
    tg_token = str(body.get("telegram_token") or body.get("bot_token") or default_tg_token).strip()
    tg_chat = str(body.get("telegram_chat_id") or body.get("chat_id") or default_tg_chat).strip()
    send_tg = bool(body.get("send_telegram", True))
    raw_conditions = body.get("conditions_summary")
    conditions_lines = (
        [str(item).strip() for item in raw_conditions if str(item).strip()][:8]
        if isinstance(raw_conditions, list)
        else []
    )

    dedupe_key = (asset_name, timeframe, entry_candle_to, direction)

    with state_lock:
        if tg_token:
            state["telegram_token"] = tg_token
        if tg_chat:
            state["telegram_chat_id"] = tg_chat
        if "stop_win" in body and body.get("stop_win") is not None:
            state["stop_win"] = max(0.0, round(_safe_float(body.get("stop_win"), state["stop_win"]), 2))
        if "stop_loss" in body and body.get("stop_loss") is not None:
            state["stop_loss"] = max(0.0, round(_safe_float(body.get("stop_loss"), state["stop_loss"]), 2))

        if dedupe_key in state["executed_trade_keys"]:
            existing = next(
                (
                    s
                    for s in state["signals"]
                    if s.get("asset") == asset_name
                    and int(s.get("entry_candle_to") or 0) == entry_candle_to
                    and s.get("direction") == direction
                ),
                None,
            )
            return jsonify(
                {
                    "ok": True,
                    "duplicate": True,
                    "order_executed": bool(existing.get("order_executed")) if existing else False,
                    "order_id": existing.get("order_id") if existing else None,
                    "order_error": existing.get("order_error") if existing else None,
                    "market_type": existing.get("market_type") if existing else market_type,
                    "account_mode": account_mode,
                    "telegram_sent": bool(existing.get("telegram_sent")) if existing else False,
                    "telegram_error": existing.get("telegram_error") if existing else None,
                    "signal": existing,
                    "message": "Sinal já processado para esta vela fechada.",
                }
            )

        risk_hit = _check_risk_limit_locked() if auto_trade else None
        if risk_hit:
            state["monitoring"] = False
            state["stop_reason"] = risk_hit
            state["last_error"] = risk_hit
            stop_event.set()
            if tg_token and tg_chat:
                send_telegram_html(
                    tg_token,
                    tg_chat,
                    f"🛑 <b>TRAVA DE RISCO</b>\n{html.escape(risk_hit)}",
                )
            return (
                jsonify(
                    {
                        "ok": False,
                        "order_executed": False,
                        "order_error": risk_hit,
                        "stop_reason": risk_hit,
                        "account_mode": account_mode,
                        "telegram_sent": bool(tg_token and tg_chat),
                        "message": risk_hit,
                    }
                ),
                200,
            )

        state["executed_trade_keys"].add(dedupe_key)
        if len(state["executed_trade_keys"]) > 500:
            state["executed_trade_keys"] = set(list(state["executed_trade_keys"])[-300:])

    iq_symbol = resolve_iq_asset_symbol(api, asset_name)
    order_id: Optional[str] = None
    order_executed = False
    executed_market = market_type
    order_error = ""
    target_exp_ts = entry_candle_to + max(60, expiration_min * 60)
    entry_lag = now_broker - entry_candle_to

    if auto_trade:
        # 0. Saída instantânea sem adquirir lock se ambos os mercados estão em cooldown (ex.: XRPUSD suspenso)
        cd_bin, reason_bin = _get_market_cooldown(iq_symbol, "binary")
        cd_dig, reason_dig = _get_market_cooldown(iq_symbol, "digital")
        if cd_bin and cd_dig:
            order_error = f"BINARY: {reason_bin} | DIGITAL: {reason_dig}"
            with state_lock:
                state["last_error"] = f"Ativo indisponível ({asset_name}): {order_error}"
        else:
            # 1. Trava de vela aberta (aguarda até 4s se chegou ligeiramente antes de `:00`)
            early_sec = entry_candle_to - now_broker
            if early_sec > MAX_EARLY_WAIT_SEC:
                order_error = (
                    f"Vela ainda aberta (faltam {early_sec:.1f}s para fechar; máx {MAX_EARLY_WAIT_SEC:.0f}s). "
                    "Ordem bloqueada para evitar repaint e vencimento fora da vela."
                )
                with state_lock:
                    state["last_error"] = f"Ordem bloqueada em {asset_name}: {order_error}"
            else:
                if early_sec > 0:
                    time.sleep(early_sec + 0.08)
                    now_broker = _get_broker_now_sec(api)

                # 2. Trava de atraso máximo (`12s` em M1, sempre abaixo da virada de 30s)
                entry_lag = now_broker - entry_candle_to
                if entry_lag > max_delay:
                    order_error = (
                        f"Sinal atrasado (+{entry_lag:.1f}s após fechamento; limite {max_delay:.0f}s "
                        f"p/ M{max(1, timeframe // 60)}). Ordem bloqueada para evitar slippage."
                    )
                    with state_lock:
                        state["last_error"] = f"Ordem bloqueada em {asset_name}: {order_error}"
                else:
                    lock_acquired = iq_action_lock.acquire(timeout=ORDER_LOCK_TIMEOUT_SEC)
                    if lock_acquired:
                        try:
                            # 3. Revalida atraso após aguardar a fila de ordens
                            now_after_lock = _get_broker_now_sec(api)
                            entry_lag = now_after_lock - entry_candle_to
                            if entry_lag > max_delay:
                                order_error = (
                                    f"Sinal atrasado após fila (+{entry_lag:.1f}s > {max_delay:.0f}s). "
                                    "Ordem bloqueada para proteger o ponto de entrada."
                                )
                                with state_lock:
                                    state["last_error"] = f"Ordem bloqueada em {asset_name}: {order_error}"
                            else:
                                exec_ts = now_after_lock
                                ok_buy, oid, used_mkt, buy_err = execute_iq_order(
                                    api,
                                    iq_symbol,
                                    amount,
                                    direction,
                                    expiration_min,
                                    market_type,
                                    account_mode,
                                )
                                if ok_buy and oid is not None:
                                    order_id = oid
                                    order_executed = True
                                    executed_market = used_mkt
                                    target_exp_ts = _compute_iq_expiration_ts(
                                        exec_ts, expiration_min, executed_market
                                    )
                                else:
                                    order_error = buy_err or "Corretora recusou a abertura da ordem."
                                    with state_lock:
                                        state["last_error"] = (
                                            f"Falha ao executar ordem em {asset_name}: {order_error}"
                                        )
                        finally:
                            iq_action_lock.release()
                    else:
                        order_error = "Fila de ordens ocupada na corretora (tempo limite de espera)."
                        with state_lock:
                            state["last_error"] = f"Falha ao executar ordem em {asset_name}: {order_error}"

    tg_sent = False
    tg_error: Optional[str] = None
    if send_tg:
        if tg_token and tg_chat:
            emoji = "🟢" if direction == "CALL" else "🔴"
            order_line = (
                f"Ordem #{html.escape(str(order_id))} ({executed_market.upper()} ${amount:.2f})"
                if order_executed and order_id
                else (
                    f"⚠️ Ordem não aberta: {html.escape(order_error)}"
                    if auto_trade and order_error
                    else "Somente Sinal"
                )
            )
            msg_lines = [
                f"<b>{emoji} SINAL {direction} — {html.escape(asset_name)}</b>",
                f"• Timeframe: <code>M{max(1, timeframe // 60)} ({timeframe}s)</code> | Exp: <code>{expiration_min}m</code>",
                f"• Preço (vela fechada): <code>{price:.5f}</code>",
                f"• Estratégia/Script: {html.escape(source_label)}",
                f"• Conta: <b>{html.escape(account_mode)}</b> | {order_line}",
            ]
            if conditions_lines:
                msg_lines.append("• Critérios: " + html.escape(" · ".join(conditions_lines[:4])))
            tg_sent, tg_err_desc = send_telegram_html(tg_token, tg_chat, "\n".join(msg_lines))
            if not tg_sent:
                tg_error = tg_err_desc
        else:
            tg_error = "Bot Token ou Chat ID do Telegram não configurado."

    sig_id = str(uuid.uuid4())
    sig_entry = {
        "id": sig_id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "asset": asset_name,
        "timeframe": timeframe,
        "direction": direction,
        "price": price,
        "telegram_sent": tg_sent,
        "telegram_error": tg_error,
        "order_id": order_id,
        "order_executed": order_executed,
        "order_error": order_error or None,
        "amount": amount if order_executed else None,
        "result": "PENDING",
        "source": source_label,
        "account_mode": account_mode,
        "market_type": executed_market if order_executed else None,
        "expiration": expiration_min,
        "entry_candle_to": entry_candle_to,
        "expiration_ts": target_exp_ts,
        "entry_lag_sec": round(max(0.0, float(entry_lag)), 2),
        "trigger_seconds_left": 0,
    }

    with state_lock:
        if state["session_id"] == expected_session_id:
            state["signals"].insert(0, sig_entry)
            state["signals"] = state["signals"][:MAX_SIGNALS]

    order_failed = bool(auto_trade and not order_executed)
    threading.Thread(
        target=_resolve_signal_outcome_daemon,
        args=(
            expected_session_id,
            sig_id,
            asset_name,
            direction,
            price,
            order_id,
            executed_market,
            amount,
            expiration_min,
            timeframe,
            entry_candle_to,
            target_exp_ts,
            not order_failed,
            not order_failed,
        ),
        daemon=True,
    ).start()

    return jsonify(
        {
            "ok": True,
            "duplicate": False,
            "order_executed": order_executed,
            "order_id": order_id,
            "order_error": order_error or None,
            "market_type": executed_market,
            "account_mode": account_mode,
            "telegram_sent": tg_sent,
            "telegram_error": tg_error,
            "signal": sig_entry,
            "message": (
                f"Ordem #{order_id} aberta em {asset_name} ({executed_market.upper()}, {account_mode})."
                if order_executed and order_id
                else (order_error or f"Sinal {direction} registrado em {asset_name}.")
            ),
        }
    )


@app.route("/api/telegram/detect-chat", methods=["GET", "POST"])
def api_telegram_detect_chat() -> tuple[Response, int] | Response:
    body = _json_body() if request.method == "POST" else {}
    token = (
        str(
            body.get("bot_token")
            or body.get("telegram_token")
            or request.args.get("bot_token")
            or request.args.get("telegram_token")
            or ""
        ).strip()
    )
    if not token:
        with state_lock:
            token = str(state["telegram_token"] or "").strip()

    if not token:
        return jsonify({"ok": False, "message": "Informe o Bot Token do Telegram."}), 400

    try:
        resp = requests.get(
            f"https://api.telegram.org/bot{token}/getUpdates",
            timeout=10,
        )
        data = resp.json() if resp.content else {}
        if not resp.ok or not isinstance(data, dict) or not data.get("ok"):
            desc = (
                str(data.get("description"))
                if isinstance(data, dict) and data.get("description")
                else "Bot Token inválido ou falha ao consultar getUpdates."
            )
            return jsonify({"ok": False, "message": desc}), 400

        chats = extract_chats_from_updates(list(data.get("result") or []))
        if not chats:
            return (
                jsonify(
                    {
                        "ok": False,
                        "chat_id": "",
                        "chats": [],
                        "message": "Nenhum chat encontrado. Envie /start para o bot no Telegram e tente novamente.",
                    }
                ),
                404,
            )

        first_chat_id = chats[0]["chat_id"]
        with state_lock:
            state["telegram_token"] = token
            if not state["telegram_chat_id"]:
                state["telegram_chat_id"] = first_chat_id

        return jsonify(
            {
                "ok": True,
                "chat_id": first_chat_id,
                "chats": chats,
            }
        )
    except Exception as exc:
        return jsonify({"ok": False, "message": f"Erro ao consultar Telegram: {exc}"}), 502


@app.route("/api/telegram/test", methods=["POST"])
def api_telegram_test() -> tuple[Response, int] | Response:
    body = _json_body()
    token = str(body.get("bot_token") or body.get("telegram_token") or "").strip()
    chat_id = str(body.get("chat_id") or body.get("telegram_chat_id") or "").strip()

    with state_lock:
        if not token:
            token = str(state["telegram_token"] or "").strip()
        if not chat_id:
            chat_id = str(state["telegram_chat_id"] or "").strip()

    if not token or not chat_id:
        return (
            jsonify(
                {
                    "ok": False,
                    "message": "Informe o Bot Token e o Chat ID do Telegram.",
                }
            ),
            400,
        )

    test_html = (
        "✅ <b>IQ Signal Monitor</b> — Conexão com Telegram ativa!\n"
        "Alertas multi-ativo em tempo real prontos."
    )
    ok, err_desc = send_telegram_html(token, chat_id, test_html)
    if not ok:
        return jsonify({"ok": False, "message": err_desc}), 400

    with state_lock:
        state["telegram_token"] = token
        state["telegram_chat_id"] = chat_id

    return jsonify({"ok": True, "message": "Mensagem de teste enviada ao Telegram!"})


@app.route("/api/telegram/send", methods=["POST"])
def api_telegram_send() -> tuple[Response, int] | Response:
    body = _json_body()
    token = str(body.get("bot_token") or body.get("telegram_token") or "").strip()
    chat_id = str(body.get("chat_id") or body.get("telegram_chat_id") or "").strip()
    raw_text = str(body.get("text") or "").strip()[:2000]

    with state_lock:
        if not token:
            token = str(state["telegram_token"] or "").strip()
        if not chat_id:
            chat_id = str(state["telegram_chat_id"] or "").strip()

    if not token or not chat_id or not raw_text:
        return (
            jsonify(
                {
                    "ok": False,
                    "sent": False,
                    "message": "Informe Bot Token, Chat ID e o texto da mensagem.",
                }
            ),
            400,
        )

    ok, err_desc = send_telegram_html(token, chat_id, html.escape(raw_text))
    if not ok:
        return jsonify({"ok": False, "sent": False, "message": err_desc}), 400

    with state_lock:
        state["telegram_token"] = token
        state["telegram_chat_id"] = chat_id

    return jsonify({"ok": True, "sent": True, "message": f"Mensagem enviada ao Telegram ({chat_id})."})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8000, threaded=True)