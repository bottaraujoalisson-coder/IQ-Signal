import type { QuadCodeScriptDefinition } from '../types.ts';

export const CONFLUENCIA_TOTAL_V3_CODE = `instrument({
  name: "Confluência Total V3 (JS)",
  shortName: "CONFLUENCIA JS",
  overlay: true
});

// ==========================================
// 1. PARÂMETROS DA ESTRATÉGIA
// ==========================================
const emaRapidaPer  = param(21);
const emaMediaPer   = param(50);
const emaLongaPer   = param(200);
const inclinacaoMin = param(0.08);
const maxEstic      = param(1.60);

const bbPeriod      = param(20);
const bbMult        = param(2.0);
const srPeriod      = param(60);
const atrPeriod     = param(14);
const volatMinPct   = param(75);

const rsiPeriod     = param(14);
const evitarSeguidos = param(true);

// ==========================================
// 2. CÁLCULO DOS INDICADORES (VELAS FECHADAS)
// ==========================================
const ema21  = ema(close, emaRapidaPer);
const ema50  = ema(close, emaMediaPer);
const ema200 = ema(close, emaLongaPer);

const atrVal   = atr(atrPeriod);
const atrMedia = sma(atrVal, 50);

const bands = bb(close, bbPeriod, bbMult);
const resMacro = highest(high, srPeriod);
const supMacro = lowest(low, srPeriod);

const rsiVal  = rsi(close, rsiPeriod);
const macdObj = macd(close, 12, 26, 9);
const volMed  = sma(volume, 20);

plot(ema21,  "EMA 21",  "#38BDF8", 2);
plot(ema50,  "EMA 50",  "#FBBF24", 2);
plot(ema200, "EMA 200", "#E2E8F0", 2);
plot(resMacro, "Resistencia Macro", "#F43F5E", 1);
plot(supMacro, "Suporte Macro",     "#10B981", 1);

// ==========================================
// 3. LOOP EM TODAS AS VELAS FECHADAS
// ==========================================
let prevSignalBar = -999;
let lastCondState = null;

for (let i = 3; i < length; i++) {
  const e21 = ema21[i], e50 = ema50[i], e200 = ema200[i], e50Prev = ema50[i - 3];
  const a = atrVal[i], aMed = atrMedia[i];
  const r = rsiVal[i], bPct = bands.pct[i];
  const mLine = macdObj.line[i], mSig = macdObj.signal[i];
  const mHist = macdObj.hist[i], mHistPrev = macdObj.hist[i - 1];
  const res = resMacro[i - 1], sup = supMacro[i - 1];

  const dadosProntos = e21 !== null && e50 !== null && e200 !== null && e50Prev !== null && a !== null && aMed !== null && r !== null && bPct !== null && res !== null && sup !== null && mHist !== null && mHistPrev !== null;
  if (!dadosProntos) continue;

  const volatOk = a >= aMed * (volatMinPct / 100);
  const incAlta  = (e50 - e50Prev) >= a * inclinacaoMin;
  const incBaixa = (e50Prev - e50) >= a * inclinacaoMin;

  const tendAlta  = e21 > e50 && e50 > e200 && close[i] > e50 && incAlta;
  const tendBaixa = e21 < e50 && e50 < e200 && close[i] < e50 && incBaixa;

  const esticAlta  = (close[i] - e21) > a * maxEstic;
  const esticBaixa = (e21 - close[i]) > a * maxEstic;

  const localCall = bPct >= 15 && bPct <= 78 && (res - close[i]) >= a * 0.40 && !esticAlta;
  const localPut  = bPct >= 22 && bPct <= 85 && (close[i] - sup) >= a * 0.40 && !esticBaixa;

  const momCall = r >= 40 && r <= 68 && (mHist > mHistPrev || (mLine !== null && mSig !== null && mLine > mSig));
  const momPut  = r >= 32 && r <= 60 && (mHist < mHistPrev || (mLine !== null && mSig !== null && mLine < mSig));

  const vMed = volMed[i];
  const volOk = vMed === null || vMed <= 0 || volume[i] >= vMed;

  const corpo = Math.abs(close[i] - open[i]);
  const corpoAnt = Math.abs(close[i - 1] - open[i - 1]);
  const rangeV = Math.max(high[i] - low[i], 1e-7);
  const sombSup = high[i] - Math.max(open[i], close[i]);
  const sombInf = Math.min(open[i], close[i]) - low[i];

  const alta = close[i] > open[i];
  const baixa = close[i] < open[i];

  const engolfoAlta  = alta && close[i - 1] < open[i - 1] && close[i] >= open[i - 1] && open[i] <= close[i - 1] && corpo > corpoAnt * 0.95;
  const engolfoBaixa = baixa && close[i - 1] > open[i - 1] && close[i] <= open[i - 1] && open[i] >= close[i - 1] && corpo > corpoAnt * 0.95;
  const martelo      = alta && sombInf >= corpo * 1.5 && sombSup <= corpo * 0.6 && corpo >= rangeV * 0.12;
  const estrela      = baixa && sombSup >= corpo * 1.5 && sombInf <= corpo * 0.6 && corpo >= rangeV * 0.12;
  const pullbackCall = alta && low[i] <= e21 && close[i] > e21 && corpo >= rangeV * 0.45;
  const pullbackPut  = baixa && high[i] >= e21 && close[i] < e21 && corpo >= rangeV * 0.45;

  const gatilhoCall = engolfoAlta || martelo || pullbackCall;
  const gatilhoPut  = engolfoBaixa || estrela || pullbackPut;

  const cooldownOk = !evitarSeguidos || (i - prevSignalBar) > 1;
  const isCall = cooldownOk && volatOk && tendAlta && localCall && momCall && volOk && gatilhoCall;
  const isPut  = cooldownOk && volatOk && tendBaixa && localPut && momPut && volOk && gatilhoPut;

  if (isCall) {
    prevSignalBar = i;
    signalCall(i, "CALL");
    if (engolfoAlta) plotShape(i, { kind: "pattern", text: "ENGOLFO", color: "#10B981", location: "belowbar" });
    else if (martelo) plotShape(i, { kind: "pattern", text: "MARTELO", color: "#38BDF8", location: "belowbar" });
    if (i + 1 < length) {
      plotResult(i + 1, close[i + 1] > open[i + 1] ? "WIN" : close[i + 1] < open[i + 1] ? "LOSS" : "EMP");
    }
  } else if (isPut) {
    prevSignalBar = i;
    signalPut(i, "PUT");
    if (engolfoBaixa) plotShape(i, { kind: "pattern", text: "ENGOLFO", color: "#F43F5E", location: "abovebar" });
    else if (estrela) plotShape(i, { kind: "pattern", text: "ESTRELA", color: "#F59E0B", location: "abovebar" });
    if (i + 1 < length) {
      plotResult(i + 1, close[i + 1] < open[i + 1] ? "WIN" : close[i + 1] > open[i + 1] ? "LOSS" : "EMP");
    }
  }

  if (i === length - 1) {
    lastCondState = {
      shared: [
        { label: "Volatilidade ATR", met: volatOk, detail: ((a / aMed) * 100).toFixed(0) + "%" },
        { label: "Volume acima da média", met: volOk }
      ],
      call: [
        { label: "Tendência EMA 21 > 50 > 200", met: tendAlta },
        { label: "Localização BB & S/R", met: localCall, detail: "BB " + bPct.toFixed(0) + "%" },
        { label: "Momento RSI + MACD", met: momCall, detail: "RSI " + r.toFixed(1) },
        { label: "Gatilho (Engolfo/Martelo/Pullback)", met: gatilhoCall }
      ],
      put: [
        { label: "Tendência EMA 21 < 50 < 200", met: tendBaixa },
        { label: "Localização BB & S/R", met: localPut, detail: "BB " + bPct.toFixed(0) + "%" },
        { label: "Momento RSI + MACD", met: momPut, detail: "RSI " + r.toFixed(1) },
        { label: "Gatilho (Engolfo/Estrela/Pullback)", met: gatilhoPut }
      ],
      signal: isCall ? "CALL" : isPut ? "PUT" : null
    };
  }
}

if (lastCondState) {
  setConditions(lastCondState);
}
`;

