import type {
  Candle,
  ClosedCandleConditionsSummary,
  ScriptEvaluationResult,
  ScriptPlotLine,
  ScriptShapeEvent,
  SignalDirection,
  StrategyConditionItem,
} from '../types.ts';

const MAX_SCRIPT_CHARS = 65_536;
const MAX_EXECUTION_STEPS = 3_000_000;

type TokenType =
  | 'IDENT'
  | 'NUMBER'
  | 'STRING'
  | 'OP'
  | 'LPAREN'
  | 'RPAREN'
  | 'LBRACE'
  | 'RBRACE'
  | 'LBRACKET'
  | 'RBRACKET'
  | 'COMMA'
  | 'DOT'
  | 'COLON'
  | 'SEMICOLON'
  | 'KEYWORD'
  | 'EOF';

interface Token {
  type: TokenType;
  value: string;
  line: number;
}

const KEYWORDS = new Set([
  'local',
  'if',
  'then',
  'elseif',
  'else',
  'end',
  'for',
  'while',
  'do',
  'function',
  'return',
  'break',
  'and',
  'or',
  'not',
  'true',
  'false',
  'nil',
]);

class ScriptSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScriptSyntaxError';
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  const len = source.length;

  while (i < len) {
    const ch = source[i];

    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i += 1;
      continue;
    }

    // Comments: -- ... or --[[ ... ]]
    if (ch === '-' && source[i + 1] === '-') {
      i += 2;
      if (source[i] === '[' && source[i + 1] === '[') {
        i += 2;
        while (i < len && !(source[i] === ']' && source[i + 1] === ']')) {
          if (source[i] === '\n') line += 1;
          i += 1;
        }
        i += 2;
      } else {
        while (i < len && source[i] !== '\n') i += 1;
      }
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      i += 1;
      let str = '';
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < len) {
          const next = source[i + 1];
          if (next === 'n') str += '\n';
          else if (next === 't') str += '\t';
          else str += next;
          i += 2;
        } else {
          if (source[i] === '\n') line += 1;
          str += source[i];
          i += 1;
        }
      }
      if (i >= len) {
        throw new ScriptSyntaxError(`Linha ${startLine}: string não fechada.`);
      }
      i += 1;
      tokens.push({ type: 'STRING', value: str, line: startLine });
      continue;
    }

    // Numbers
    if ((ch >= '0' && ch <= '9') || (ch === '.' && source[i + 1] >= '0' && source[i + 1] <= '9')) {
      let numStr = '';
      let hasDot = false;
      while (i < len) {
        const c = source[i];
        if (c >= '0' && c <= '9') {
          numStr += c;
          i += 1;
        } else if (c === '.' && !hasDot && source[i + 1] !== '.') {
          hasDot = true;
          numStr += c;
          i += 1;
        } else {
          break;
        }
      }
      tokens.push({ type: 'NUMBER', value: numStr, line });
      continue;
    }

    // Identifiers / keywords
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      let ident = '';
      while (i < len) {
        const c = source[i];
        if (
          (c >= 'a' && c <= 'z') ||
          (c >= 'A' && c <= 'Z') ||
          (c >= '0' && c <= '9') ||
          c === '_'
        ) {
          ident += c;
          i += 1;
        } else {
          break;
        }
      }
      tokens.push({
        type: KEYWORDS.has(ident) ? 'KEYWORD' : 'IDENT',
        value: ident,
        line,
      });
      continue;
    }

    // Multi-char operators
    const two = source.slice(i, i + 2);
    if (two === '==' || two === '~=' || two === '!=' || two === '<=' || two === '>=' || two === '..') {
      tokens.push({ type: 'OP', value: two === '!=' ? '~=' : two, line });
      i += 2;
      continue;
    }

    // Single-char delimiters & operators
    switch (ch) {
      case '(':
        tokens.push({ type: 'LPAREN', value: ch, line });
        i += 1;
        break;
      case ')':
        tokens.push({ type: 'RPAREN', value: ch, line });
        i += 1;
        break;
      case '{':
        tokens.push({ type: 'LBRACE', value: ch, line });
        i += 1;
        break;
      case '}':
        tokens.push({ type: 'RBRACE', value: ch, line });
        i += 1;
        break;
      case '[':
        tokens.push({ type: 'LBRACKET', value: ch, line });
        i += 1;
        break;
      case ']':
        tokens.push({ type: 'RBRACKET', value: ch, line });
        i += 1;
        break;
      case ',':
        tokens.push({ type: 'COMMA', value: ch, line });
        i += 1;
        break;
      case '.':
        tokens.push({ type: 'DOT', value: ch, line });
        i += 1;
        break;
      case ':':
        tokens.push({ type: 'COLON', value: ch, line });
        i += 1;
        break;
      case ';':
        tokens.push({ type: 'SEMICOLON', value: ch, line });
        i += 1;
        break;
      case '=':
      case '+':
      case '-':
      case '*':
      case '/':
      case '%':
      case '^':
      case '<':
      case '>':
      case '#':
        tokens.push({ type: 'OP', value: ch, line });
        i += 1;
        break;
      default:
        throw new ScriptSyntaxError(`Linha ${line}: caractere inesperado "${ch}".`);
    }
  }

  tokens.push({ type: 'EOF', value: '', line });
  return tokens;
}

// ============================================================================
// AST Definitions
// ============================================================================
type Expr =
  | { kind: 'literal'; value: number | string | boolean | null }
  | { kind: 'ident'; name: string }
  | { kind: 'table'; entries: Array<{ key?: string; value: Expr }> }
  | { kind: 'unary'; op: string; expr: Expr }
  | { kind: 'binary'; op: string; left: Expr; right: Expr }
  | { kind: 'member'; object: Expr; property: string }
  | { kind: 'index'; object: Expr; index: Expr }
  | { kind: 'call'; callee: Expr; args: Expr[]; callId: number }
  | { kind: 'methodCall'; object: Expr; method: string; args: Expr[] };

type Stmt =
  | { kind: 'assign'; isLocal: boolean; name: string; value: Expr | null }
  | { kind: 'expr'; expr: Expr }
  | {
      kind: 'if';
      branches: Array<{ test: Expr; body: Stmt[] }>;
      elseBody: Stmt[];
    }
  | {
      kind: 'forNum';
      varName: string;
      start: Expr;
      stop: Expr;
      step: Expr | null;
      body: Stmt[];
    }
  | {
      kind: 'while';
      test: Expr;
      body: Stmt[];
    }
  | {
      kind: 'funcDecl';
      isLocal: boolean;
      name: string;
      params: string[];
      body: Stmt[];
    }
  | {
      kind: 'return';
      value: Expr | null;
    }
  | {
      kind: 'break';
    };

class Parser {
  private tokens: Token[];
  private pos = 0;
  private callCounter = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private advance(): Token {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos += 1;
    return tok;
  }

  private match(type: TokenType, value?: string): boolean {
    const tok = this.peek();
    if (tok.type !== type) return false;
    if (value !== undefined && tok.value !== value) return false;
    this.advance();
    return true;
  }

  private expect(type: TokenType, value?: string): Token {
    const tok = this.peek();
    if (tok.type !== type || (value !== undefined && tok.value !== value)) {
      throw new ScriptSyntaxError(
        `Linha ${tok.line}: esperado "${value ?? type}", encontrado "${tok.value || tok.type}".`,
      );
    }
    return this.advance();
  }

  public parseProgram(): Stmt[] {
    const stmts: Stmt[] = [];
    while (this.peek().type !== 'EOF') {
      if (this.match('SEMICOLON')) continue;
      stmts.push(this.parseStatement());
    }
    return stmts;
  }

  private parseBlock(stopKeywords: Set<string>): Stmt[] {
    const stmts: Stmt[] = [];
    while (this.peek().type !== 'EOF') {
      if (this.peek().type === 'KEYWORD' && stopKeywords.has(this.peek().value)) {
        break;
      }
      if (this.match('SEMICOLON')) continue;
      stmts.push(this.parseStatement());
    }
    return stmts;
  }

  private parseStatement(): Stmt {
    const tok = this.peek();

    if (tok.type === 'KEYWORD' && tok.value === 'local') {
      this.advance();
      if (this.peek().type === 'KEYWORD' && this.peek().value === 'function') {
        return this.parseFunctionDecl(true);
      }
      const nameTok = this.expect('IDENT');
      // Support `local a, b = ...` or `local a` without initializer
      if (this.match('OP', '=')) {
        const value = this.parseExpression();
        return { kind: 'assign', isLocal: true, name: nameTok.value, value };
      }
      return { kind: 'assign', isLocal: true, name: nameTok.value, value: null };
    }

    if (tok.type === 'KEYWORD' && tok.value === 'function') {
      return this.parseFunctionDecl(false);
    }

    if (tok.type === 'KEYWORD' && tok.value === 'if') {
      return this.parseIfStatement();
    }

    if (tok.type === 'KEYWORD' && tok.value === 'for') {
      return this.parseForStatement();
    }

    if (tok.type === 'KEYWORD' && tok.value === 'while') {
      return this.parseWhileStatement();
    }

    if (tok.type === 'KEYWORD' && tok.value === 'return') {
      this.advance();
      const next = this.peek();
      if (
        next.type === 'EOF' ||
        next.type === 'SEMICOLON' ||
        (next.type === 'KEYWORD' &&
          (next.value === 'end' || next.value === 'else' || next.value === 'elseif'))
      ) {
        return { kind: 'return', value: null };
      }
      return { kind: 'return', value: this.parseExpression() };
    }

    if (tok.type === 'KEYWORD' && tok.value === 'break') {
      this.advance();
      return { kind: 'break' };
    }

    // Assignment: ident = expr
    if (tok.type === 'IDENT' && this.peek(1).type === 'OP' && this.peek(1).value === '=') {
      const nameTok = this.advance();
      this.advance(); // '='
      const value = this.parseExpression();
      return { kind: 'assign', isLocal: false, name: nameTok.value, value };
    }

    const expr = this.parseExpression();
    return { kind: 'expr', expr };
  }

