/**
 * For the tests only: compiles ABNF (RFC 5234, with the case-sensitive strings of RFC 7405) to regular expressions, so that the syntax the draft writes can
 * be set against what the parsers of actions.js accept, with no second reading of the prose. It covers what the draft uses: rule references, "/", groups,
 * options, repetition (`*`, `1*`, `n*m`), quoted strings, `%s` strings and `%x` values and ranges. A rule that refers to itself is not supported.
 */
export function compileAbnf(source: string): (rule: string) => RegExp {
  // The rules, one text each: a line that starts with white space goes on with the one before, and a comment (`;`, outside a string) ends a line.
  const rules = new Map<string, string>()
  let current = ''
  for (const raw of source.split('\n')) {
    let line = ''
    let quoted = false
    for (const ch of raw) {
      if (ch === '"') quoted = !quoted
      if (ch === ';' && !quoted) break
      line += ch
    }
    if (!line.trim()) continue
    if (/^\s/.test(line)) rules.set(current, `${rules.get(current)} ${line.trim()}`)
    else {
      const [name, ...rest] = line.split('=')
      current = name.trim()
      rules.set(current, rest.join('=').trim())
    }
  }

  const escape = (ch: string): string => `\\u{${ch.codePointAt(0)!.toString(16)}}`
  const compiled = new Map<string, string>()
  const regexOf = (name: string): string => {
    const known = compiled.get(name)
    if (known !== undefined) return known
    const text = rules.get(name)
    if (text === undefined) throw new Error(`The rule ${name} is not defined`)
    const result = parse(text)
    compiled.set(name, result)
    return result
  }

  function parse(text: string): string {
    let at = 0
    const space = (): void => {
      while (text[at] === ' ' || text[at] === '\t') at++
    }
    const alternation = (): string => {
      const options = [concatenation()]
      space()
      while (text[at] === '/') {
        at++
        options.push(concatenation())
        space()
      }
      return options.length === 1 ? options[0] : `(?:${options.join('|')})`
    }
    const concatenation = (): string => {
      let out = ''
      space()
      while (at < text.length && text[at] !== '/' && text[at] !== ')' && text[at] !== ']') {
        out += repetition()
        space()
      }
      return out
    }
    const repetition = (): string => {
      const range = /^(\d*)\*(\d*)/.exec(text.slice(at))
      const exact = /^(\d+)(?=[("%[A-Za-z])/.exec(text.slice(at))
      let min = 1
      let max = 1
      if (range) {
        at += range[0].length
        min = range[1] === '' ? 0 : Number(range[1])
        max = range[2] === '' ? Infinity : Number(range[2])
      } else if (exact) {
        at += exact[0].length
        min = max = Number(exact[1])
      }
      const unit = element()
      if (min === 1 && max === 1) return unit
      return `(?:${unit}){${min},${max === Infinity ? '' : max}}`
    }
    const element = (): string => {
      const here = text.slice(at)
      if (text[at] === '(') {
        at++
        const inner = alternation()
        at++ // ")"
        return `(?:${inner})`
      }
      if (text[at] === '[') {
        at++
        const inner = alternation()
        at++ // "]"
        return `(?:${inner})?`
      }
      const caseSensitive = /^%s"([^"]*)"/.exec(here)
      if (caseSensitive) {
        at += caseSensitive[0].length
        return [...caseSensitive[1]].map(escape).join('')
      }
      const quoted = /^"([^"]*)"/.exec(here)
      if (quoted) {
        at += quoted[0].length
        // (Case-insensitive in ABNF; the draft quotes only characters that have no case.)
        if (/[A-Za-z]/.test(quoted[1])) throw new Error('A quoted letter would need both cases')
        return [...quoted[1]].map(escape).join('')
      }
      const values = /^%x([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?/.exec(here)
      if (values) {
        at += values[0].length
        const low = parseInt(values[1], 16)
        const high = values[2] === undefined ? low : parseInt(values[2], 16)
        return `[${escape(String.fromCodePoint(low))}-${escape(String.fromCodePoint(high))}]`
      }
      const reference = /^[A-Za-z][A-Za-z0-9-]*/.exec(here)
      if (reference) {
        at += reference[0].length
        return regexOf(reference[0])
      }
      throw new Error(`The ABNF cannot be read at "${here.slice(0, 20)}"`)
    }
    return alternation()
  }

  return (rule) => new RegExp(`^${regexOf(rule)}$`, 'u')
}
