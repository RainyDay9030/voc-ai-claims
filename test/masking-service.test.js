import test, { after, before, describe } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'

// ============================================================
// 마스킹 규칙 관리와 실패 시 차단 테스트
// 실제 서버(메모리 DB)를 띄우고, OpenAI 대신 요청을 기록하는 가짜 서버를 쓴다.
// 외부로 나가는 호출은 없다.
// ============================================================

const aiRequests = [] // 'AI로 실제 전송된 내용'
const fakeOpenAi = http.createServer((req, res) => {
  let body = ''
  req.on('data', chunk => (body += chunk)).on('end', () => {
    const payload = JSON.parse(body)
    aiRequests.push(payload)
    const answer = req.url.endsWith('/embeddings')
      ? { object: 'list', data: [{ index: 0, object: 'embedding', embedding: [1, 0] }] }
      : {
          object: 'chat.completion',
          choices: [{
            index: 0, finish_reason: 'stop',
            message: { role: 'assistant', content: '{"urgency":"High","department":"PAYMENT","draftReply":"고객님, 안내드립니다."}' }
          }]
        }
    res.setHeader('content-type', 'application/json').end(JSON.stringify(answer))
  })
})

let cds, server, db, baseUrl

before(async () => {
  fakeOpenAi.listen(0)
  await once(fakeOpenAi, 'listening')
  process.env.AI_MODE = 'openai'
  process.env.OPENAI_API_KEY = 'test-only'
  process.env.OPENAI_BASE_URL = `http://localhost:${fakeOpenAi.address().port}/v1`

  cds = (await import('@sap/cds')).default
  server = await cds.server({ port: 0, in_memory: true })
  if (!server.listening) await once(server, 'listening')
  baseUrl = `http://localhost:${server.address().port}/odata/v4/voc`
  db = cds.entities('sap.voc')
  // 시작할 때 도는 매뉴얼 임베딩이 끝난 뒤 시작한다.
  await until(async () => !(await SELECT.one.from(db.Manuals).where({ embedding: null })))
})

after(() => {
  server.close()
  fakeOpenAi.close()
  setImmediate(() => process.exit()) // 열려 있는 keep-alive 연결을 기다리지 않는다
})

const until = async check => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.fail('기다리던 상태가 되지 않았습니다.')
}

async function call(user, method, path, data) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${user}:${user}`).toString('base64')}`,
      'content-type': 'application/json'
    },
    body: data && JSON.stringify(data)
  })
  const text = await response.text()
  const body = text.startsWith('{') ? JSON.parse(text) : text
  return { status: response.status, body, headers: response.headers, message: body?.error?.message }
}

