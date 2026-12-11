import cds from '@sap/cds'
import { createAiService } from './lib/ai-service.js'
import { maskPersonalData, validateRule } from './lib/masking.js'

const LOG = cds.log('voc')

// 상태 전이 규칙에 쓰는 코드값. 화면에 보이는 이름과 색상은 ClaimStatuses 테이블에서 관리한다.
const Status = { New: 'New', Drafted: 'Drafted', Approved: 'Approved', Rejected: 'Rejected' }
const UNASSIGNED = 'Unassigned'

// AI 생성을 실행할 수 있는 상태 (Approved만 제외)
const CAN_GENERATE = [Status.New, Status.Drafted, Status.Rejected]

// 사용자의 저장 요청으로는 절대 바뀌면 안 되는 필드
const SYSTEM_FIELDS = [
  'status_code', 'finalReply', 'rejectReason', 'matchedManuals',
  'aiSuggestedUrgency', 'aiSuggestedDepartment', 'aiModel', 'aiGeneratedAt'
]

// 담당자가 고칠 수 있는 분류 필드와, 수정 여부를 기록하는 플래그
const MANUAL_FLAGS = { urgency_code: 'urgencyManuallySet', department_code: 'departmentManuallySet' }

// 비어 있거나 '미지정'이면 담당자가 값을 정하지 않은 것으로 본다.
const isSet = value => !!value && value !== UNASSIGNED

// 요청이 가리키는 데이터의 ID
const idOf = req => req.params?.at(-1)?.ID ?? req.params?.at(-1) ?? req.data.ID

