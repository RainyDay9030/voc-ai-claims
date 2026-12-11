import vm from 'node:vm'

// ============================================================
// 개인정보 마스킹 엔진
// - 무엇을 가릴지(정규식, 문맥 단어, 바꿀 글자)는 MaskingRules 테이블에 있다.
//   이 파일은 규칙을 실행하고 검사하는 방법만 안다.
// - 새로운 '탐지 방식'(ruleType)이 필요할 때만 이 파일을 고친다.
// - 문제가 생기면 원문을 돌려주지 않고 반드시 오류를 던진다. (fail-closed)
// ============================================================

/** 마스킹을 끝내지 못했다는 오류. 이 오류가 나면 AI를 호출하면 안 된다. */
export class MaskingError extends Error {
  code = 'MASKING_FAILED'
}

const splitList = text => (text ?? '').split(',').map(s => s.trim()).filter(Boolean)
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// ------------------------------------------------------------
// 시간 제한이 있는 정규식 실행
// 정규식은 잘못 쓰면 끝없이 오래 걸릴 수 있어서(ReDoS), vm의 timeout으로 강제 중단한다.
// ------------------------------------------------------------
const sandbox = vm.createContext({ pattern: '', flags: '', text: '' })
const findAll = new vm.Script(
  '[...text.matchAll(new RegExp(pattern, flags))].map(m => [m.index, m[0]])'
)

function findMatches(pattern, flags, text, timeoutMs) {
  Object.assign(sandbox, { pattern, flags, text })
  try {
    return findAll.runInContext(sandbox, { timeout: timeoutMs }).filter(([, matched]) => matched)
  } finally {
    sandbox.text = '' // 개인정보가 메모리에 남아 있지 않게 비운다
  }
}

// ------------------------------------------------------------
// 탐지 방식 (ruleType)
// find: 텍스트에서 후보를 찾는다.  accept: 후보를 실제로 가릴지 판단한다.
// ------------------------------------------------------------
const RULE_TYPES = {
  // 정규식 모양만으로 찾는다.
  PATTERN: {
    find: (rule, text, _, timeoutMs) => findMatches(rule.pattern, 'g', text, timeoutMs)
  },

  // 정규식에 맞고, 근처에 문맥 단어가 있을 때만 가린다.
  // 제외 단어(송장 등)가 문맥 단어보다 더 가까이 있으면 다른 번호로 보고 남긴다.
  CONTEXT: {
    find: (rule, text, _, timeoutMs) => findMatches(rule.pattern, 'g', text, timeoutMs),
    accept: (rule, text, start, end) => {
      const distance = keywords => nearestDistance(text, start, end, splitList(keywords), rule.contextWindow)
      const toContext = distance(rule.contextKeywords)
      return toContext !== Infinity && toContext <= distance(rule.excludeKeywords)
    }
  },

  // 클레임의 다른 필드 값(예: 고객명)과 같은 글자를 찾는다.
  FIELD: {
    find: (rule, text, fields, timeoutMs) => {
      if (!fields) return [] // 클레임이 아닌 글(매뉴얼 등)에는 비교할 값이 없다
      if (!(rule.fieldName in fields)) throw new Error(`비교할 필드가 없습니다: ${rule.fieldName}`)
      const pattern = fieldPattern(fields[rule.fieldName])
      return pattern ? findMatches(pattern, 'gi', text, timeoutMs) : []
    }
  }
}

// 후보의 앞뒤 windowSize 글자 안에서 가장 가까운 단어까지의 거리. 없으면 Infinity.
function nearestDistance(text, start, end, keywords, windowSize) {
  const before = text.slice(Math.max(0, start - windowSize), start)
  const after = text.slice(end, end + windowSize)
  let nearest = Infinity
  for (const keyword of keywords) {
    const left = before.lastIndexOf(keyword)
    if (left >= 0) nearest = Math.min(nearest, before.length - left - keyword.length)
    const right = after.indexOf(keyword)
    if (right >= 0) nearest = Math.min(nearest, right)
  }
  return nearest
}

// 필드 값을 찾는 정규식을 만든다.
function fieldPattern(value) {
  const name = value?.trim()
  if (!name || name.length < 2) return null // 한 글자는 일반 단어와 구분할 수 없다

  // 한글 이름: 등록된 그대로 + 띄어쓰기를 뺀 것. 본문의 띄어쓰기는 그대로 두고 비교한다.
  // 그래서 고객명이 '이지연'이면 본문의 '이 지연 문제'는 가리지 않는다.
  if (/[가-힣]/.test(name)) {
    const variants = new Set([name, name.replace(/\s+/g, '')])
    return [...variants].map(escapeRegExp).join('|')
  }
  // 영문 이름: 단어 사이 띄어쓰기를 유지하고, 다른 영어 단어의 일부는 제외한다.
  return `(?<![A-Za-z])${name.split(/\s+/).map(escapeRegExp).join('\\s*')}(?![A-Za-z])`
}

// 규칙 하나를 적용한다.
function applyRule(rule, text, fields, timeoutMs) {
  const type = RULE_TYPES[rule.ruleType]
  if (!type) throw new Error(`알 수 없는 규칙 종류입니다: ${rule.ruleType}`)

  const notFollowedBy = splitList(rule.notFollowedBy)
  let result = ''
  let position = 0
  for (const [start, matched] of type.find(rule, text, fields, timeoutMs)) {
    const end = start + matched.length
    if (notFollowedBy.some(suffix => text.startsWith(suffix, end))) continue
    if (type.accept && !type.accept(rule, text, start, end)) continue
    result += text.slice(position, start) + rule.replacement
    position = end
  }
  return result + text.slice(position)
}

