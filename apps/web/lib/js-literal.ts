/**
 * 安全的「JS 字面量」解析器（不执行代码）。
 *
 * CGo OpenMap 的城市注册表与城市数据是 `.js` 文件：
 * `const CITY_REGISTRY = { ... };`、`const stationsData = { ... };`，
 * 对象键不带引号、字符串用单引号，还夹着注释，无法直接 `JSON.parse`。
 * 这里只解析数据字面量的语法子集（对象/数组/字符串/数字/布尔/null/注释），
 * 全程手写扫描，**不使用 eval / new Function / node:vm**，避免执行远端代码。
 */

type JsLiteralValue = string | number | boolean | null | JsLiteralValue[] | JsLiteralObject;
interface JsLiteralObject {
  [key: string]: JsLiteralValue;
}

export class JsLiteralParseError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(`${message}（偏移 ${offset}）`);
    this.name = 'JsLiteralParseError';
    this.offset = offset;
  }
}

/** 解析一段完整的 JS 字面量文本。 */
export function parseJsLiteral(source: string): JsLiteralValue {
  const parser = new JsLiteralParser(source);
  const value = parser.parseValue();
  parser.skipWhitespaceAndComments();
  if (!parser.reachedEnd()) {
    throw new JsLiteralParseError('字面量之后还有多余内容', parser.position);
  }
  return value;
}

/**
 * 从 JS 源文件里取出「`const <name> = <字面量>;`」并解析该字面量。
 * 找不到变量赋值时返回 undefined。
 */
