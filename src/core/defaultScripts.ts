import type { QuadCodeScriptDefinition } from '../types.ts';

export const CONFLUENCIA_TOTAL_V3_CODE = `instrument {
    name = "Confluencia Total V3 (Coesa)",
    short_name = "CONFLUENCIA V3",
    overlay = true
}

-- ==========================================
-- CONFIGURACOES
-- ==========================================
input_group {
    "1. Estrutura de Tendencia e Esticamento",
    ema_rapida_per  = input (21,   "EMA Pullback (Rapida)",         input.integer, 5,   100, 1),
    ema_curta       = input (50,   "EMA Tendencia (Media)",         input.integer, 10,  200, 1),
    ema_longa       = input (200,  "EMA Macro (M5/M15)",            input.integer, 50,  500, 1),
    inclinacao_min  = input (0.08, "Inclinacao Min EMA50 (x ATR)",  input.double,  0.0, 1.0, 0.02),
    max_esticamento = input (1.60, "Esticamento Max EMA21 (x ATR)", input.double,  0.5, 4.0, 0.10)
}

input_group {
    "2. Localizacao (S/R, Bollinger e Volatilidade)",
    bb_period     = input (20,   "Bollinger Periodo",              input.integer, 5,   100, 1),
    bb_desvio     = input (2.0,  "Bollinger Desvio",               input.double,  0.5, 5.0, 0.1),
    bb_compra_min = input (15,   "BB Compra Min %",                input.integer, 0,   100, 1),
    bb_compra_max = input (78,   "BB Compra Max % (Anti-Topo)",    input.integer, 0,   100, 1),
    bb_venda_min  = input (22,   "BB Venda Min % (Anti-Fundo)",    input.integer, 0,   100, 1),
    bb_venda_max  = input (85,   "BB Venda Max %",                 input.integer, 0,   100, 1),
    sr_period     = input (60,   "Periodo S/R Macro",              input.integer, 15,  250, 1),
    sr_micro_per  = input (12,   "Periodo S/R Micro (Swing)",      input.integer, 5,   50,  1),
    folga_sr      = input (0.40, "Espaco Livre S/R Macro (x ATR)", input.double,  0.0, 2.0, 0.05),
    atr_period    = input (14,   "ATR Periodo",                    input.integer, 5,   50,  1),
    volat_min_pct = input (75,   "Volatilidade ATR Min (% Media)", input.integer, 20,  150, 5)
}

input_group {
    "3. Momento (RSI, MACD) e Volume",
    rsi_period     = input (14,   "RSI Periodo",                    input.integer, 2,   50,  1),
    rsi_compra_min = input (40,   "RSI Compra Min",                 input.integer, 10,  90,  1),
    rsi_compra_max = input (68,   "RSI Compra Max",                 input.integer, 10,  90,  1),
    rsi_venda_min  = input (32,   "RSI Venda Min",                  input.integer, 10,  90,  1),
    rsi_venda_max  = input (60,   "RSI Venda Max",                  input.integer, 10,  90,  1),
    macd_fast      = input (12,   "MACD Rapida",                    input.integer, 2,   50,  1),
    macd_slow      = input (26,   "MACD Lenta",                     input.integer, 5,   100, 1),
    macd_signal    = input (9,    "MACD Sinal",                     input.integer, 2,   50,  1),
    usar_volume    = input (true, "Filtrar Volume (Auto Fallback)", input.boolean),
    vol_fator      = input (1.00, "Multiplicador Media Volume",     input.double,  0.5, 3.0, 0.1)
}

input_group {
    "4. Operacional, Padroes e Visual",
    modo_confluencia = input (1,    "Rigor da Confluencia",            input.string_selection, { "Total (4/4 Filtros - Sniper)", "Moderada (Tend + Gatilho + 1)" }),
    modo_sinal       = input (1,    "Momento do Sinal",                input.string_selection, { "Vela Fechada (Confirmado - Sem Repintar)", "Vela Atual (Tempo Real)" }),
    evitar_seguidos  = input (true, "Evitar Sinais Seguidos (Cooldown)", input.boolean),
    mostrar_linhas   = input (true, "Mostrar EMAs e S/R",              input.boolean),
    mostrar_padroes  = input (true, "Mostrar Nomes dos Padroes",       input.boolean),
    mostrar_placar   = input (true, "Mostrar WIN / LOSS / EMPATE",     input.boolean)
}

-- ==========================================
-- 1. MEDIAS, ATR E VOLATILIDADE
-- ==========================================
ema21  = ema(close, ema_rapida_per)
ema50  = ema(close, ema_curta)
ema200 = ema(close, ema_longa)

tr1 = high - low
tr2 = abs(high - close[1])
tr3 = abs(low - close[1])
tr  = max(tr1, max(tr2, tr3))
atr = rma(tr, atr_period)
atr_media = sma(atr, 50)

dados_prontos = ema200 ~= nil and ema50 ~= nil and ema21 ~= nil and atr ~= nil and atr_media ~= nil
volatilidade_ok = dados_prontos and atr >= (atr_media * (volat_min_pct / 100.0))

-- ==========================================
-- 2. TENDENCIA E ESTICAMENTO
-- ==========================================
inclinacao_alta  = dados_prontos and (ema50 - ema50[3]) >= (atr * inclinacao_min)
inclinacao_baixa = dados_prontos and (ema50[3] - ema50) >= (atr * inclinacao_min)

tend_alta  = dados_prontos and ema21 > ema50 and ema50 > ema200 and close > ema50 and inclinacao_alta
tend_baixa = dados_prontos and ema21 < ema50 and ema50 < ema200 and close < ema50 and inclinacao_baixa

esticado_alta  = dados_prontos and (close - ema21) > (atr * max_esticamento)
esticado_baixa = dados_prontos and (ema21 - close) > (atr * max_esticamento)

-- ==========================================
-- 3. BOLLINGER E SUPORTE / RESISTENCIA
-- ==========================================
bb_mid = sma(close, bb_period)
bb_dev = stdev(close, bb_period)
bb_sup = bb_mid + (bb_desvio * bb_dev)
bb_inf = bb_mid - (bb_desvio * bb_dev)
bb_largura = max(bb_sup - bb_inf, 0.0000001)
bb_pct = ((close - bb_inf) / bb_largura) * 100.0

res_macro = highest(high, sr_period)[1]
sup_macro = lowest(low, sr_period)[1]
res_micro = highest(high, sr_micro_per)[1]
sup_micro = lowest(low, sr_micro_per)[1]

local_compra_ok = dados_prontos and bb_pct >= bb_compra_min and bb_pct <= bb_compra_max and (res_macro - close) >= (atr * folga_sr) and not esticado_alta
local_venda_ok  = dados_prontos and bb_pct >= bb_venda_min and bb_pct <= bb_venda_max and (close - sup_macro) >= (atr * folga_sr) and not esticado_baixa

-- ==========================================
-- 4. MOMENTO (RSI, MACD) E VOLUME
-- ==========================================
rsi_val = rsi(close, rsi_period)

macd_line = ema(close, macd_fast) - ema(close, macd_slow)
macd_sig  = ema(macd_line, macd_signal)
macd_hist = macd_line - macd_sig

momento_compra = dados_prontos and rsi_val >= rsi_compra_min and rsi_val <= rsi_compra_max and (macd_hist > macd_hist[1] or macd_line > macd_sig)
momento_venda  = dados_prontos and rsi_val >= rsi_venda_min and rsi_val <= rsi_venda_max and (macd_hist < macd_hist[1] or macd_line < macd_sig)

vol_media = sma(volume, 20)
volume_disponivel = volume ~= nil and vol_media ~= nil and vol_media > 0
volume_ok = (not usar_volume) or (not volume_disponivel) or (volume >= vol_media * vol_fator)

-- ==========================================
-- 5. PADROES DE CANDLESTICK (GATILHO)
-- ==========================================
corpo      = abs(close - open)
corpo_ant  = abs(close[1] - open[1])
range_vela = max(high - low, 0.0000001)
sombra_sup = high - max(open, close)
sombra_inf = min(open, close) - low

vela_alta  = close > open
vela_baixa = close < open
vela_ant_alta  = close[1] > open[1]
vela_ant_baixa = close[1] < open[1]

engolfo_alta  = vela_alta and vela_ant_baixa and close >= open[1] and open <= close[1] and corpo > corpo_ant * 0.95
engolfo_baixa = vela_baixa and vela_ant_alta and close <= open[1] and open >= close[1] and corpo > corpo_ant * 0.95

martelo = vela_alta and sombra_inf >= corpo * 1.5 and sombra_sup <= corpo * 0.6 and corpo >= range_vela * 0.12
estrela = vela_baixa and sombra_sup >= corpo * 1.5 and sombra_inf <= corpo * 0.6 and corpo >= range_vela * 0.12

pullback_compra = vela_alta and low <= ema21 and close > ema21 and corpo >= range_vela * 0.45
pullback_venda  = vela_baixa and high >= ema21 and close < ema21 and corpo >= range_vela * 0.45

gatilho_compra = engolfo_alta or martelo or pullback_compra
gatilho_venda  = engolfo_baixa or estrela or pullback_venda

-- ==========================================
-- 6. CONFLUENCIA FINAL E COOLDOWN
-- ==========================================
local extras_compra = (local_compra_ok and 1 or 0) + (momento_compra and 1 or 0) + (volume_ok and 1 or 0)
local extras_venda  = (local_venda_ok and 1 or 0) + (momento_venda and 1 or 0) + (volume_ok and 1 or 0)

sinal_call_bruto = iff(modo_confluencia == 1,
    volatilidade_ok and tend_alta and local_compra_ok and momento_compra and volume_ok and gatilho_compra,
    volatilidade_ok and tend_alta and gatilho_compra and extras_compra >= 1
)

sinal_put_bruto = iff(modo_confluencia == 1,
    volatilidade_ok and tend_baixa and local_venda_ok and momento_venda and volume_ok and gatilho_venda,
    volatilidade_ok and tend_baixa and gatilho_venda and extras_venda >= 1
)

sinal_call_s = make_series()
sinal_put_s  = make_series()

local prev_call = sinal_call_s[1] == true
local prev_put  = sinal_put_s[1] == true

sinal_call = sinal_call_bruto and (not evitar_seguidos or (not prev_call and not prev_put))
sinal_put  = sinal_put_bruto and (not evitar_seguidos or (not prev_call and not prev_put))

sinal_call_s:set(sinal_call)
sinal_put_s:set(sinal_put)

-- ==========================================
-- 7. PLOTS E SINAIS VISUAIS
-- ==========================================
if mostrar_linhas then
    plot(ema21,     "EMA 21",            "#00E5FF", 2)
    plot(ema50,     "EMA 50",            "#FFD700", 2)
    plot(ema200,    "EMA 200",           "#FFFFFF", 2)
    plot(res_macro, "Resistencia Macro", "#FF4444", 1)
    plot(sup_macro, "Suporte Macro",     "#00CC66", 1)
end

local sinal_call_plot = iff(modo_sinal == 1, sinal_call_s[1] == true, sinal_call)
local sinal_put_plot  = iff(modo_sinal == 1, sinal_put_s[1] == true,  sinal_put)
local offset_sinal    = iff(modo_sinal == 1, -1, 0)

plot_shape(sinal_call_plot, "CALL", shape_style.arrowup,   shape_size.large, "#00FF88", shape_location.belowbar, offset_sinal, "CALL", "#00FF88")
plot_shape(sinal_put_plot,  "PUT",  shape_style.arrowdown, shape_size.large, "#FF3355", shape_location.abovebar, offset_sinal, "PUT",  "#FF3355")

if mostrar_padroes then
    plot_shape(engolfo_alta and sinal_call,  "ENGOLFO_C", shape_style.circle, shape_size.tiny, "#00FF88", shape_location.belowbar, 0, "ENGOLFO",  "#00FF88")
    plot_shape(martelo and sinal_call,       "MARTELO",   shape_style.circle, shape_size.tiny, "#00E5FF", shape_location.belowbar, 0, "MARTELO",  "#00E5FF")
    plot_shape(engolfo_baixa and sinal_put,  "ENGOLFO_V", shape_style.circle, shape_size.tiny, "#FF3355", shape_location.abovebar, 0, "ENGOLFO",  "#FF3355")
    plot_shape(estrela and sinal_put,        "ESTRELA",   shape_style.circle, shape_size.tiny, "#FFAA00", shape_location.abovebar, 0, "ESTRELA",  "#FFAA00")
end

if mostrar_placar then
    local win_call  = (sinal_call_s[1] == true) and (close > open)
    local loss_call = (sinal_call_s[1] == true) and (close < open)
    local win_put   = (sinal_put_s[1] == true)  and (close < open)
    local loss_put  = (sinal_put_s[1] == true)  and (close > open)
    local empate    = ((sinal_call_s[1] == true) or (sinal_put_s[1] == true)) and (close == open)

    plot_shape(win_call or win_put,   "WIN",  shape_style.circle, shape_size.small, "#00FF88", shape_location.abovebar, 0, "WIN", "#00FF88")
    plot_shape(loss_call or loss_put, "LOSS", shape_style.cross,  shape_size.small, "#FF3355", shape_location.abovebar, 0, "LOSS", "#FF3355")
    plot_shape(empate,                "EMP",  shape_style.circle, shape_size.tiny,  "#AAAAAA", shape_location.abovebar, 0, "EMP", "#AAAAAA")
end
`;