/**
 * 텍스트 속 개인정보를 규칙대로 가린다.
 * @param {string} text
 * @param {object} options
 * @param {object[]} options.rules     활성 MaskingRules. priority가 작은 것부터 적용한다.
 * @param {object} [options.fields]    FIELD 규칙이 비교할 클레임 필드 값. 찾는 데만 쓴다.
 * @param {number} options.timeoutMs   규칙 하나의 실행 시간 제한
 * @throws {MaskingError} 규칙이 없거나 하나라도 실패한 경우
 */
export function maskPersonalData(text, { rules, fields, timeoutMs }) {
  if (!rules?.length) throw new MaskingError('활성화된 마스킹 규칙이 없습니다.')
  let result = text ?? ''
  for (const rule of [...rules].sort((a, b) => a.priority - b.priority)) {
    try {
      result = applyRule(rule, result, fields, timeoutMs)
    } catch (cause) {
      throw new MaskingError(`마스킹 규칙 '${rule.name}' 실행에 실패했습니다.`, { cause })
    }
  }
  return result
}

// ------------------------------------------------------------
// 저장 전 규칙 검사
// ------------------------------------------------------------

/**
 * 규칙을 저장해도 되는지 검사한다.
 * @param {object} rule
 * @param {object} options
 * @param {string[]} options.fieldNames  FIELD 규칙이 비교할 수 있는 클레임 필드
 * @param {number} options.timeoutMs, options.maxPatternLength, options.probeLength
 * @returns {{ code: string, target: string, args?: any[] }[]} 문제 목록. 비어 있으면 통과.
 */
export function validateRule(rule, { fieldNames, timeoutMs, maxPatternLength, probeLength }) {
  if (!Object.hasOwn(RULE_TYPES, rule.ruleType)) return [{ code: 'RULE_TYPE_UNKNOWN', target: 'ruleType' }]

  if (rule.ruleType === 'FIELD') {
    if (!fieldNames.includes(rule.fieldName)) return [{ code: 'RULE_FIELD_UNKNOWN', target: 'fieldName' }]
    if (!rule.sampleFieldValue?.trim()) return [{ code: 'RULE_SAMPLE_FIELD_REQUIRED', target: 'sampleFieldValue' }]
  } else {
    if (!rule.pattern) return [{ code: 'RULE_PATTERN_REQUIRED', target: 'pattern' }]
    if (rule.pattern.length > maxPatternLength) {
      return [{ code: 'RULE_PATTERN_TOO_LONG', target: 'pattern', args: [maxPatternLength] }]
    }
    // 1) 정규식 문법
    try {
      new RegExp(rule.pattern, 'g')
    } catch (error) {
      return [{ code: 'RULE_PATTERN_INVALID', target: 'pattern', args: [error.message] }]
    }
    // 2) 실행 시간
    if (isSlow(rule, timeoutMs, probeLength)) {
      return [{ code: 'RULE_PATTERN_SLOW', target: 'pattern', args: [timeoutMs] }]
    }
  }

  if (rule.ruleType === 'CONTEXT') {
    if (!splitList(rule.contextKeywords).length) return [{ code: 'RULE_CONTEXT_REQUIRED', target: 'contextKeywords' }]
    if (!(rule.contextWindow > 0)) return [{ code: 'RULE_WINDOW_REQUIRED', target: 'contextWindow' }]
  }

  // 3) 예시: 이 규칙 하나만 적용해서 확인한다.
  if (rule.sampleText === rule.sampleExpected) return [{ code: 'RULE_SAMPLE_UNCHANGED', target: 'sampleExpected' }]
  let actual
  try {
    actual = maskPersonalData(rule.sampleText, {
      rules: [rule], fields: { [rule.fieldName]: rule.sampleFieldValue }, timeoutMs
    })
  } catch {
    return [{ code: 'RULE_PATTERN_SLOW', target: 'pattern', args: [timeoutMs] }]
  }
  return actual === rule.sampleExpected
    ? []
    : [{ code: 'RULE_SAMPLE_MISMATCH', target: 'sampleExpected', args: [actual] }]
}

// 정규식이 오래 걸리기 쉬운 긴 글(같은 글자의 반복)에 실행해 본다.
// 모든 위험한 정규식을 찾아내지는 못하므로, 실제 마스킹할 때도 같은 시간 제한을 건다.
function isSlow(rule, timeoutMs, probeLength) {
  const units = new Set([
    '1', 'a', 'A', '가', ' ', '-', '1-', '1 ', 'a ', '가 ', 'a1', 'a.', 'a@a.',
    ...(rule.sampleText ?? ''),
    ...rule.pattern.replace(/\\./g, '').match(/[\p{L}\p{N}]/gu) ?? []
  ])
  if (rule.sampleText) units.add(rule.sampleText)

  for (const unit of units) {
    // 끝에 다른 글자를 붙여 '거의 맞지만 마지막에 실패하는' 상황을 만든다.
    const probe = unit.repeat(Math.ceil(probeLength / unit.length)) + '!'
    try {
      findMatches(rule.pattern, 'g', probe, timeoutMs)
    } catch {
      return true
    }
  }
  return false
}
