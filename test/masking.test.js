import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import cds from '@sap/cds'
import { maskPersonalData, validateRule } from '../srv/lib/masking.js'

// 회귀 테스트: 초기 데이터 CSV의 규칙으로 아래 예시가 모두 기대대로 나와야 한다.
const CSV = new URL('../db/data/sap.voc-MaskingRules.csv', import.meta.url)
const [header, ...rows] = cds.parse.csv(readFileSync(CSV, 'utf8'))
const rules = rows.map(row => Object.fromEntries(header.map((name, i) => [name, row[i]])))
const limits = { ...cds.env.voc.masking, fieldNames: ['customerName'] }

const mask = (text, customerName = null) =>
  maskPersonalData(text, { rules, fields: { customerName }, timeoutMs: limits.timeoutMs })

// [원문, 기대 결과, 고객명(선택)]
const MASKED = [
  // 기존 3종
  ['010-1234-5678', '[전화번호]'],
  ['+82 10-1234-5678', '[전화번호]'],
  ['(02) 1234-5678', '[전화번호]'],
  ['hong@test.co.kr로 주세요', '[이메일]로 주세요'],
  ['1234-5678-9012-3456', '[카드번호]'],
  ['3782 822463 10005', '[카드번호]'],
  // 주민등록번호
  ['주민번호 900101-1234567', '주민번호 [주민등록번호]'],
  ['9001011234567', '[주민등록번호]'],
  ['900101-1******', '[주민등록번호]'],
  // 계좌번호
  ['계좌 110-123-456789로 환불', '계좌 [계좌번호]로 환불'],
  ['국민은행 12345601234567', '국민은행 [계좌번호]'],
  ['카카오뱅크 3333-01-1234567', '카카오뱅크 [계좌번호]'],
  ['계좌번호는 123-02-1234567', '계좌번호는 [계좌번호]'],
  ['110-123-456789 (신한은행)', '[계좌번호] (신한은행)'],
  ['신한은행 카드 1234-5678-9012-3456', '신한은행 카드 [카드번호]'],
  ['계좌 문의는 010-1234-5678', '계좌 문의는 [전화번호]'],
  // 주소
  ['서울시 강남구 테헤란로 123', '[주소]'],
  ['서울 강남구 역삼동 123-45번지 101동 1502호로', '[주소]로'],
  ['경기도 성남시 분당구 판교역로 166 에서', '[주소] 에서'],
  ['서울시 강남구 1번지', '[주소]'],
  ['세종시 한누리대로 2130', '[주소]'],
  ['강남구 테헤란로 12길 5', '[주소]'],
  ['성남시 분당구 판교로 12번길 5-1', '성남시 [주소]'],
  ['101동 1502호 앞', '[주소] 앞'],
  // 이름
  ['저는 홍길동입니다', '저는 [이름]입니다', '홍길동'],
  ['저는 홍길동입니다', '저는 [이름]입니다', '홍 길동'],
  ['이수입니다', '[이름]입니다', '이수'],
  ['I am john smith.', 'I am [이름].', 'John Smith'],
  ['예금주 김철수', '예금주 [이름]'],
  ['제 이름은 김철수입니다', '제 이름은 [이름]입니다']
]

// 개인정보가 아니므로 그대로 남아야 하는 것
const UNCHANGED = [
  ['주문 20261201, 금액 35,000원, 송장 1234-5678-9012'],
  ['은행 앱 결제 건이고 송장 1234-5678-9012 입니다'],
  ['계좌로 2026-12-01에 1,000,000원 입금했습니다'],
  ['서울 강남구 매장 영업시간이 궁금합니다'],
  ['택배로 3일 걸린다더니 별도로 5일이 더 걸렸어요'],
  ['서울로 3일 걸려요'],
  ['이 지연 문제를 해결해 주세요', '이지연'],
  ['이수역 매장에 갔어요', '이수'],
  ['주문하고 3시간 뒤 2개가 왔습니다']
]

for (const [text, expected, name] of MASKED) {
  test(`가림: ${text}`, () => assert.equal(mask(text, name), expected))
}
for (const [text, name] of UNCHANGED) {
  test(`유지: ${text}`, () => assert.equal(mask(text, name), text))
}
test('빈 값도 오류 없이 처리', () => assert.equal(mask(null, null), ''))

// 규칙을 테이블로 옮기면서 확정한 동작
const DECIDED = [
  ['예금주를 김철수로 바꿔 주세요', '예금주를 [이름]로 바꿔 주세요', '김철수'],   // 조사 '로'는 지명으로 보지 않는다
  ['홍 길동입니다', '[이름]입니다', '홍 길동'],                                     // 등록된 그대로의 이름도 찾는다
  ['이수동 매장에 갔어요', '이수동 매장에 갔어요', '이수'],
  ['홍길동군에게 전달해 주세요', '[이름]군에게 전달해 주세요', '홍길동'],             // 호칭이나 말투와 겹치는 군·구·시·면은 예외가 아니다
  ['저 홍길동구요', '저 [이름]구요', '홍길동'],
  ['홍길동시죠?', '[이름]시죠?', '홍길동'],
  ['홍길동면 됩니다', '[이름]면 됩니다', '홍길동'],
  ['이수점에서 샀어요', '이수점에서 샀어요', '이수'],
  ['JOHN SMITH 입니다', '[이름] 입니다', 'John Smith'],
  ['계좌 110-123-456789, 송장 1234-5678-9012', '계좌 [계좌번호], 송장 1234-5678-9012'],
  ['입금했어요 주문번호 2026120112345', '입금했어요 주문번호 2026120112345']
]
for (const [text, expected, name] of DECIDED) {
  test(`확정: ${text}`, () => assert.equal(mask(text, name), expected))
}

for (const rule of rules) {
  test(`초기 규칙이 저장 전 검사를 통과: ${rule.name}`, () => assert.deepEqual(validateRule(rule, limits), []))
}

test('규칙이 없으면 원문을 돌려주지 않고 오류', () => {
  assert.throws(() => maskPersonalData('010-1234-5678', { rules: [], timeoutMs: 100 }), { code: 'MASKING_FAILED' })
})
test('오래 걸리는 정규식은 실제 마스킹 중에도 중단', () => {
  const slow = { name: '느림', ruleType: 'PATTERN', pattern: '(a+)+$', replacement: 'x', priority: 1 }
  assert.throws(
    () => maskPersonalData('a'.repeat(50) + '!', { rules: [slow], timeoutMs: 100 }), { code: 'MASKING_FAILED' }
  )
})