export default class VocService extends cds.ApplicationService {
  async init() {
    const { Claims, Manuals, Departments, Urgencies, MaskingRules } = this.entities
    const db = cds.entities('sap.voc')
    const ai = createAiService()

    const readMaskingRules = () => SELECT.from(db.MaskingRules).where({ isActive: true }).orderBy('priority', 'ID')

    // ========================================================
    // 클레임 생성·수정 규칙
    // ========================================================

    this.before('CREATE', Claims, req => {
      const { data } = req
      data.status_code = Status.New
      data.urgency_code ??= UNASSIGNED
      for (const [field, flag] of Object.entries(MANUAL_FLAGS)) data[flag] = isSet(data[field])
    })

    // draft에서 담당자가 분류를 고치면 바로 표시해 둔다. (아래 UPDATE의 '오래된 draft' 처리에 쓴다)
    this.before('PATCH', Claims.drafts, req => {
      for (const [field, flag] of Object.entries(MANUAL_FLAGS)) {
        if (field in req.data) req.data[flag] = isSet(req.data[field])
      }
    })

    // 승인된 클레임은 편집을 시작할 수 없다.
    this.before('EDIT', Claims, async req => {
      const claim = await SELECT.one.from(db.Claims, idOf(req)).columns('status_code')
      if (claim?.status_code === Status.Approved) req.reject(409, 'CLAIM_LOCKED')
    })

    // 활성 데이터 수정: 직접 PATCH와 draft 저장이 모두 여기를 지난다.
    this.before('UPDATE', Claims, async req => {
      const { data } = req
      const current = await SELECT.one.from(db.Claims, idOf(req)).forUpdate()
      if (!current) return req.reject(404, 'CLAIM_NOT_FOUND')
      if (current.status_code === Status.Approved) return req.reject(409, 'CLAIM_LOCKED')

      // draft는 편집을 시작할 때의 값을 통째로 들고 있다.
      // 편집하는 사이에 AI가 실행됐다면, 그 옛 값이 새 AI 결과를 덮어쓰지 않게 한다.
      const isStaleDraft = 'aiGeneratedAt' in data && data.aiGeneratedAt !== current.aiGeneratedAt
      if (isStaleDraft) delete data.aiDraftReply

      for (const [field, flag] of Object.entries(MANUAL_FLAGS)) {
        if (isStaleDraft && !data[flag]) delete data[field]
        delete data[flag]
        if (!(field in data)) continue
        if (field === 'urgency_code') data[field] ??= UNASSIGNED
        if (data[field] !== current[field]) data[flag] = isSet(data[field])
      }

      for (const field of SYSTEM_FIELDS) delete data[field]
    })

    // ========================================================
    // AI 답변 생성
    // ========================================================

    /**
     * AI로 클레임을 분류하고 답변 초안을 저장한다.
     * 읽기와 쓰기를 짧은 트랜잭션 두 개로 나눈다.
     * AI 응답을 기다리는 동안 DB 연결을 붙잡고 있지 않기 위해서다.
     */
    const runAi = async (ID, user) => {
      const input = await cds.tx({ user }, async () => {
        const claim = await SELECT.one.from(db.Claims, ID)
        assertStatus(claim, CAN_GENERATE)
        const [departments, urgencies, manuals] = [
          await SELECT.from(db.Departments).columns('code', 'name', 'description', 'keywords', 'isDefault', 'isActive').orderBy('code'),
          await SELECT.from(db.Urgencies).columns('code', 'name', 'criticality', 'keywords').orderBy('code'),
          // RAG는 사용 중인 매뉴얼만 검색한다.
          await SELECT.from(db.Manuals).columns('ID', 'title', 'department_code', 'content', 'embedding')
            .where({ isActive: true }).orderBy('ID')
        ]
        return { claim, departments, urgencies, manuals, maskingRules: await readMaskingRules() }
      })

      const result = await ai.generate(input)

      await cds.tx({ user }, async () => {
        // 기다리는 사이에 상태나 담당자 수정 여부가 바뀌었을 수 있으므로 다시 읽는다.
        const claim = await SELECT.one.from(db.Claims, ID).forUpdate()
        assertStatus(claim, CAN_GENERATE)

        const changes = {
          // 항상 갱신
          aiDraftReply: result.draftReply,
          matchedManuals: result.matchedManuals,
          aiModel: result.model,
          aiGeneratedAt: new Date().toISOString(),
          status_code: Status.Drafted
        }
        // 첫 생성 때만 저장 (AI 정확도 측정용 원본)
        if (!claim.aiGeneratedAt) {
          changes.aiSuggestedUrgency = result.urgency
          changes.aiSuggestedDepartment = result.department
        }
        // 담당자가 고친 값은 유지
        if (!claim.urgencyManuallySet) changes.urgency_code = result.urgency
        if (!claim.departmentManuallySet) changes.department_code = result.department

        await UPDATE(db.Claims, ID).with(changes)
      })
    }

    this.on('generateAiResponse', Claims, async req => {
      const ID = idOf(req)
      try {
        await runAi(ID, req.user)
      } catch (error) {
        if (error.code in { CLAIM_NOT_FOUND: 1, CLAIM_WRONG_STATUS: 1 }) throw error
        // 제공자의 자세한 오류는 로그에만 남기고, 사용자에게는 일반 메시지를 보낸다.
        LOG.error(`AI 생성 실패 (클레임 ${ID}):`, error)
        if (error.code === 'MASKING_FAILED') return req.reject(500, 'MASKING_FAILED')
        return req.reject(502, 'AI_FAILED')
      }
      return readClaim(ID)
    })

    // 자동 트리거: 새 클레임이 커밋된 뒤 백그라운드에서 실행한다.
    // AI나 마스킹이 실패해도 클레임은 이미 저장되어 있고, 상태는 New로 남는다.
    this.after('CREATE', Claims, (_, req) => {
      const { user, data: { ID } } = req
      req.on('succeeded', () => {
        cds.spawn({ user }, () =>
          runAi(ID, user).catch(error => LOG.error(`AI 자동 생성 실패 (클레임 ${ID}):`, error))
        )
      })
    })

    // ========================================================
    // 승인·반려
    // ========================================================

    this.on('approveClaim', Claims, req => {
      const { finalText } = req.data
      return finish(idOf(req), { status_code: Status.Approved, finalReply: finalText })
    })

    this.on('rejectClaim', Claims, req => {
      const { reason } = req.data
      return finish(idOf(req), { status_code: Status.Rejected, rejectReason: reason })
    })

    // Drafted인 클레임만 바꾼다.
    const finish = async (ID, changes) => {
      const claim = await SELECT.one.from(db.Claims, ID).columns('status_code').forUpdate()
      assertStatus(claim, [Status.Drafted])
      await UPDATE(db.Claims, ID).with(changes)
      return readClaim(ID)
    }

    // 편집 중인 draft에서는 액션을 실행할 수 없다.
    this.on(['generateAiResponse', 'approveClaim', 'rejectClaim'], Claims.drafts, req =>
      req.reject(409, 'CLAIM_DRAFT_NOT_ALLOWED')
    )

    const assertStatus = (claim, allowed) => {
      if (!claim) throw cds.error({ status: 404, code: 'CLAIM_NOT_FOUND', message: 'CLAIM_NOT_FOUND' })
      if (!allowed.includes(claim.status_code)) {
        throw cds.error({
          status: 409, code: 'CLAIM_WRONG_STATUS', message: 'CLAIM_WRONG_STATUS', args: [claim.status_code]
        })
      }
    }

    const readClaim = ID => this.run(SELECT.one.from(Claims).where({ ID, IsActiveEntity: true }))

    // ========================================================
    // 코드 테이블 관리
    // ========================================================

    // 이미 있는 코드로 추가하면 DB 오류 대신 알아볼 수 있는 메시지를 보낸다.
    this.before('CREATE', Departments, async req => {
      const { code } = req.data
      if (await SELECT.one.from(db.Departments, code).columns('code')) req.reject(409, 'CODE_EXISTS', 'code', [code])
    })

    // 기본 부서는 하나만 둔다: 새로 지정하면 기존 기본 부서는 해제한다.
    this.after(['CREATE', 'UPDATE'], Departments, async (_, req) => {
      if (!req.data.isDefault) return
      await UPDATE(db.Departments).set({ isDefault: false }).where({ isDefault: true, code: { '!=': req.data.code } })
    })

    // 사용 중인 코드는 삭제할 수 없다. (부서는 isActive = false로 사용을 멈출 수 있다)
    this.before('DELETE', Departments, async req => {
      const code = req.data.code
      const used =
        (await SELECT.one.from(db.Claims).columns('ID').where({ department_code: code })) ||
        (await SELECT.one.from(db.Manuals).columns('ID').where({ department_code: code }))
      if (used) req.reject(409, 'CODE_IN_USE')
    })

    this.before('DELETE', Urgencies, async req => {
      const code = req.data.code
      if (code === UNASSIGNED) return req.reject(409, 'CODE_REQUIRED_BY_SYSTEM')
      if (await SELECT.one.from(db.Claims).columns('ID').where({ urgency_code: code })) req.reject(409, 'CODE_IN_USE')
    })

    // ========================================================
    // 마스킹 규칙
    // ========================================================

    // FIELD 규칙이 비교할 수 있는 클레임 필드
    const claimFields = Object.values(db.Claims.elements).filter(e => e.type === 'cds.String').map(e => e.name)

    // 검사를 통과하지 못한 규칙은 저장하지 않는다.
    this.before(['CREATE', 'UPDATE'], MaskingRules, async req => {
      // 일부 필드만 수정하는 요청도 있으므로, 저장된 값과 합쳐서 완성된 규칙으로 검사한다.
      const current = req.event === 'UPDATE' ? await SELECT.one.from(db.MaskingRules, idOf(req)) : null
      const rule = { ...current, ...req.data }
      for (const { code, target, args } of validateRule(rule, { ...cds.env.voc.masking, fieldNames: claimFields })) {
        req.error(400, code, target, args)
      }
    })

    this.on('previewMasking', async req => {
      const { text, customerName } = req.data
      const { timeoutMs, previewMessageLength } = cds.env.voc.masking
      // 실제 클레임과 같은 모양으로 넘긴다. 입력받지 않은 필드는 빈 값으로 둔다.
      const fields = { ...Object.fromEntries(claimFields.map(name => [name, null])), customerName }
      let masked
      try {
        masked = maskPersonalData(text, { rules: await readMaskingRules(), fields, timeoutMs })
      } catch (error) {
        LOG.error('마스킹 미리보기 실패:', error)
        return req.reject(500, 'MASKING_PREVIEW_FAILED')
      }
      // Fiori는 unbound action이 돌려준 값을 보여주지 않으므로 메시지로도 보낸다. (응답 헤더로 나가서 길이를 줄인다)
      req.info(masked.length > previewMessageLength ? `${masked.slice(0, previewMessageLength)}…` : masked)
      return masked
    })

    // ========================================================
    // 매뉴얼 임베딩
    // ========================================================

    // 비어 있는 임베딩만 계산한다. 실패한 매뉴얼은 비어 있는 채로 남아 다음 시작 때 다시 시도된다.
    const fillEmbeddings = async (where = {}) => {
      const { manuals, maskingRules } = await cds.tx({ user: cds.User.privileged }, async () => ({
        manuals: await SELECT.from(db.Manuals).columns('ID', 'title', 'content', 'modifiedAt').where({ ...where, embedding: null }),
        maskingRules: await readMaskingRules()
      }))
      for (const manual of manuals) {
        try {
          const embedding = await ai.embedManual(manual, maskingRules)
          // 계산하는 사이에 내용이 또 바뀌었으면 저장하지 않는다. (바뀐 내용은 그 수정이 따로 계산한다)
          await cds.tx({ user: cds.User.privileged }, () =>
            UPDATE(db.Manuals)
              .set({ embedding, embeddingUpdatedAt: new Date().toISOString() })
              .where({ ID: manual.ID, modifiedAt: manual.modifiedAt })
          )
        } catch (error) {
          LOG.error(`임베딩 계산 실패 (매뉴얼 ${manual.ID}):`, error)
        }
      }
    }

    // 제목이나 내용이 바뀌면 같은 트랜잭션에서 옛 임베딩을 비운다. 옛 내용으로 검색되는 일을 막는다.
    // draft 저장은 바뀌지 않은 필드까지 모두 넘기므로, 기존 값과 비교해서 실제로 바뀌었는지 확인한다.
    this.before('UPDATE', Manuals, async req => {
      const { data } = req
      delete data.embeddingUpdatedAt // draft에 복사된 옛 시각이 최신 값을 덮어쓰지 않게 한다
      const ID = idOf(req)
      const current = await SELECT.one.from(db.Manuals, ID).columns('title', 'content')
      const isChanged = current && ['title', 'content'].some(f => f in data && data[f] !== current[f])
      if (isChanged) await UPDATE(db.Manuals, ID).with({ embedding: null, embeddingUpdatedAt: null })
    })

    if (ai.usesEmbeddings) {
      const inBackground = where => cds.spawn({ user: cds.User.privileged }, () => fillEmbeddings(where))

      this.after(['CREATE', 'UPDATE'], Manuals, (_, req) => {
        const { ID } = req.data
        req.on('succeeded', () => inBackground({ ID }))
      })
      cds.once('served', () => inBackground())
    }

    return super.init()
  }
}