export const EMA_RSI_CROSS_SCRIPT_CODE = `instrument({
  name: "Cruzamento EMA 9/21 + RSI (JS)",
  shortName: "EMA+RSI JS",
  overlay: true
});

const fastPer = param(9);
const slowPer = param(21);
const rsiPer  = param(14);

const ef = ema(close, fastPer);
const es = ema(close, slowPer);
const r  = rsi(close, rsiPer);

plot(ef, "EMA 9",  "#38BDF8", 2);
plot(es, "EMA 21", "#FBBF24", 2);

let lastCond = null;

for (let i = 1; i < length; i++) {
  const rv = r[i];
  if (ef[i] === null || es[i] === null || rv === null) continue;

  const crossUp   = crossover(ef, es, i);
  const crossDown = crossunder(ef, es, i);
  const rsiCallOk = rv >= 45 && rv <= 75;
  const rsiPutOk  = rv <= 55 && rv >= 25;

  const isCall = crossUp && rsiCallOk;
  const isPut  = crossDown && rsiPutOk;

  if (isCall) {
    signalCall(i, "CALL");
    if (i + 1 < length) {
      plotResult(i + 1, close[i + 1] > open[i + 1] ? "WIN" : close[i + 1] < open[i + 1] ? "LOSS" : "EMP");
    }
  } else if (isPut) {
    signalPut(i, "PUT");
    if (i + 1 < length) {
      plotResult(i + 1, close[i + 1] < open[i + 1] ? "WIN" : close[i + 1] > open[i + 1] ? "LOSS" : "EMP");
    }
  }

  if (i === length - 1) {
    lastCond = {
      call: [
        { label: "Cruzamento EMA 9 acima da EMA 21", met: crossUp },
        { label: "RSI na zona compradora (45–75)", met: rsiCallOk, detail: "RSI " + rv.toFixed(1) }
      ],
      put: [
        { label: "Cruzamento EMA 9 abaixo da EMA 21", met: crossDown },
        { label: "RSI na zona vendedora (25–55)", met: rsiPutOk, detail: "RSI " + rv.toFixed(1) }
      ],
      signal: isCall ? "CALL" : isPut ? "PUT" : null
    };
  }
}

if (lastCond) setConditions(lastCond);
`;