  private parseFunctionDecl(isLocal: boolean): Stmt {
    this.expect('KEYWORD', 'function');
    const nameTok = this.expect('IDENT');
    this.expect('LPAREN');
    const params: string[] = [];
    if (!this.match('RPAREN')) {
      do {
        params.push(this.expect('IDENT').value);
      } while (this.match('COMMA'));
      this.expect('RPAREN');
    }
    const body = this.parseBlock(new Set(['end']));
    this.expect('KEYWORD', 'end');
    return { kind: 'funcDecl', isLocal, name: nameTok.value, params, body };
  }

  private parseForStatement(): Stmt {
    this.expect('KEYWORD', 'for');
    const varTok = this.expect('IDENT');
    this.expect('OP', '=');
    const start = this.parseExpression();
    this.expect('COMMA');
    const stop = this.parseExpression();
    let step: Expr | null = null;
    if (this.match('COMMA')) {
      step = this.parseExpression();
    }
    this.expect('KEYWORD', 'do');
    const body = this.parseBlock(new Set(['end']));
    this.expect('KEYWORD', 'end');
    return { kind: 'forNum', varName: varTok.value, start, stop, step, body };
  }

  private parseWhileStatement(): Stmt {
    this.expect('KEYWORD', 'while');
    const test = this.parseExpression();
    this.expect('KEYWORD', 'do');
    const body = this.parseBlock(new Set(['end']));
    this.expect('KEYWORD', 'end');
    return { kind: 'while', test, body };
  }

  private parseIfStatement(): Stmt {
    this.expect('KEYWORD', 'if');
    const branches: Array<{ test: Expr; body: Stmt[] }> = [];
    const firstTest = this.parseExpression();
    this.expect('KEYWORD', 'then');
    const stopSet = new Set(['elseif', 'else', 'end']);
    const firstBody = this.parseBlock(stopSet);
    branches.push({ test: firstTest, body: firstBody });

    while (this.match('KEYWORD', 'elseif')) {
      const test = this.parseExpression();
      this.expect('KEYWORD', 'then');
      const body = this.parseBlock(stopSet);
      branches.push({ test, body });
    }

    let elseBody: Stmt[] = [];
    if (this.match('KEYWORD', 'else')) {
      elseBody = this.parseBlock(new Set(['end']));
    }
    this.expect('KEYWORD', 'end');

    return { kind: 'if', branches, elseBody };
  }

  private parseExpression(): Expr {
    return this.parseOr();
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.match('KEYWORD', 'or')) {
      const right = this.parseAnd();
      left = { kind: 'binary', op: 'or', left, right };
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseComparison();
    while (this.match('KEYWORD', 'and')) {
      const right = this.parseComparison();
      left = { kind: 'binary', op: 'and', left, right };
    }
    return left;
  }