const ruleId = n => `b1000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
const rulePath = (id, active = true) => `/MaskingRules(ID=${id},IsActiveEntity=${active})`
const claimPath = id => `/Claims(ID=${id},IsActiveEntity=true)`
const createRule = rule => call('privacyadmin', 'POST', '/MaskingRules', { IsActiveEntity: true, ...rule })
const preview = (text, customerName) => call('privacyadmin', 'POST', '/previewMasking', { text, customerName })

const validRule = {
  name: '사번', ruleType: 'PATTERN', pattern: 'EMP-\\d{6}', replacement: '[사번]', priority: 90,
  sampleText: '사번은 EMP-123456입니다', sampleExpected: '사번은 [사번]입니다'
}

describe('저장 전 검사', () => {
  const rejected = [
    ['문법이 틀린 정규식', { pattern: 'EMP-(\\d{6}' }, /문법이 올바르지 않습니다/],
    ['기대 결과와 다른 예시', { sampleExpected: '사번은 [다름]입니다' }, /실제 결과: 사번은 \[사번\]입니다/],
    ['아무것도 가리지 않는 예시', { sampleText: '없음', sampleExpected: '없음' }, /기대 결과가 같습니다/],
    ['오래 걸리는 정규식', { pattern: '(\\d+)+EMP' }, /너무 오래 걸립니다/],
    ['오래 걸리는 정규식 (예시와 다른 글자)', { pattern: 'EMP-\\d{6}|(z+)+q' }, /너무 오래 걸립니다/],
    ['500자를 넘는 정규식', { pattern: `EMP-\\d{6}|${'b'.repeat(500)}` }, /500/],
    ['없는 규칙 종류', { ruleType: 'MAGIC' }, /./],
    ['문맥 단어가 없는 CONTEXT', { ruleType: 'CONTEXT', contextWindow: 10 }, /근처에 있어야 하는 단어/],
    ['없는 필드를 비교하는 FIELD', { ruleType: 'FIELD', fieldName: 'nope' }, /비교할 수 없는 필드/]
  ]
  for (const [title, change, message] of rejected) {
    test(`거부: ${title}`, async () => {
      const response = await createRule({ ...validRule, ...change })
      assert.equal(response.status, 400)
      assert.match(JSON.stringify(response.body.error), message)
    })
  }

  test('거부된 규칙은 저장되지 않는다', async () => {
    assert.equal((await SELECT.from(db.MaskingRules)).length, 11)
  })

  test('화면 편집(draft) 저장에서도 검사한다', async () => {
    const id = ruleId(5)
    assert.equal((await call('privacyadmin', 'POST', `${rulePath(id)}/VocService.draftEdit`, { PreserveChanges: true })).status, 201)
    await call('privacyadmin', 'PATCH', rulePath(id, false), { pattern: '(' })
    const saved = await call('privacyadmin', 'POST', `${rulePath(id, false)}/VocService.draftActivate`, {})
    assert.equal(saved.status, 400)
    assert.match(JSON.stringify(saved.body.error), /문법이 올바르지 않습니다/)
    assert.equal((await call('privacyadmin', 'DELETE', rulePath(id, false))).status, 204)
  })

  test('올바른 규칙은 저장되고, 변경자가 남고, 코드 수정 없이 바로 적용된다', async () => {
    const created = await createRule(validRule)
    assert.equal(created.status, 201, created.message)
    assert.equal(created.body.modifiedBy, 'privacyadmin')
    assert.equal((await preview('담당자 EMP-654321')).body.value, '담당자 [사번]')
  })
})

describe('미리보기와 즉시 반영', () => {
  test('결과를 값과 메시지로 돌려준다', async () => {
    const response = await preview('저는 홍길동, 010-1234-5678', '홍 길동')
    assert.equal(response.body.value, '저는 [이름], [전화번호]')
    const [message] = JSON.parse(response.headers.get('sap-messages'))
    assert.equal(message.message, '저는 [이름], [전화번호]')
  })

  test('notFollowedBy에 글자를 추가하면 바로 반영된다', async () => {
    assert.equal((await preview('이수교 앞이에요', '이수')).body.value, '[이름]교 앞이에요')
    const { notFollowedBy } = await SELECT.one.from(db.MaskingRules, ruleId(11))
    const response = await call('privacyadmin', 'PATCH', rulePath(ruleId(11)), { notFollowedBy: `${notFollowedBy},교` })
    assert.equal(response.status, 200, response.message)
    assert.equal((await preview('이수교 앞이에요', '이수')).body.value, '이수교 앞이에요')
  })
})

describe('권한', () => {
  for (const user of ['agent', 'approver', 'admin']) {
    test(`${user}는 규칙을 읽거나 바꾸거나 미리보기할 수 없다`, async () => {
      const path = rulePath(ruleId(5))
      const statuses = [
        (await call(user, 'GET', '/MaskingRules')).status,
        (await call(user, 'GET', path)).status,
        (await call(user, 'POST', '/MaskingRules', { IsActiveEntity: true, ...validRule })).status,
        (await call(user, 'PATCH', path, { isActive: false })).status,
        (await call(user, 'POST', `${path}/VocService.draftEdit`, { PreserveChanges: true })).status,
        (await call(user, 'POST', '/previewMasking', { text: 'x' })).status
      ]
      assert.deepEqual(statuses, Array(6).fill(403))
      // 삭제는 화면 설정(DeleteRestrictions)에 따라 405로 먼저 막히기도 한다. 어느 쪽이든 거부되면 된다.
      assert.ok([403, 405].includes((await call(user, 'DELETE', path)).status))
    })
  }
  test('privacyadmin은 클레임을 볼 수 없고 규칙을 삭제할 수 없다', async () => {
    assert.equal((await call('privacyadmin', 'GET', '/Claims')).status, 403)
    assert.ok([403, 405].includes((await call('privacyadmin', 'DELETE', rulePath(ruleId(5)))).status))
  })
})

describe('AI 전송', () => {
  const original = {
    title: '환불 문의 010-9999-8888', customerName: '홍 길동',
    description: '저는 홍길동입니다. 계좌 110-123-456789로 환불해 주세요. 송장은 1234-5678-9012입니다.'
  }
  const createClaim = async () => (await call('agent', 'POST', '/Claims', { IsActiveEntity: true, ...original })).body.ID
  const readClaim = id => SELECT.one.from(db.Claims, id)
  const pause = () => new Promise(resolve => setTimeout(resolve, 500))

  test('AI에는 가린 복사본만 보내고 DB 원본은 바꾸지 않는다', async () => {
    aiRequests.length = 0
    const id = await createClaim()
    await until(async () => (await readClaim(id)).status_code === 'Drafted')

    const sent = JSON.stringify(aiRequests)
    for (const secret of ['홍길동', '홍 길동', '110-123-456789', '010-9999-8888']) {
      assert.ok(!sent.includes(secret), `AI로 전송됨: ${secret}`)
    }
    assert.ok(sent.includes('1234-5678-9012'), '송장번호는 남아야 한다')

    const { title, customerName, description } = await readClaim(id)
    assert.deepEqual({ title, customerName, description }, original)
  })

  // 저장 전 검사를 거치지 않고 DB에 직접 넣어서, 규칙이 망가진 상황을 만든다.
  const failures = {
    '문법이 틀린 규칙': () => UPDATE(db.MaskingRules, ruleId(5)).with({ pattern: '(' }),
    '끝나지 않는 규칙': () => UPDATE(db.MaskingRules, ruleId(5)).with({ pattern: '(.+)+\\n' }),
    '활성 규칙 없음': () => UPDATE(db.MaskingRules).set({ isActive: false }).where({ isActive: true })
  }
  for (const [title, breakRules] of Object.entries(failures)) {
    test(`마스킹 실패 시 AI를 호출하지 않고 New로 남긴다: ${title}`, async t => {
      const rules = await SELECT.from(db.MaskingRules)
      t.after(() => UPSERT.into(db.MaskingRules).entries(rules))
      await breakRules()
      aiRequests.length = 0

      const id = await createClaim()
      await pause()
      const response = await call('agent', 'POST', `${claimPath(id)}/VocService.generateAiResponse`, {})
      assert.equal(response.status, 500)
      assert.match(response.message, /AI를 호출하지 않았습니다/)

      assert.equal(aiRequests.length, 0)
      const claim = await readClaim(id)
      assert.equal(claim.status_code, 'New')
      assert.equal(claim.aiDraftReply, null)
      assert.equal(claim.description, original.description)
    })
  }

  test('규칙을 되돌리면 같은 클레임을 다시 처리할 수 있다', async () => {
    const { ID } = await SELECT.one.from(db.Claims).where({ status_code: 'New', title: original.title })
    const response = await call('agent', 'POST', `${claimPath(ID)}/VocService.generateAiResponse`, {})
    assert.equal(response.body.status_code, 'Drafted')
  })

  test('마스킹이 실패하면 매뉴얼 내용도 임베딩 API로 보내지 않는다', async t => {
    const rules = await SELECT.from(db.MaskingRules)
    t.after(() => UPSERT.into(db.MaskingRules).entries(rules))
    await failures['활성 규칙 없음']()
    aiRequests.length = 0
    const path = '/Manuals(ID=a1000000-0000-4000-8000-000000000001,IsActiveEntity=true)'
    assert.equal((await call('admin', 'PATCH', path, { content: '담당자 010-1234-5678' })).status, 200)
    await pause()
    assert.equal(aiRequests.length, 0)
  })
})