export function parseJsAssignmentLiteral(
  source: string,
  variableName: string,
): JsLiteralValue | undefined {
  const assignmentPattern = new RegExp(
    `(?:\\b(?:const|let|var)\\s+${escapeRegExp(variableName)}\\s*=|\\b${escapeRegExp(variableName)}\\s*=)\\s*`,
    'u',
  );
  const match = assignmentPattern.exec(source);
  if (!match) return undefined;
  const parser = new JsLiteralParser(source, match.index + match[0].length);
  const value = parser.parseValue();
  return value;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

class JsLiteralParser {
  private index: number;
  private readonly source: string;

  constructor(source: string, startIndex = 0) {
    this.source = source;
    this.index = startIndex;
  }

  get position(): number {
    return this.index;
  }

  reachedEnd(): boolean {
    return this.index >= this.source.length;
  }

  skipWhitespaceAndComments(): void {
    while (this.index < this.source.length) {
      const character = this.source[this.index]!;
      if (character === ' ' || character === '\t' || character === '\n' || character === '\r') {
        this.index += 1;
        continue;
      }
      if (character === '/' && this.source[this.index + 1] === '/') {
        this.index += 2;
        while (this.index < this.source.length && this.source[this.index] !== '\n') {
          this.index += 1;
        }
        continue;
      }
      if (character === '/' && this.source[this.index + 1] === '*') {
        const end = this.source.indexOf('*/', this.index + 2);
        this.index = end < 0 ? this.source.length : end + 2;
        continue;
      }
      return;
    }
  }

  parseValue(): JsLiteralValue {
    this.skipWhitespaceAndComments();
    const character = this.source[this.index];
    if (character === undefined) {
      throw new JsLiteralParseError('字面量意外结束', this.index);
    }
    if (character === '{') return this.parseObject();
    if (character === '[') return this.parseArray();
    if (
      character === '"' ||
      character === "'" ||
      character === '`' ||
      character === '-' ||
      character === '+' ||
      character === '.' ||
      character === '(' ||
      isDigit(character)
    ) {
      return this.parseScalarExpression();
    }
    if (this.source.startsWith('true', this.index)) {
      this.index += 4;
      return true;
    }
    if (this.source.startsWith('false', this.index)) {
      this.index += 5;
      return false;
    }
    if (this.source.startsWith('null', this.index)) {
      this.index += 4;
      return null;
    }
    if (this.source.startsWith('undefined', this.index)) {
      this.index += 9;
      return null;
    }
    throw new JsLiteralParseError(`无法解析的字符“${character}”`, this.index);
  }

  private parseObject(): JsLiteralObject {
    this.index += 1;
    const result: JsLiteralObject = {};
    while (true) {
      this.skipWhitespaceAndComments();
      if (this.source[this.index] === '}') {
        this.index += 1;
        return result;
      }
      const keyOffset = this.index;
      const key = this.parseObjectKey();
      this.skipWhitespaceAndComments();
      if (this.source[this.index] !== ':') {
        throw new JsLiteralParseError('对象键之后缺少冒号', this.index);
      }
      this.index += 1;
      result[key] = this.parseValue();
      this.skipWhitespaceAndComments();
      const separator = this.source[this.index];
      if (separator === ',') {
        this.index += 1;
        continue;
      }
      if (separator === '}') {
        this.index += 1;
        return result;
      }
      throw new JsLiteralParseError(`对象成员之后出现意外字符（键偏移 ${keyOffset}）`, this.index);
    }
  }

  private parseObjectKey(): string {
    const character = this.source[this.index];
    if (character === '"' || character === "'" || character === '`') {
      return this.parseString();
    }
    const start = this.index;
    while (this.index < this.source.length) {
      const current = this.source[this.index]!;
      if (/[A-Za-z0-9_$-]/u.test(current) || current.charCodeAt(0) > 0x7f) {
        this.index += 1;
      } else {
        break;
      }
    }
    if (this.index === start) {
      throw new JsLiteralParseError('缺少对象键', this.index);
    }
    return this.source.slice(start, this.index);
  }

  private parseArray(): JsLiteralValue[] {
    this.index += 1;
    const result: JsLiteralValue[] = [];
    while (true) {
      this.skipWhitespaceAndComments();
      if (this.source[this.index] === ']') {
        this.index += 1;
        return result;
      }
      result.push(this.parseValue());
      this.skipWhitespaceAndComments();
      const separator = this.source[this.index];
      if (separator === ',') {
        this.index += 1;
        continue;
      }
      if (separator === ']') {
        this.index += 1;
        return result;
      }
      throw new JsLiteralParseError('数组元素之后出现意外字符', this.index);
    }
  }

  private parseString(): string {
    const quote = this.source[this.index]!;
    this.index += 1;
    let result = '';
    while (this.index < this.source.length) {
      const character = this.source[this.index]!;
      if (character === quote) {
        this.index += 1;
        return result;
      }
      if (character === '\\') {
        const next = this.source[this.index + 1];
        this.index += 2;
        if (next === undefined) {
          throw new JsLiteralParseError('字符串转义意外结束', this.index);
        }
        if (next === 'n') result += '\n';
        else if (next === 'r') result += '\r';
        else if (next === 't') result += '\t';
        else if (next === 'b') result += '\b';
        else if (next === 'f') result += '\f';
        else if (next === 'u') {
          const hex = this.source.slice(this.index, this.index + 4);
          if (!/^[0-9a-fA-F]{4}$/u.test(hex)) {
            throw new JsLiteralParseError('无效的 Unicode 转义', this.index);
          }
          result += String.fromCharCode(Number.parseInt(hex, 16));
          this.index += 4;
        } else if (next === 'x') {
          const hex = this.source.slice(this.index, this.index + 2);
          if (!/^[0-9a-fA-F]{2}$/u.test(hex)) {
            throw new JsLiteralParseError('无效的十六进制转义', this.index);
          }
          result += String.fromCharCode(Number.parseInt(hex, 16));
          this.index += 2;
        } else {
          result += next;
        }
        continue;
      }
      if (quote === '`' && character === '$' && this.source[this.index + 1] === '{') {
        throw new JsLiteralParseError('不支持模板字符串插值', this.index);
      }
      if (character === '\n') {
        throw new JsLiteralParseError('字符串中不能出现未转义的换行', this.index);
      }
      result += character;
      this.index += 1;
    }
    throw new JsLiteralParseError('字符串意外结束', this.index);
  }

  /**
   * 只读字符串/数字字面量表达式：保留 `7 / 5.4` 等数字四则优先级，
   * `+` 还支持兰州距离里的 `"约" + 10 + "千"`（按 JS 左结合拼接）。
   * 不支持标识符、调用、属性访问或模板插值，不执行远端代码。
   */
  private parseScalarExpression(): string | number {
    return this.parseAdditive();
  }

  private parseAdditive(): string | number {
    let value = this.parseMultiplicative();
    while (true) {
      this.skipWhitespaceAndComments();
      const operator = this.source[this.index];
      if (operator !== '+' && operator !== '-') return value;
      this.index += 1;
      const right = this.parseMultiplicative();
      if (operator === '+' && (typeof value === 'string' || typeof right === 'string')) {
        value = String(value) + String(right);
      } else {
        if (typeof value !== 'number' || typeof right !== 'number') {
          throw new JsLiteralParseError('数字运算只能使用数字字面量', this.index);
        }
        value = operator === '+' ? value + right : value - right;
      }
    }
  }

  private parseMultiplicative(): string | number {
    let value = this.parseUnary();
    while (true) {
      this.skipWhitespaceAndComments();
      const operator = this.source[this.index];
      if (operator !== '*' && operator !== '/' && operator !== '%') return value;
      this.index += 1;
      const right = this.parseUnary();
      if (typeof value !== 'number' || typeof right !== 'number') {
        throw new JsLiteralParseError('数字运算只能使用数字字面量', this.index);
      }
      if (operator === '*') value *= right;
      else if (operator === '/') value /= right;
      else value %= right;
    }
  }

  private parseUnary(): string | number {
    this.skipWhitespaceAndComments();
    const character = this.source[this.index];
    if (character === '+' || character === '-') {
      this.index += 1;
      const value = this.parseUnary();
      if (typeof value !== 'number') {
        throw new JsLiteralParseError('数字运算只能使用数字字面量', this.index);
      }
      return character === '-' ? -value : value;
    }
    if (character === '(') {
      this.index += 1;
      const value = this.parseAdditive();
      this.skipWhitespaceAndComments();
      if (this.source[this.index] !== ')') {
        throw new JsLiteralParseError('字面量表达式缺少右括号', this.index);
      }
      this.index += 1;
      return value;
    }
    if (character === '"' || character === "'" || character === '`') return this.parseString();
    return this.parseNumber();
  }

  private parseNumber(): number {
    const numberPattern = /^[+-]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/u;
    const match = numberPattern.exec(this.source.slice(this.index));
    if (!match) {
      throw new JsLiteralParseError('无效的数字', this.index);
    }
    this.index += match[0].length;
    const value =
      match[0].startsWith('0x') || match[0].startsWith('0X')
        ? Number.parseInt(match[0], 16)
        : Number(match[0]);
    if (!Number.isFinite(value)) {
      throw new JsLiteralParseError('数字超出范围', this.index);
    }
    return value;
  }
}

function isDigit(character: string | undefined): boolean {
  return character !== undefined && character >= '0' && character <= '9';
}