export const EMA_RSI_CROSS_SCRIPT_CODE = `instrument {
    name = "Cruzamento EMA + RSI (Rapido)",
    short_name = "EMA+RSI",
    overlay = true
}

input_group {
    "Parametros Rapidos",
    ema_fast = input (9,  "EMA Rapida", input.integer, 2, 50, 1),
    ema_slow = input (21, "EMA Lenta",  input.integer, 5, 100, 1),
    rsi_per  = input (14, "RSI Periodo", input.integer, 2, 50, 1)
}

ef = ema(close, ema_fast)
es = ema(close, ema_slow)
r  = rsi(close, rsi_per)

plot(ef, "EMA Rapida", "#00E5FF", 2)
plot(es, "EMA Lenta",  "#FFD700", 2)

sinal_call = ef ~= nil and es ~= nil and ef > es and ef[1] <= es[1] and r >= 45 and r <= 75
sinal_put  = ef ~= nil and es ~= nil and ef < es and ef[1] >= es[1] and r <= 55 and r >= 25

plot_shape(sinal_call, "CALL", shape_style.arrowup,   shape_size.large, "#00FF88", shape_location.belowbar, 0, "CALL", "#00FF88")
plot_shape(sinal_put,  "PUT",  shape_style.arrowdown, shape_size.large, "#FF3355", shape_location.abovebar, 0, "PUT",  "#FF3355")
`;

export const DEFAULT_SCRIPTS: QuadCodeScriptDefinition[] = [
  {
    id: 'confluencia-total-v3',
    name: 'Confluencia Total V3 (Coesa)',
    shortName: 'CONFLUENCIA V3',
    code: CONFLUENCIA_TOTAL_V3_CODE,
    updatedAt: '2026-12-22T00:00:00.000Z',
  },
  {
    id: 'ema-rsi-cross',
    name: 'Cruzamento EMA + RSI (Rapido)',
    shortName: 'EMA+RSI',
    code: EMA_RSI_CROSS_SCRIPT_CODE,
    updatedAt: '2026-12-22T00:00:00.000Z',
  },
];