export const BOLLINGER_REVERSAO_JS_CODE = `instrument({
  name: "Reversão Bollinger + RSI (JS)",
  shortName: "BB+RSI JS",
  overlay: true
});

const bbPer  = param(20);
const bbMult = param(2.0);
const rsiPer = param(14);

const bands = bb(close, bbPer, bbMult);
const r     = rsi(close, rsiPer);

plot(bands.upper, "BB Superior", "#F43F5E", 1.5);
plot(bands.mid,   "BB Média",    "#94A3B8", 1.5);
plot(bands.lower, "BB Inferior", "#10B981", 1.5);

let lastCond = null;

for (let i = 1; i < length; i++) {
  const up = bands.upper[i], dn = bands.lower[i], rv = r[i];
  if (up === null || dn === null || rv === null) continue;

  const tocouInferior = low[i] <= dn && close[i] > open[i];
  const tocouSuperior = high[i] >= up && close[i] < open[i];
  const rsiSobrevenda = rv <= 35;
  const rsiSobrecompra = rv >= 65;

  const isCall = tocouInferior && rsiSobrevenda;
  const isPut  = tocouSuperior && rsiSobrecompra;

  if (isCall) {
    signalCall(i, "CALL");
    if (i + 1 < length) {
      plotResult(i + 1, close[i + 1] > open[i + 1] ? "WIN" : close[i + 1] < open[i + 1] ? "LOSS" : "EMP");
    }
  } else if (isPut) {
    signalPut(i, "PUT");
    if (i + 1 < length) {
      plotResult(i + 1, close[i + 1] < open[i + 1] ? "WIN" : close[i + 1] > open[i + 1] ? "LOSS" : "EMP");
    }
  }

  if (i === length - 1) {
    lastCond = {
      call: [
        { label: "Toque na Banda Inferior + vela de alta", met: tocouInferior },
        { label: "RSI em sobrevenda (<= 35)", met: rsiSobrevenda, detail: "RSI " + rv.toFixed(1) }
      ],
      put: [
        { label: "Toque na Banda Superior + vela de baixa", met: tocouSuperior },
        { label: "RSI em sobrecompra (>= 65)", met: rsiSobrecompra, detail: "RSI " + rv.toFixed(1) }
      ],
      signal: isCall ? "CALL" : isPut ? "PUT" : null
    };
  }
}

if (lastCond) setConditions(lastCond);
`;

export const DEFAULT_SCRIPTS: QuadCodeScriptDefinition[] = [
  {
    id: 'confluencia-total-v3',
    name: 'Confluência Total V3 (JS)',
    shortName: 'CONFLUENCIA JS',
    language: 'javascript',
    code: CONFLUENCIA_TOTAL_V3_CODE,
    updatedAt: '2026-12-24T00:00:00.000Z',
  },
  {
    id: 'ema-rsi-cross',
    name: 'Cruzamento EMA 9/21 + RSI (JS)',
    shortName: 'EMA+RSI JS',
    language: 'javascript',
    code: EMA_RSI_CROSS_SCRIPT_CODE,
    updatedAt: '2026-12-24T00:00:00.000Z',
  },
  {
    id: 'bollinger-reversao-js',
    name: 'Reversão Bollinger + RSI (JS)',
    shortName: 'BB+RSI JS',
    language: 'javascript',
    code: BOLLINGER_REVERSAO_JS_CODE,
    updatedAt: '2026-12-24T00:00:00.000Z',
  },
];