  private parseComparison(): Expr {
    let left = this.parseConcat();
    while (
      this.peek().type === 'OP' &&
      (this.peek().value === '==' ||
        this.peek().value === '~=' ||
        this.peek().value === '<' ||
        this.peek().value === '<=' ||
        this.peek().value === '>' ||
        this.peek().value === '>=')
    ) {
      const op = this.advance().value;
      const right = this.parseConcat();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseConcat(): Expr {
    let left = this.parseAdditive();
    while (this.match('OP', '..')) {
      const right = this.parseAdditive();
      left = { kind: 'binary', op: '..', left, right };
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    while (this.peek().type === 'OP' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.advance().value;
      const right = this.parseMultiplicative();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    while (
      this.peek().type === 'OP' &&
      (this.peek().value === '*' ||
        this.peek().value === '/' ||
        this.peek().value === '%' ||
        this.peek().value === '^')
    ) {
      const op = this.advance().value;
      const right = this.parseUnary();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.match('KEYWORD', 'not')) {
      return { kind: 'unary', op: 'not', expr: this.parseUnary() };
    }
    if (this.match('OP', '-')) {
      return { kind: 'unary', op: '-', expr: this.parseUnary() };
    }
    if (this.match('OP', '#')) {
      return { kind: 'unary', op: '#', expr: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();

    while (true) {
      if (this.match('DOT')) {
        const prop = this.expect('IDENT').value;
        expr = { kind: 'member', object: expr, property: prop };
      } else if (this.match('LBRACKET')) {
        const idx = this.parseExpression();
        this.expect('RBRACKET');
        expr = { kind: 'index', object: expr, index: idx };
      } else if (this.match('COLON')) {
        const method = this.expect('IDENT').value;
        const args = this.parseCallArgs();
        expr = { kind: 'methodCall', object: expr, method, args };
      } else if (this.peek().type === 'LPAREN' || this.peek().type === 'LBRACE') {
        const args = this.parseCallArgs();
        expr = { kind: 'call', callee: expr, args, callId: ++this.callCounter };
      } else {
        break;
      }
    }

    return expr;
  }

  private parseCallArgs(): Expr[] {
    if (this.peek().type === 'LBRACE') {
      return [this.parseTable()];
    }
    this.expect('LPAREN');
    const args: Expr[] = [];
    if (!this.match('RPAREN')) {
      do {
        args.push(this.parseExpression());
      } while (this.match('COMMA'));
      this.expect('RPAREN');
    }
    return args;
  }

  private parseTable(): Expr {
    this.expect('LBRACE');
    const entries: Array<{ key?: string; value: Expr }> = [];

    while (this.peek().type !== 'RBRACE' && this.peek().type !== 'EOF') {
      if (this.peek().type === 'IDENT' && this.peek(1).type === 'OP' && this.peek(1).value === '=') {
        const key = this.advance().value;
        this.advance(); // '='
        const value = this.parseExpression();
        entries.push({ key, value });
      } else {
        const value = this.parseExpression();
        entries.push({ value });
      }
      if (!this.match('COMMA') && !this.match('SEMICOLON')) {
        break;
      }
    }

    this.expect('RBRACE');
    return { kind: 'table', entries };
  }

  private parsePrimary(): Expr {
    const tok = this.peek();

    if (tok.type === 'NUMBER') {
      this.advance();
      return { kind: 'literal', value: Number(tok.value) };
    }
    if (tok.type === 'STRING') {
      this.advance();
      return { kind: 'literal', value: tok.value };
    }
    if (tok.type === 'KEYWORD') {
      if (tok.value === 'true') {
        this.advance();
        return { kind: 'literal', value: true };
      }
      if (tok.value === 'false') {
        this.advance();
        return { kind: 'literal', value: false };
      }
      if (tok.value === 'nil') {
        this.advance();
        return { kind: 'literal', value: null };
      }
    }
    if (tok.type === 'IDENT') {
      this.advance();
      return { kind: 'ident', name: tok.value };
    }
    if (tok.type === 'LBRACE') {
      return this.parseTable();
    }
    if (this.match('LPAREN')) {
      const inner = this.parseExpression();
      this.expect('RPAREN');
      return inner;
    }

    throw new ScriptSyntaxError(
      `Linha ${tok.line}: expressão inválida próximo a "${tok.value || tok.type}".`,
    );
  }
}

// ============================================================================
// Runtime Value & Series Sandbox
// ============================================================================
type RuntimeVal =
  | number
  | string
  | boolean
  | null
  | SeriesHandle
  | Record<string, unknown>
  | RuntimeVal[];

class SeriesHandle {
  public values: Array<RuntimeVal>;
  constructor(initial: Array<RuntimeVal> = []) {
    this.values = initial;
  }
  public getAt(barIdx: number, lookback = 0): RuntimeVal {
    const idx = barIdx - lookback;
    if (idx < 0 || idx >= this.values.length) return null;
    const v = this.values[idx];
    return v === undefined ? null : v;
  }
  public setAt(barIdx: number, val: RuntimeVal): void {
    this.values[barIdx] = val;
  }
}

function isTruthy(val: RuntimeVal): boolean {
  return val !== false && val !== null && val !== undefined;
}

function toNum(val: RuntimeVal): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return null;
}

function resolveVal(val: RuntimeVal, barIdx: number): RuntimeVal {
  if (val instanceof SeriesHandle) {
    return val.getAt(barIdx, 0);
  }
  return val;
}

function classifyShape(name: string, text: string): {
  kind: 'signal' | 'pattern' | 'result';
  direction?: SignalDirection;
} {
  const combined = `${name} ${text}`.toUpperCase();
  if (/\b(WIN|LOSS|EMP|EMPATE)\b/.test(combined)) {
    return { kind: 'result' };
  }
  if (/\b(ENGOLFO|MARTELO|ESTRELA|PINBAR|DOJI|HARAMI)\b/.test(combined)) {
    return { kind: 'pattern' };
  }
  if (/\b(CALL|COMPRA|BUY|UP)\b/.test(combined)) {
    return { kind: 'signal', direction: 'CALL' };
  }
  if (/\b(PUT|VENDA|SELL|DOWN)\b/.test(combined)) {
    return { kind: 'signal', direction: 'PUT' };
  }
  return { kind: 'pattern' };
}

const BUILTIN_ENUMS: Record<string, Record<string, string | number>> = {
  input: {
    integer: 'integer',
    double: 'double',
    boolean: 'boolean',
    string_selection: 'string_selection',
    color: 'color',
    line_width: 'line_width',
  },
  shape_style: {
    arrowup: 'arrowup',
    arrowdown: 'arrowdown',
    triangleup: 'triangleup',
    triangledown: 'triangledown',
    circle: 'circle',
    cross: 'cross',
    square: 'square',
    diamond: 'diamond',
    flag: 'flag',
  },
  shape_size: {
    auto: 'auto',
    tiny: 'tiny',
    small: 'small',
    normal: 'normal',
    large: 'large',
    huge: 'huge',
  },
  shape_location: {
    abovebar: 'abovebar',
    belowbar: 'belowbar',
    top: 'top',
    bottom: 'bottom',
    absolute: 'absolute',
  },
};

export interface QuadCodeEvalOptions {
  /**
   * Number of confirmed CLOSED candles in `candles`.
   * When `closedBarCount < candles.length`, the trailing candle(s) are still forming:
   * the script still runs across all bars so `offset = -1` confirmed-close scripts fire immediately
   * on candle rollover, while ANY shape targeting a forming bar (`barIndex >= closedBarCount`) is
   * filtered out and plot values on forming bars are nulled so nothing paints prematurely.
   */
  closedBarCount?: number;
}

function formatMetricNumber(val: RuntimeVal, decimals = 2): string | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  return val.toFixed(decimals);
}

function humanizeLuaVarName(name: string): string {
  const map: Record<string, string> = {
    volatilidade_ok: 'Volatilidade dentro do filtro ATR',
    volume_ok: 'Volume acima da média',
    tend_alta: 'Tendência macro de alta (EMA 21 > 50 > 200)',
    tend_baixa: 'Tendência macro de baixa (EMA 21 < 50 < 200)',
    inclinacao_alta: 'Inclinação positiva da EMA 21',
    inclinacao_baixa: 'Inclinação negativa da EMA 21',
    local_compra_ok: 'Região de compra favorável (Suporte / BB)',
    local_venda_ok: 'Região de venda favorável (Resistência / BB)',
    momento_compra: 'Momento comprador (RSI / BB%)',
    momento_venda: 'Momento vendedor (RSI / BB%)',
    gatilho_compra: 'Gatilho de Price Action comprador',
    gatilho_venda: 'Gatilho de Price Action vendedor',
    engolfo_alta: 'Padrão Engolfo de Alta',
    engolfo_baixa: 'Padrão Engolfo de Baixa',
    martelo: 'Padrão Martelo (rejeição de fundo)',
    estrela: 'Padrão Estrela Cadente (rejeição de topo)',
    pullback_compra: 'Pullback comprador na EMA 21',
    pullback_venda: 'Pullback vendedor na EMA 21',
    forca_alta: 'Vela de força compradora',
    forca_baixa: 'Vela de força vendedora',
    cruzou_alta: 'Cruzamento de alta das EMAs',
    cruzou_baixa: 'Cruzamento de baixa das EMAs',
    cond_call: 'Condição completa de CALL',
    cond_put: 'Condição completa de PUT',
    sinal_call: 'Sinal CALL confirmado',
    sinal_put: 'Sinal PUT confirmado',
  };
  if (map[name]) return map[name];
  return name
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function buildQuadCodeConditionsSummary(
  vars: Record<string, RuntimeVal>,
  closedCandle: Candle | undefined,
  signalDirection: SignalDirection | null,
  strategyLabel: string,
): ClosedCandleConditionsSummary | null {
  if (!closedCandle) return null;

  const diff = closedCandle.close - closedCandle.open;
  const candleDirection = Math.abs(diff) < 1e-9 ? 'DOJI' : diff > 0 ? 'BULL' : 'BEAR';

  const rsiDetail =
    formatMetricNumber(vars.rsi_val ?? vars.rsi ?? vars.rsi14, 1) !== undefined
      ? `RSI: ${formatMetricNumber(vars.rsi_val ?? vars.rsi ?? vars.rsi14, 1)}`
      : undefined;
  const bbDetail =
    formatMetricNumber(vars.bb_pct ?? vars.bb_pos, 2) !== undefined
      ? `BB%: ${formatMetricNumber(vars.bb_pct ?? vars.bb_pos, 2)}`
      : undefined;
  const scoreCallNum = typeof vars.score_call === 'number' ? vars.score_call : typeof vars.pontos_call === 'number' ? vars.pontos_call : null;
  const scorePutNum = typeof vars.score_put === 'number' ? vars.score_put : typeof vars.pontos_put === 'number' ? vars.pontos_put : null;

  const sharedConditions: StrategyConditionItem[] = [];
  const callConditions: StrategyConditionItem[] = [];
  const putConditions: StrategyConditionItem[] = [];
  const seen = new Set<string>();

  const pushVar = (
    target: StrategyConditionItem[],
    key: string,
    side: 'CALL' | 'PUT' | 'BOTH',
    detail?: string,
  ) => {
    if (seen.has(key) || !(key in vars)) return;
    const raw = vars[key];
    if (typeof raw !== 'boolean') return;
    seen.add(key);
    target.push({
      id: key,
      label: humanizeLuaVarName(key),
      met: raw,
      detail,
      side,
    });
  };

  // Canonical shared filters (e.g. Confluencia V3 / V4 / custom filters)
  pushVar(sharedConditions, 'volatilidade_ok', 'BOTH');
  pushVar(sharedConditions, 'volume_ok', 'BOTH');

  // Canonical CALL conditions
  pushVar(callConditions, 'tend_alta', 'CALL');
  pushVar(callConditions, 'inclinacao_alta', 'CALL');
  pushVar(callConditions, 'local_compra_ok', 'CALL', bbDetail);
  pushVar(callConditions, 'momento_compra', 'CALL', [rsiDetail, bbDetail].filter(Boolean).join(' · ') || undefined);
  pushVar(callConditions, 'gatilho_compra', 'CALL');
  pushVar(callConditions, 'cruzou_alta', 'CALL', rsiDetail);

  // Canonical PUT conditions
  pushVar(putConditions, 'tend_baixa', 'PUT');
  pushVar(putConditions, 'inclinacao_baixa', 'PUT');
  pushVar(putConditions, 'local_venda_ok', 'PUT', bbDetail);
  pushVar(putConditions, 'momento_venda', 'PUT', [rsiDetail, bbDetail].filter(Boolean).join(' · ') || undefined);
  pushVar(putConditions, 'gatilho_venda', 'PUT');
  pushVar(putConditions, 'cruzou_baixa', 'PUT', rsiDetail);

  // Add price action trigger details if gatilho_compra / gatilho_venda are met
  const callPatterns: string[] = [];
  if (vars.engolfo_alta === true) callPatterns.push('Engolfo de Alta');
  if (vars.martelo === true) callPatterns.push('Martelo');
  if (vars.pullback_compra === true) callPatterns.push('Pullback');
  if (vars.forca_alta === true) callPatterns.push('Força Alta');
  if (callPatterns.length > 0) {
    const gc = callConditions.find((c) => c.id === 'gatilho_compra');
    if (gc) gc.detail = callPatterns.join(', ');
  }

  const putPatterns: string[] = [];
  if (vars.engolfo_baixa === true) putPatterns.push('Engolfo de Baixa');
  if (vars.estrela === true) putPatterns.push('Estrela Cadente');
  if (vars.pullback_venda === true) putPatterns.push('Pullback');
  if (vars.forca_baixa === true) putPatterns.push('Força Baixa');
  if (putPatterns.length > 0) {
    const gp = putConditions.find((c) => c.id === 'gatilho_venda');
    if (gp) gp.detail = putPatterns.join(', ');
  }

  // Generic discovery for custom scripts (e.g. CONFLUENCIA V4 AUTO) with additional boolean flags
  const ignorePattern =
    /^(mostrar_|usar_|modo_|cor_|win_|loss_|emp_|sinal_.*_plot|sinal_call$|sinal_put$|engolfo_|martelo$|estrela$|pullback_|forca_|corpo_|pavio_|vela_|is_)/i;
  for (const [k, v] of Object.entries(vars)) {
    if (seen.has(k) || typeof v !== 'boolean' || ignorePattern.test(k)) continue;
    const lower = k.toLowerCase();
    const isConditionLike =
      /(ok|filtro|tend|inclin|local|moment|gatilh|volat|volume|cond|cruz|alta|baixa|compra|venda|call|put|rsi|ema|sma|bb|macd|adx|atr|score|conflu|suporte|resist|pullback|break)/i.test(
        lower,
      );
    if (!isConditionLike) continue;

    if (/(call|compra|alta|bull|long|buy)/i.test(lower) && !/(put|venda|baixa|bear|short|sell)/i.test(lower)) {
      if (callConditions.length < 10) {
        pushVar(callConditions, k, 'CALL');
      }
    } else if (/(put|venda|baixa|bear|short|sell)/i.test(lower) && !/(call|compra|alta|bull|long|buy)/i.test(lower)) {
      if (putConditions.length < 10) {
        pushVar(putConditions, k, 'PUT');
      }
    } else if (sharedConditions.length < 6) {
      pushVar(sharedConditions, k, 'BOTH');
    }
  }

  // Fallback for minimal scripts (like EMA+RSI where only cond_call / cond_put exist)
  if (callConditions.length === 0 && 'cond_call' in vars) {
    pushVar(callConditions, 'cond_call', 'CALL', rsiDetail);
  }
  if (putConditions.length === 0 && 'cond_put' in vars) {
    pushVar(putConditions, 'cond_put', 'PUT', rsiDetail);
  }
  if (callConditions.length === 0 && 'sinal_call' in vars) {
    pushVar(callConditions, 'sinal_call', 'CALL', rsiDetail);
  }
  if (putConditions.length === 0 && 'sinal_put' in vars) {
    pushVar(putConditions, 'sinal_put', 'PUT', rsiDetail);
  }

  // If script tracks numeric score_call / score_put (common in CONFLUENCIA V4 AUTO)
  if (scoreCallNum !== null) {
    const minScore =
      typeof vars.min_score === 'number'
        ? vars.min_score
        : typeof vars.score_min === 'number'
          ? vars.score_min
          : typeof vars.pontuacao_minima === 'number'
            ? vars.pontuacao_minima
            : null;
    callConditions.push({
      id: 'score_call_metric',
      label: 'Pontuação de confluência CALL',
      met: minScore !== null ? scoreCallNum >= minScore : signalDirection === 'CALL',
      detail: minScore !== null ? `${scoreCallNum} / ${minScore} pts` : `${scoreCallNum} pts`,
      side: 'CALL',
    });
  }
  if (scorePutNum !== null) {
    const minScore =
      typeof vars.min_score === 'number'
        ? vars.min_score
        : typeof vars.score_min === 'number'
          ? vars.score_min
          : typeof vars.pontuacao_minima === 'number'
            ? vars.pontuacao_minima
            : null;
    putConditions.push({
      id: 'score_put_metric',
      label: 'Pontuação de confluência PUT',
      met: minScore !== null ? scorePutNum >= minScore : signalDirection === 'PUT',
      detail: minScore !== null ? `${scorePutNum} / ${minScore} pts` : `${scorePutNum} pts`,
      side: 'PUT',
    });
  }

  if (
    sharedConditions.length === 0 &&
    callConditions.length === 0 &&
    putConditions.length === 0
  ) {
    return {
      candleTo: closedCandle.to,
      candleDirection,
      signalDirection,
      strategyLabel,
      callMetCount: signalDirection === 'CALL' ? 1 : 0,
      callTotalCount: 1,
      putMetCount: signalDirection === 'PUT' ? 1 : 0,
      putTotalCount: 1,
      sharedConditions: [],
      callConditions: [
        {
          id: 'script_call',
          label: 'Critério do script para CALL',
          met: signalDirection === 'CALL',
          detail: rsiDetail,
          side: 'CALL',
        },
      ],
      putConditions: [
        {
          id: 'script_put',
          label: 'Critério do script para PUT',
          met: signalDirection === 'PUT',
          detail: rsiDetail,
          side: 'PUT',
        },
      ],
    };
  }

  const sharedMet = sharedConditions.filter((c) => c.met).length;
  return {
    candleTo: closedCandle.to,
    candleDirection,
    signalDirection,
    strategyLabel,
    callMetCount: sharedMet + callConditions.filter((c) => c.met).length,
    callTotalCount: sharedConditions.length + callConditions.length,
    putMetCount: sharedMet + putConditions.filter((c) => c.met).length,
    putTotalCount: sharedConditions.length + putConditions.length,
    sharedConditions,
    callConditions,
    putConditions,
  };
}

export function evaluateQuadCodeScript(
  source: string,
  candles: Candle[],
  options?: QuadCodeEvalOptions,
): ScriptEvaluationResult {
  if (!source || !source.trim()) {
    return {
      ok: false,
      error: 'O código do script está vazio.',
      instrumentName: 'Script QuadCode',
      shortName: 'SCRIPT',
      inputCount: 0,
      latestSignal: null,
      latestSignalName: null,
      latestSignalBarIndex: null,
      plots: [],
      shapes: [],
      summary: {
        barsEvaluated: 0,
        totalCalls: 0,
        totalPuts: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        latestPattern: null,
      },
    };
  }

  if (source.length > MAX_SCRIPT_CHARS) {
    return {
      ok: false,
      error: `Script excede o limite de segurança de ${MAX_SCRIPT_CHARS} caracteres.`,
      instrumentName: 'Script QuadCode',
      shortName: 'SCRIPT',
      inputCount: 0,
      latestSignal: null,
      latestSignalName: null,
      latestSignalBarIndex: null,
      plots: [],
      shapes: [],
      summary: {
        barsEvaluated: 0,
        totalCalls: 0,
        totalPuts: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        latestPattern: null,
      },
    };
  }

  let ast: Stmt[];
  try {
    const tokens = tokenize(source);
    const parser = new Parser(tokens);
    ast = parser.parseProgram();
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Erro de sintaxe ao interpretar script QuadCode.',
      instrumentName: 'Script QuadCode',
      shortName: 'SCRIPT',
      inputCount: 0,
      latestSignal: null,
      latestSignalName: null,
      latestSignalBarIndex: null,
      plots: [],
      shapes: [],
      summary: {
        barsEvaluated: 0,
        totalCalls: 0,
        totalPuts: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        latestPattern: null,
      },
    };
  }

  const barCount = candles.length;
  let instrumentName = 'Script QuadCode';
  let shortName = 'SCRIPT';
  let inputCount = 0;

  // Built-in OHLCV & True Range / Time series
  const openSeries = new SeriesHandle(candles.map((c) => c.open));
  const highSeries = new SeriesHandle(candles.map((c) => c.high));
  const lowSeries = new SeriesHandle(candles.map((c) => c.low));
  const closeSeries = new SeriesHandle(candles.map((c) => c.close));
  const volumeSeries = new SeriesHandle(candles.map((c) => (typeof c.volume === 'number' ? c.volume : null)));
  const hl2Series = new SeriesHandle(candles.map((c) => (c.high + c.low) / 2));
  const hlc3Series = new SeriesHandle(candles.map((c) => (c.high + c.low + c.close) / 3));
  const ohlc4Series = new SeriesHandle(candles.map((c) => (c.open + c.high + c.low + c.close) / 4));
  const trSeries = new SeriesHandle(
    candles.map((c, idx) => {
      const hl = c.high - c.low;
      if (idx === 0) return hl;
      const prevClose = candles[idx - 1].close;
      return Math.max(hl, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
    }),
  );
  const timeSeries = new SeriesHandle(candles.map((c) => c.to));

  // Global variable series storage (every top-level var stores per-bar history so var[1] works!)
  const globalSeries = new Map<string, SeriesHandle>();
  const ownedGlobalSeries = new Set<string>();
  // Top-level local series storage so `local x = ...; x[1]` ALSO works faithfully across bars!
  const topLocalSeries = new Map<string, SeriesHandle>();
  const ownedTopLocalSeries = new Set<string>();
  // User-defined Lua functions
  const userFunctions = new Map<string, { params: string[]; body: Stmt[] }>();
  // Persistent state per callId for stateful indicator functions (ema, sma, rma, rsi, stdev, highest, lowest, make_series, etc.)
  const callState = new Map<number, Record<string, unknown>>();
  const plotMap = new Map<string, ScriptPlotLine>();
  const shapes: ScriptShapeEvent[] = [];

  const effectiveClosedCount =
    options?.closedBarCount !== undefined
      ? Math.max(0, Math.min(barCount, Math.floor(options.closedBarCount)))
      : barCount;
  const lastClosedIdx = effectiveClosedCount - 1;
  let closedBarVars: Record<string, RuntimeVal> = {};

  let stepCount = 0;

  const ensureStepBudget = () => {
    stepCount += 1;
    if (stepCount > MAX_EXECUTION_STEPS) {
      throw new Error('Limite máximo de passos de execução atingido no sandbox.');
    }
  };

  // Helper to get/compute indicator state per bar
  const evalIndicator = (
    fnName: string,
    callId: number,
    args: RuntimeVal[],
    barIdx: number,
  ): RuntimeVal => {
    const rawSeriesArg = args[0];
    const currentVal = toNum(resolveVal(rawSeriesArg, barIdx));
    const period = Math.max(1, Math.floor(toNum(resolveVal(args[1] ?? 1, barIdx)) ?? 1));

    let st = callState.get(callId);
    if (!st) {
      st = {
        history: [] as Array<number | null>,
        out: new SeriesHandle([]),
        emaPrev: null as number | null,
        emaSum: 0,
        emaCount: 0,
        rmaPrev: null as number | null,
        rmaSum: 0,
        rmaCount: 0,
        rsiPrevSrc: null as number | null,
        rsiAvgGain: null as number | null,
        rsiAvgLoss: null as number | null,
        rsiGainSum: 0,
        rsiLossSum: 0,
        rsiCount: 0,
      };
      callState.set(callId, st);
    }

    const history = st.history as Array<number | null>;
    const out = st.out as SeriesHandle;
    history[barIdx] = currentVal;

    if (fnName === 'ema') {
      if (currentVal !== null) {
        if (st.emaPrev === null) {
          st.emaSum = (st.emaSum as number) + currentVal;
          st.emaCount = (st.emaCount as number) + 1;
          if ((st.emaCount as number) === period) {
            st.emaPrev = (st.emaSum as number) / period;
          }
        } else {
          const k = 2 / (period + 1);
          st.emaPrev = currentVal * k + (st.emaPrev as number) * (1 - k);
        }
      }
      out.setAt(barIdx, st.emaPrev as number | null);
      return out;
    }

    if (fnName === 'rma') {
      if (currentVal !== null) {
        if (st.rmaPrev === null) {
          st.rmaSum = (st.rmaSum as number) + currentVal;
          st.rmaCount = (st.rmaCount as number) + 1;
          if ((st.rmaCount as number) === period) {
            st.rmaPrev = (st.rmaSum as number) / period;
          }
        } else {
          const alpha = 1 / period;
          st.rmaPrev = alpha * currentVal + (1 - alpha) * (st.rmaPrev as number);
        }
      }
      out.setAt(barIdx, st.rmaPrev as number | null);
      return out;
    }

    if (fnName === 'sma') {
      if (barIdx + 1 < period) {
        out.setAt(barIdx, null);
        return out;
      }
      let sum = 0;
      let valid = 0;
      for (let k = barIdx - period + 1; k <= barIdx; k++) {
        const v = history[k];
        if (v !== null && v !== undefined) {
          sum += v;
          valid += 1;
        }
      }
      out.setAt(barIdx, valid === period ? sum / period : null);
      return out;
    }

    if (fnName === 'stdev') {
      if (barIdx + 1 < period) {
        out.setAt(barIdx, null);
        return out;
      }
      let sum = 0;
      let valid = 0;
      for (let k = barIdx - period + 1; k <= barIdx; k++) {
        const v = history[k];
        if (v !== null && v !== undefined) {
          sum += v;
          valid += 1;
        }
      }
      if (valid < period) {
        out.setAt(barIdx, null);
        return out;
      }
      const mean = sum / period;
      let sqSum = 0;
      for (let k = barIdx - period + 1; k <= barIdx; k++) {
        const d = (history[k] as number) - mean;
        sqSum += d * d;
      }
      out.setAt(barIdx, Math.sqrt(sqSum / period));
      return out;
    }

    if (fnName === 'highest') {
      if (barIdx + 1 < period) {
        out.setAt(barIdx, null);
        return out;
      }
      let best = -Infinity;
      let found = false;
      for (let k = barIdx - period + 1; k <= barIdx; k++) {
        const v = history[k];
        if (v !== null && v !== undefined) {
          if (v > best) best = v;
          found = true;
        }
      }
      out.setAt(barIdx, found ? best : null);
      return out;
    }

    if (fnName === 'lowest') {
      if (barIdx + 1 < period) {
        out.setAt(barIdx, null);
        return out;
      }
      let best = Infinity;
      let found = false;
      for (let k = barIdx - period + 1; k <= barIdx; k++) {
        const v = history[k];
        if (v !== null && v !== undefined) {
          if (v < best) best = v;
          found = true;
        }
      }
      out.setAt(barIdx, found ? best : null);
      return out;
    }

    if (fnName === 'rsi') {
      let result: number | null = null;
      if (currentVal !== null) {
        if (st.rsiPrevSrc !== null) {
          const delta = currentVal - (st.rsiPrevSrc as number);
          const gain = delta > 0 ? delta : 0;
          const loss = delta < 0 ? -delta : 0;

          if (st.rsiAvgGain === null) {
            st.rsiGainSum = (st.rsiGainSum as number) + gain;
            st.rsiLossSum = (st.rsiLossSum as number) + loss;
            st.rsiCount = (st.rsiCount as number) + 1;
            if ((st.rsiCount as number) === period) {
              st.rsiAvgGain = (st.rsiGainSum as number) / period;
              st.rsiAvgLoss = (st.rsiLossSum as number) / period;
            }
          } else {
            st.rsiAvgGain = ((st.rsiAvgGain as number) * (period - 1) + gain) / period;
            st.rsiAvgLoss = ((st.rsiAvgLoss as number) * (period - 1) + loss) / period;
          }

          if (st.rsiAvgGain !== null && st.rsiAvgLoss !== null) {
            const ag = st.rsiAvgGain as number;
            const al = st.rsiAvgLoss as number;
            if (al === 0) result = ag === 0 ? 50 : 100;
            else {
              const rs = ag / al;
              result = 100 - 100 / (1 + rs);
            }
          }
        }
        st.rsiPrevSrc = currentVal;
      }
      out.setAt(barIdx, result);
      return out;
    }

    if (fnName === 'ssma') {
      if (currentVal !== null) {
        if (st.rmaPrev === null) {
          st.rmaSum = (st.rmaSum as number) + currentVal;
          st.rmaCount = (st.rmaCount as number) + 1;
          if ((st.rmaCount as number) === period) {
            st.rmaPrev = (st.rmaSum as number) / period;
          }
        } else {
          st.rmaPrev = ((st.rmaPrev as number) * (period - 1) + currentVal) / period;
        }
      }
      out.setAt(barIdx, st.rmaPrev as number | null);
      return out;
    }

    if (fnName === 'wma') {
      if (barIdx + 1 < period) {
        out.setAt(barIdx, null);
        return out;
      }
      let weightedSum = 0;
      let weightTotal = 0;
      let valid = 0;
      for (let k = 0; k < period; k++) {
        const v = history[barIdx - period + 1 + k];
        if (v !== null && v !== undefined) {
          const w = k + 1;
          weightedSum += v * w;
          weightTotal += w;
          valid += 1;
        }
      }
      out.setAt(barIdx, valid === period && weightTotal > 0 ? weightedSum / weightTotal : null);
      return out;
    }

    if (fnName === 'sum') {
      if (barIdx + 1 < period) {
        out.setAt(barIdx, null);
        return out;
      }
      let total = 0;
      let valid = 0;
      for (let k = barIdx - period + 1; k <= barIdx; k++) {
        const v = history[k];
        if (v !== null && v !== undefined) {
          total += v;
          valid += 1;
        }
      }
      out.setAt(barIdx, valid === period ? total : null);
      return out;
    }

    if (fnName === 'change') {
      const prevVal = barIdx >= period ? history[barIdx - period] : null;
      out.setAt(
        barIdx,
        currentVal !== null && prevVal !== null && prevVal !== undefined ? currentVal - prevVal : null,
      );
      return out;
    }

    if (fnName === 'rising' || fnName === 'falling') {
      if (barIdx < period || currentVal === null) {
        out.setAt(barIdx, false);
        return out;
      }
      let ok = true;
      for (let k = barIdx - period; k < barIdx; k++) {
        const v = history[k];
        if (v === null || v === undefined) {
          ok = false;
          break;
        }
        if (fnName === 'rising' ? !(currentVal > v) : !(currentVal < v)) {
          ok = false;
          break;
        }
      }
      out.setAt(barIdx, ok);
      return out;
    }

    if (fnName === 'fixnan') {
      if (currentVal !== null) {
        st.emaPrev = currentVal;
      }
      out.setAt(barIdx, (st.emaPrev as number | null) ?? null);
      return out;
    }

    return null;
  };

  try {
    for (let barIdx = 0; barIdx < barCount; barIdx++) {
      const localScopes: Array<Map<string, RuntimeVal>> = [new Map<string, RuntimeVal>()];

      const lookupIdent = (name: string): RuntimeVal => {
        for (let s = localScopes.length - 1; s >= 0; s--) {
          if (localScopes[s].has(name)) return localScopes[s].get(name)!;
        }
        if (topLocalSeries.has(name)) return topLocalSeries.get(name)!;
        const series = globalSeries.get(name);
        if (series) return series;
        if (name === 'open') return openSeries;
        if (name === 'high') return highSeries;
        if (name === 'low') return lowSeries;
        if (name === 'close') return closeSeries;
        if (name === 'volume') return volumeSeries;
        if (name === 'hl2') return hl2Series;
        if (name === 'hlc3') return hlc3Series;
        if (name === 'ohlc4') return ohlc4Series;
        if (name === 'tr') return trSeries;
        if (name === 'time' || name === 'open_time' || name === 'close_time') return timeSeries;
        if (name === 'bar_index') return barIdx;
        if (name === 'is_last_bar') return barIdx === barCount - 1;
        if (name === 'is_first_bar') return barIdx === 0;
        if (BUILTIN_ENUMS[name]) return BUILTIN_ENUMS[name];
        if (name === 'math') {
          return {
            abs: (x: number) => Math.abs(x),
            max: (...xs: number[]) => Math.max(...xs),
            min: (...xs: number[]) => Math.min(...xs),
            sqrt: (x: number) => Math.sqrt(x),
            floor: (x: number) => Math.floor(x),
            ceil: (x: number) => Math.ceil(x),
            round: (x: number) => Math.round(x),
            log: (x: number) => Math.log(x),
            exp: (x: number) => Math.exp(x),
            pow: (a: number, b: number) => Math.pow(a, b),
          };
        }
        return null;
      };

      const evalExpr = (expr: Expr): RuntimeVal => {
        ensureStepBudget();

        switch (expr.kind) {
          case 'literal':
            return expr.value;

          case 'ident':
            return lookupIdent(expr.name);

          case 'table': {
            const obj: Record<string, RuntimeVal> = {};
            let arrIdx = 1;
            for (const entry of expr.entries) {
              const val = resolveVal(evalExpr(entry.value), barIdx);
              if (entry.key !== undefined) {
                obj[entry.key] = val;
              } else {
                obj[String(arrIdx++)] = val;
              }
            }
            return obj;
          }

          case 'unary': {
            const v = resolveVal(evalExpr(expr.expr), barIdx);
            if (expr.op === 'not') return !isTruthy(v);
            if (expr.op === '-') {
              const n = toNum(v);
              return n === null ? null : -n;
            }
            if (expr.op === '#') {
              if (typeof v === 'string') return v.length;
              if (Array.isArray(v)) return v.length;
              if (v && typeof v === 'object') return Object.keys(v).length;
              return 0;
            }
            return null;
          }

          case 'binary': {
            if (expr.op === 'and') {
              const l = resolveVal(evalExpr(expr.left), barIdx);
              if (!isTruthy(l)) return l;
              return resolveVal(evalExpr(expr.right), barIdx);
            }
            if (expr.op === 'or') {
              const l = resolveVal(evalExpr(expr.left), barIdx);
              if (isTruthy(l)) return l;
              return resolveVal(evalExpr(expr.right), barIdx);
            }

            const l = resolveVal(evalExpr(expr.left), barIdx);
            const r = resolveVal(evalExpr(expr.right), barIdx);

            if (expr.op === '==') return l === r;
            if (expr.op === '~=') return l !== r;
            if (expr.op === '..') return `${l ?? ''}${r ?? ''}`;

            const ln = toNum(l);
            const rn = toNum(r);
            if (ln === null || rn === null) {
              if (
                expr.op === '<' ||
                expr.op === '<=' ||
                expr.op === '>' ||
                expr.op === '>='
              ) {
                return false;
              }
              return null;
            }

            switch (expr.op) {
              case '+':
                return ln + rn;
              case '-':
                return ln - rn;
              case '*':
                return ln * rn;
              case '/':
                return rn === 0 ? null : ln / rn;
              case '%':
                return rn === 0 ? null : ln % rn;
              case '^':
                return Math.pow(ln, rn);
              case '<':
                return ln < rn;
              case '<=':
                return ln <= rn;
              case '>':
                return ln > rn;
              case '>=':
                return ln >= rn;
              default:
                return null;
            }
          }

          case 'member': {
            const obj = evalExpr(expr.object);
            if (obj && typeof obj === 'object' && !(obj instanceof SeriesHandle)) {
              return (obj as Record<string, RuntimeVal>)[expr.property] ?? null;
            }
            return null;
          }

          case 'index': {
            const target = evalExpr(expr.object);
            const idxVal = resolveVal(evalExpr(expr.index), barIdx);
            const lookback = toNum(idxVal);
            if (target instanceof SeriesHandle && lookback !== null) {
              return target.getAt(barIdx, Math.max(0, Math.floor(lookback)));
            }
            if (target && typeof target === 'object' && idxVal !== null) {
              return (target as Record<string, RuntimeVal>)[String(idxVal)] ?? null;
            }
            return null;
          }

          case 'methodCall': {
            const target = evalExpr(expr.object);
            const evalArgs = expr.args.map((a) => resolveVal(evalExpr(a), barIdx));
            if (target instanceof SeriesHandle && expr.method === 'set') {
              target.setAt(barIdx, evalArgs[0] ?? null);
              return null;
            }
            return null;
          }

          case 'call': {
            // Check named built-in functions
            if (expr.callee.kind === 'ident') {
              const fn = expr.callee.name;

              if (fn === 'instrument') {
                if (barIdx === 0 && expr.args[0]) {
                  const meta = evalExpr(expr.args[0]) as Record<string, RuntimeVal> | null;
                  if (meta && typeof meta === 'object') {
                    if (typeof meta.name === 'string' && meta.name.trim()) {
                      instrumentName = meta.name.trim();
                    }
                    if (typeof meta.short_name === 'string' && meta.short_name.trim()) {
                      shortName = meta.short_name.trim();
                    } else {
                      shortName = instrumentName.slice(0, 18).toUpperCase();
                    }
                  }
                }
                return null;
              }

              if (fn === 'input_group') {
                if (expr.args[0] && expr.args[0].kind === 'table') {
                  for (const entry of expr.args[0].entries) {
                    const val = resolveVal(evalExpr(entry.value), barIdx);
                    if (entry.key) {
                      if (barIdx === 0) inputCount += 1;
                      let ser = globalSeries.get(entry.key);
                      if (!ser) {
                        ser = new SeriesHandle([]);
                        globalSeries.set(entry.key, ser);
                      }
                      ser.setAt(barIdx, val);
                    }
                  }
                }
                return null;
              }

              if (fn === 'input') {
                // input(defaultVal, title, type, ...) -> returns defaultVal
                return expr.args[0] ? resolveVal(evalExpr(expr.args[0]), barIdx) : null;
              }

              if (fn === 'make_series') {
                let st = callState.get(expr.callId);
                if (!st) {
                  st = { series: new SeriesHandle([]) };
                  callState.set(expr.callId, st);
                }
                return st.series as SeriesHandle;
              }

              if (
                fn === 'ema' ||
                fn === 'sma' ||
                fn === 'rma' ||
                fn === 'ssma' ||
                fn === 'wma' ||
                fn === 'stdev' ||
                fn === 'rsi' ||
                fn === 'highest' ||
                fn === 'lowest' ||
                fn === 'sum' ||
                fn === 'change' ||
                fn === 'rising' ||
                fn === 'falling' ||
                fn === 'fixnan'
              ) {
                const evalArgs = expr.args.map((a) => evalExpr(a));
                return evalIndicator(fn, expr.callId, evalArgs, barIdx);
              }

              if (fn === 'atr') {
                const periodArg = expr.args[0] ? evalExpr(expr.args[0]) : 14;
                return evalIndicator('rma', expr.callId, [trSeries, periodArg], barIdx);
              }

              if (fn === 'nz') {
                const v = resolveVal(evalExpr(expr.args[0]), barIdx);
                if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) {
                  return expr.args[1] ? resolveVal(evalExpr(expr.args[1]), barIdx) : 0;
                }
                return v;
              }

              if (fn === 'na') {
                const v = resolveVal(evalExpr(expr.args[0]), barIdx);
                return v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v));
              }

              if (fn === 'crossover' || fn === 'crossunder' || fn === 'cross') {
                const aRaw = evalExpr(expr.args[0]);
                const bRaw = evalExpr(expr.args[1]);
                const aNow = toNum(resolveVal(aRaw, barIdx));
                const bNow = toNum(resolveVal(bRaw, barIdx));
                const aPrev = toNum(aRaw instanceof SeriesHandle ? aRaw.getAt(barIdx, 1) : aRaw);
                const bPrev = toNum(bRaw instanceof SeriesHandle ? bRaw.getAt(barIdx, 1) : bRaw);
                if (aNow === null || bNow === null || aPrev === null || bPrev === null) {
                  return false;
                }
                const crossedUp = aNow > bNow && aPrev <= bPrev;
                const crossedDown = aNow < bNow && aPrev >= bPrev;
                if (fn === 'crossover') return crossedUp;
                if (fn === 'crossunder') return crossedDown;
                return crossedUp || crossedDown;
              }

              if (fn === 'barssince') {
                const cond = isTruthy(resolveVal(evalExpr(expr.args[0]), barIdx));
                let st = callState.get(expr.callId);
                if (!st) {
                  st = { lastTrueBar: null as number | null };
                  callState.set(expr.callId, st);
                }
                if (cond) st.lastTrueBar = barIdx;
                return st.lastTrueBar === null ? null : barIdx - (st.lastTrueBar as number);
              }

              if (fn === 'valuewhen') {
                const cond = isTruthy(resolveVal(evalExpr(expr.args[0]), barIdx));
                const src = resolveVal(evalExpr(expr.args[1]), barIdx);
                const occ = Math.max(
                  0,
                  Math.floor(toNum(expr.args[2] ? resolveVal(evalExpr(expr.args[2]), barIdx) : 0) ?? 0),
                );
                let st = callState.get(expr.callId);
                if (!st) {
                  st = { matches: [] as RuntimeVal[] };
                  callState.set(expr.callId, st);
                }
                const matches = st.matches as RuntimeVal[];
                if (cond) matches.push(src);
                const idx = matches.length - 1 - occ;
                return idx >= 0 ? matches[idx] : null;
              }

              if (fn === 'iff') {
                const cond = resolveVal(evalExpr(expr.args[0]), barIdx);
                return isTruthy(cond)
                  ? resolveVal(evalExpr(expr.args[1]), barIdx)
                  : expr.args[2]
                    ? resolveVal(evalExpr(expr.args[2]), barIdx)
                    : null;
              }

              if (fn === 'abs') {
                const n = toNum(resolveVal(evalExpr(expr.args[0]), barIdx));
                return n === null ? null : Math.abs(n);
              }

              if (fn === 'round') {
                const n = toNum(resolveVal(evalExpr(expr.args[0]), barIdx));
                return n === null ? null : Math.round(n);
              }

              if (fn === 'tostring') {
                const v = resolveVal(evalExpr(expr.args[0]), barIdx);
                return v === null || v === undefined ? 'nil' : String(v);
              }

              if (fn === 'tonumber') {
                const v = resolveVal(evalExpr(expr.args[0]), barIdx);
                const n = Number(v);
                return Number.isFinite(n) ? n : null;
              }

              if (fn === 'max') {
                const nums = expr.args
                  .map((a) => toNum(resolveVal(evalExpr(a), barIdx)))
                  .filter((n): n is number => n !== null);
                return nums.length > 0 ? Math.max(...nums) : null;
              }

              if (fn === 'min') {
                const nums = expr.args
                  .map((a) => toNum(resolveVal(evalExpr(a), barIdx)))
                  .filter((n): n is number => n !== null);
                return nums.length > 0 ? Math.min(...nums) : null;
              }

              if (fn === 'rgba' || fn === 'rgb') {
                const r = toNum(resolveVal(evalExpr(expr.args[0]), barIdx)) ?? 255;
                const g = toNum(resolveVal(evalExpr(expr.args[1]), barIdx)) ?? 255;
                const b = toNum(resolveVal(evalExpr(expr.args[2]), barIdx)) ?? 255;
                const a = expr.args[3] ? toNum(resolveVal(evalExpr(expr.args[3]), barIdx)) ?? 1 : 1;
                return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${a})`;
              }

              if (fn === 'plot') {
                const val = toNum(resolveVal(evalExpr(expr.args[0]), barIdx));
                const nameVal = expr.args[1]
                  ? String(resolveVal(evalExpr(expr.args[1]), barIdx) ?? `Plot ${expr.callId}`)
                  : `Plot ${expr.callId}`;
                const colorVal = expr.args[2]
                  ? String(resolveVal(evalExpr(expr.args[2]), barIdx) ?? '#00E5FF')
                  : '#00E5FF';
                const widthVal = expr.args[3]
                  ? toNum(resolveVal(evalExpr(expr.args[3]), barIdx)) ?? 1.5
                  : 1.5;

                let line = plotMap.get(nameVal);
                if (!line) {
                  line = {
                    name: nameVal,
                    color: colorVal,
                    width: widthVal,
                    values: new Array<number | null>(barCount).fill(null),
                  };
                  plotMap.set(nameVal, line);
                }
                line.values[barIdx] = val;
                return null;
              }

              if (
                fn === 'fill' ||
                fn === 'hline' ||
                fn === 'drop_plot_value' ||
                fn === 'plot_candle' ||
                fn === 'rect' ||
                fn === 'advise' ||
                fn === 'print' ||
                fn === 'plot_area'
              ) {
                return null;
              }

              if (fn === 'security') {
                // Safe fallback: return current chart OHLCV table if script calls security(...)
                return {
                  open: openSeries,
                  high: highSeries,
                  low: lowSeries,
                  close: closeSeries,
                  volume: volumeSeries,
                };
              }

              if (fn === 'plot_shape') {
                let cond: RuntimeVal = null;
                let shapeName = '';
                let colorVal = '#00FF88';
                let locRaw = '';
                let offsetVal = 0;
                let textVal = '';

                // Support both positional plot_shape(cond, name, style, size, color, location, offset, text, text_color)
                // and named table syntax plot_shape { series = ..., name = ..., color = ..., location = ..., offset = ..., text = ... }
                if (expr.args.length === 1 && expr.args[0].kind === 'table') {
                  const tbl = evalExpr(expr.args[0]) as Record<string, RuntimeVal> | null;
                  if (tbl && typeof tbl === 'object') {
                    cond = resolveVal(tbl.series ?? tbl['1'] ?? null, barIdx);
                    shapeName = String(tbl.name ?? tbl.title ?? tbl['2'] ?? '');
                    colorVal = String(tbl.color ?? tbl['5'] ?? '#00FF88');
                    locRaw = String(tbl.location ?? tbl['6'] ?? '').toLowerCase();
                    offsetVal = toNum(tbl.offset ?? tbl['7'] ?? 0) ?? 0;
                    textVal = String(tbl.text ?? tbl['8'] ?? shapeName);
                  }
                } else {
                  cond = expr.args[0] ? resolveVal(evalExpr(expr.args[0]), barIdx) : null;
                  if (isTruthy(cond)) {
                    shapeName = expr.args[1]
                      ? String(resolveVal(evalExpr(expr.args[1]), barIdx) ?? '')
                      : '';
                    colorVal = expr.args[4]
                      ? String(resolveVal(evalExpr(expr.args[4]), barIdx) ?? '#00FF88')
                      : '#00FF88';
                    locRaw = expr.args[5]
                      ? String(resolveVal(evalExpr(expr.args[5]), barIdx) ?? '').toLowerCase()
                      : '';
                    offsetVal = expr.args[6]
                      ? toNum(resolveVal(evalExpr(expr.args[6]), barIdx)) ?? 0
                      : 0;
                    textVal = expr.args[7]
                      ? String(resolveVal(evalExpr(expr.args[7]), barIdx) ?? shapeName)
                      : shapeName;
                  }
                }

                if (isTruthy(cond)) {
                  const location: 'abovebar' | 'belowbar' | undefined =
                    locRaw === 'abovebar' || locRaw === 'top'
                      ? 'abovebar'
                      : locRaw === 'belowbar' || locRaw === 'bottom'
                        ? 'belowbar'
                        : undefined;

                  const effectiveBar = Math.max(0, Math.min(barCount - 1, barIdx + Math.trunc(offsetVal)));
                  const classified = classifyShape(shapeName, textVal);

                  shapes.push({
                    barIndex: effectiveBar,
                    triggerBarIndex: barIdx,
                    candleTo: candles[effectiveBar]?.to,
                    name: shapeName || textVal,
                    text: textVal || shapeName,
                    direction: classified.direction,
                    kind: classified.kind,
                    color: colorVal,
                    location,
                  });
                }
                return null;
              }

              // User-defined Lua function invocation
              const userFn = userFunctions.get(fn);
              if (userFn) {
                const argVals = expr.args.map((a) => evalExpr(a));
                const fnScope = new Map<string, RuntimeVal>();
                for (let p = 0; p < userFn.params.length; p++) {
                  fnScope.set(userFn.params[p], argVals[p] ?? null);
                }
                localScopes.push(fnScope);
                let retVal: RuntimeVal = null;
                try {
                  const flow = execStmts(userFn.body, true);
                  if (flow.returned) retVal = flow.value;
                } finally {
                  localScopes.pop();
                }
                return retVal;
              }
            }

            // Member function call (e.g. math.abs, math.max)
            const calleeVal = evalExpr(expr.callee);
            if (typeof calleeVal === 'function') {
              const args = expr.args.map((a) => resolveVal(evalExpr(a), barIdx));
              const res = (calleeVal as (...xs: unknown[]) => unknown)(...args);
              return typeof res === 'number' && Number.isFinite(res) ? res : null;
            }
            return null;
          }
        }
      };

      const writeSeriesVar = (
        map: Map<string, SeriesHandle>,
        owned: Set<string>,
        name: string,
        rawVal: RuntimeVal,
      ) => {
        if (rawVal instanceof SeriesHandle) {
          map.set(name, rawVal);
          owned.delete(name);
          return;
        }
        let ser = map.get(name);
        if (!ser || !owned.has(name)) {
          ser = new SeriesHandle([]);
          map.set(name, ser);
          owned.add(name);
        }
        ser.setAt(barIdx, rawVal);
      };

      const execStmts = (
        stmts: Stmt[],
        inFunction = false,
      ): { returned: boolean; broke: boolean; value: RuntimeVal } => {
        for (const stmt of stmts) {
          ensureStepBudget();
          if (stmt.kind === 'assign') {
            const rawVal = stmt.value ? evalExpr(stmt.value) : null;
            if (stmt.isLocal) {
              if (inFunction || localScopes.length > 1) {
                localScopes[localScopes.length - 1].set(stmt.name, rawVal);
              } else {
                writeSeriesVar(topLocalSeries, ownedTopLocalSeries, stmt.name, rawVal);
              }
            } else {
              // Lua lexical reassignment: resolve innermost local scope -> top-level local -> global
              let updatedLocal = false;
              for (let s = localScopes.length - 1; s >= 0; s--) {
                if (localScopes[s].has(stmt.name)) {
                  localScopes[s].set(stmt.name, rawVal);
                  updatedLocal = true;
                  break;
                }
              }
              if (!updatedLocal) {
                if (topLocalSeries.has(stmt.name)) {
                  writeSeriesVar(topLocalSeries, ownedTopLocalSeries, stmt.name, rawVal);
                } else {
                  writeSeriesVar(globalSeries, ownedGlobalSeries, stmt.name, rawVal);
                }
              }
            }
          } else if (stmt.kind === 'funcDecl') {
            userFunctions.set(stmt.name, { params: stmt.params, body: stmt.body });
          } else if (stmt.kind === 'expr') {
            evalExpr(stmt.expr);
          } else if (stmt.kind === 'return') {
            const val = stmt.value ? resolveVal(evalExpr(stmt.value), barIdx) : null;
            return { returned: true, broke: false, value: val };
          } else if (stmt.kind === 'break') {
            return { returned: false, broke: true, value: null };
          } else if (stmt.kind === 'if') {
            let executed = false;
            for (const br of stmt.branches) {
              const testVal = resolveVal(evalExpr(br.test), barIdx);
              if (isTruthy(testVal)) {
                localScopes.push(new Map<string, RuntimeVal>());
                try {
                  const flow = execStmts(br.body, inFunction);
                  if (flow.returned || flow.broke) return flow;
                } finally {
                  localScopes.pop();
                }
                executed = true;
                break;
              }
            }
            if (!executed && stmt.elseBody.length > 0) {
              localScopes.push(new Map<string, RuntimeVal>());
              try {
                const flow = execStmts(stmt.elseBody, inFunction);
                if (flow.returned || flow.broke) return flow;
              } finally {
                localScopes.pop();
              }
            }
          } else if (stmt.kind === 'forNum') {
            const startN = toNum(resolveVal(evalExpr(stmt.start), barIdx));
            const stopN = toNum(resolveVal(evalExpr(stmt.stop), barIdx));
            const stepN = stmt.step ? toNum(resolveVal(evalExpr(stmt.step), barIdx)) ?? 1 : 1;
            if (startN !== null && stopN !== null && stepN !== 0) {
              const loopScope = new Map<string, RuntimeVal>();
              localScopes.push(loopScope);
              let iters = 0;
              try {
                for (
                  let v = startN;
                  stepN > 0 ? v <= stopN : v >= stopN;
                  v += stepN
                ) {
                  if (++iters > 500) break;
                  loopScope.set(stmt.varName, v);
                  const flow = execStmts(stmt.body, inFunction);
                  if (flow.returned) return flow;
                  if (flow.broke) break;
                }
              } finally {
                localScopes.pop();
              }
            }
          } else if (stmt.kind === 'while') {
            let iters = 0;
            while (iters < 500 && isTruthy(resolveVal(evalExpr(stmt.test), barIdx))) {
              iters += 1;
              localScopes.push(new Map<string, RuntimeVal>());
              try {
                const flow = execStmts(stmt.body, inFunction);
                if (flow.returned) return flow;
                if (flow.broke) break;
              } finally {
                localScopes.pop();
              }
            }
          }
        }
        return { returned: false, broke: false, value: null };
      };

      execStmts(ast, false);

      if (barIdx === lastClosedIdx) {
        const snapshot: Record<string, RuntimeVal> = {};
        for (const [k, ser] of globalSeries.entries()) {
          snapshot[k] = ser.getAt(barIdx, 0);
        }
        for (const [k, ser] of topLocalSeries.entries()) {
          snapshot[k] = ser.getAt(barIdx, 0);
        }
        closedBarVars = snapshot;
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Erro ao executar script QuadCode.',
      instrumentName,
      shortName,
      inputCount,
      latestSignal: null,
      latestSignalName: null,
      latestSignalBarIndex: null,
      plots: Array.from(plotMap.values()),
      shapes,
      summary: {
        barsEvaluated: barCount,
        totalCalls: 0,
        totalPuts: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        latestPattern: null,
      },
    };
  }

  // Strictly exclude any shape painted onto a still-forming candle (`barIndex >= effectiveClosedCount`)
  const closedShapes =
    effectiveClosedCount < barCount
      ? shapes.filter((sh) => sh.barIndex < effectiveClosedCount)
      : shapes;

  // Mask indicator plot points on forming bars so overlay lines never repaint mid-candle
  const finalPlots = Array.from(plotMap.values()).map((pl) => {
    if (effectiveClosedCount >= barCount) return pl;
    const values = pl.values.slice();
    for (let i = effectiveClosedCount; i < values.length; i++) {
      values[i] = null;
    }
    return { ...pl, values };
  });

  let totalCalls = 0;
  let totalPuts = 0;
  let wins = 0;
  let losses = 0;
  let ties = 0;
  let latestSignal: SignalDirection | null = null;
  let latestSignalName: string | null = null;
  let latestSignalBarIndex: number | null = null;
  let latestSignalTriggerBarIndex: number | null = null;
  let latestPattern: string | null = null;
  let lastClosedSignalDir: SignalDirection | null = null;

  for (const sh of closedShapes) {
    if (sh.kind === 'signal' && sh.direction) {
      if (sh.direction === 'CALL') totalCalls += 1;
      else totalPuts += 1;
      const trigIdx = sh.triggerBarIndex ?? sh.barIndex;
      if (
        latestSignalTriggerBarIndex === null ||
        trigIdx >= latestSignalTriggerBarIndex
      ) {
        latestSignal = sh.direction;
        latestSignalName = sh.text || sh.name;
        latestSignalBarIndex = sh.barIndex;
        latestSignalTriggerBarIndex = trigIdx;
      }
      if (sh.barIndex === lastClosedIdx) {
        lastClosedSignalDir = sh.direction;
      }
    } else if (sh.kind === 'result') {
      const upper = `${sh.name} ${sh.text}`.toUpperCase();
      if (upper.includes('WIN')) wins += 1;
      else if (upper.includes('LOSS')) losses += 1;
      else ties += 1;
    } else if (sh.kind === 'pattern') {
      latestPattern = sh.text || sh.name;
    }
  }

  if (!lastClosedSignalDir) {
    if (closedBarVars.sinal_call === true || closedBarVars.cond_call === true) {
      lastClosedSignalDir = 'CALL';
    } else if (closedBarVars.sinal_put === true || closedBarVars.cond_put === true) {
      lastClosedSignalDir = 'PUT';
    }
  }

  const conditionsSummary =
    lastClosedIdx >= 0
      ? buildQuadCodeConditionsSummary(
          closedBarVars,
          candles[lastClosedIdx],
          lastClosedSignalDir,
          shortName || instrumentName,
        )
      : null;

  return {
    ok: true,
    instrumentName,
    shortName,
    inputCount,
    latestSignal,
    latestSignalName,
    latestSignalBarIndex,
    latestSignalTriggerBarIndex,
    plots: finalPlots,
    shapes: closedShapes,
    conditionsSummary,
    summary: {
      barsEvaluated: effectiveClosedCount,
      totalCalls,
      totalPuts,
      wins,
      losses,
      ties,
      latestPattern,
    },
  };
}

export interface LiveScriptSignalMatch {
  direction: SignalDirection;
  /** Deduplication timestamp key for this signal (confirmed closed candle `to`) */
  signalBarTo: number;
  /** Always `confirmed_close` — signals, orders, Telegram, and results fire strictly on full candle close */
  mode: 'confirmed_close';
  label: string;
}

/**
 * Extracts a live actionable PUT/CALL signal strictly on the latest CONFIRMED CLOSED candle
 * (`barIndex === closedCount - 1`). Never fires on an open/forming candle.
 *
 * Works faithfully for BOTH:
 *  1) Confirmed-close scripts with `offset = -1` (e.g. `Confluencia Total V3`, `modo_sinal == 1`):
 *     as soon as bar `N-1` closes and bar `N` opens (`candles.length === closedCount + 1`),
 *     `plot_shape` runs on bar `N` with `offset = -1` -> `barIndex = N - 1 === lastClosedIdx`.
 *  2) Direct scripts with `offset = 0` (e.g. `EMA+RSI` or `CONFLUENCIA V4 AUTO`):
 *     fires strictly once bar `N-1` is closed (`barIndex = N - 1 === lastClosedIdx`), never while
 *     bar `N` is still forming (`barIndex = N` is excluded).
 */
export function extractLiveScriptSignal(
  evalRes: ScriptEvaluationResult,
  candles: Candle[],
  closedBarCount?: number,
): LiveScriptSignalMatch | null {
  if (!evalRes.ok || candles.length === 0) return null;
  const closedCount =
    closedBarCount !== undefined
      ? Math.max(0, Math.min(candles.length, Math.floor(closedBarCount)))
      : candles.length;
  if (closedCount <= 0) return null;

  const lastClosedIdx = closedCount - 1;
  const lastClosedCandle = candles[lastClosedIdx];
  if (!lastClosedCandle) return null;

  for (let i = evalRes.shapes.length - 1; i >= 0; i--) {
    const sh = evalRes.shapes[i];
    if (sh.kind !== 'signal' || !sh.direction) continue;
    if (sh.barIndex !== lastClosedIdx) continue;

    return {
      direction: sh.direction,
      signalBarTo: lastClosedCandle.to,
      mode: 'confirmed_close',
      label: sh.text || sh.name || sh.direction,
    };
  }

  return null;
}
