import cds from '@sap/cds'
import { readFileSync } from 'node:fs'
import { maskPersonalData } from './masking.js'

// ============================================================
// AI 계층
// - 임베딩, 매뉴얼 검색(RAG), 분류, 답변 초안 생성을 모두 여기서 처리한다.
// - 밖(voc-service.js)에서는 createAiService()가 돌려주는 메서드만 쓴다.
//   어떤 AI 제공자를 쓰는지는 이 파일만 안다.
// - 새 제공자(예: aicore)는 아래 PROVIDERS에 같은 모양으로 추가하면 된다.
// ============================================================

const LOG = cds.log('voc-ai')

// 로직이 직접 쓰는 긴급도 코드: 긴급도를 정할 수 없을 때의 값
const UNASSIGNED = 'Unassigned'

// ------------------------------------------------------------
// 프롬프트 템플릿
// ------------------------------------------------------------
const loadTemplate = name => readFileSync(new URL(`../prompts/${name}.txt`, import.meta.url), 'utf8').trim()

const TEMPLATES = {
  system: loadTemplate('system'),
  user: loadTemplate('user'),
  mockReply: loadTemplate('mock-reply'),
  mockReplyNoManual: loadTemplate('mock-reply-no-manual')
}

// {{이름}} 자리를 값으로 채운다. 한 번만 훑으므로 값 안에 든 {{...}}는 다시 바뀌지 않는다.
const fill = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '')

// LLM에 보낼 메시지를 만든다. inquiry는 이미 마스킹된 { title, description }이다.
export function buildMessages({ inquiry, departments, urgencies, manuals }) {
  return [
    {
      role: 'system',
      content: fill(TEMPLATES.system, {
        urgencies: urgencies
          .map(u => `- ${u.code} (${u.name})${u.keywords ? `: 예) ${u.keywords}` : ''}`)
          .join('\n'),
        departments: departments.map(d => `- ${d.code} (${d.name}): ${d.description ?? ''}`).join('\n')
      })
    },
    {
      role: 'user',
      content: fill(TEMPLATES.user, {
        manuals: manuals.map(m => `■ ${m.title}\n${m.content}`).join('\n\n') || '(관련 매뉴얼 없음)',
        // JSON 문자열로 감싸서 문의 내용이 데이터라는 경계를 분명히 한다.
        inquiry: JSON.stringify(inquiry)
      })
    }
  ]
}

// ------------------------------------------------------------
// 공통 계산
// ------------------------------------------------------------
const toKeywords = text => (text ?? '').split(',').map(k => k.trim()).filter(Boolean)
const findKeywords = (text, keywords) => toKeywords(keywords).filter(k => text.includes(k))

function cosineSimilarity(a, b) {
  if (a.length !== b.length) return 0 // 다른 임베딩 모델로 만든 벡터는 비교할 수 없다
  let dot = 0, normA = 0, normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] ** 2
    normB += b[i] ** 2
  }
  return normA && normB ? dot / Math.sqrt(normA * normB) : 0
}

// ------------------------------------------------------------
// 제공자 1: mock (외부 호출 없이 테이블의 키워드로 동작)
// ------------------------------------------------------------
function createMockProvider() {
  return {
    model: 'mock',
    usesEmbeddings: false,

    // 문의에서 찾은 부서 키워드 중, 그 매뉴얼과 관련된 키워드의 비율을 유사도로 쓴다.
    async scoreManuals(text, manuals, departments) {
      const found = departments.flatMap(d =>
        findKeywords(text, d.keywords).map(keyword => ({ keyword, department: d.code }))
      )
      return manuals.map(manual => {
        const manualText = `${manual.title} ${manual.content}`
        const related = found.filter(
          f => f.department === manual.department_code || manualText.includes(f.keyword)
        )
        return { manual, score: found.length ? related.length / found.length : 0 }
      })
    },

    async classifyAndDraft({ inquiry, departments, defaultDepartment, urgencies, manuals }) {
      const text = `${inquiry.title} ${inquiry.description}`

      // 부서: 키워드가 가장 많이 나온 부서. 하나도 없으면 기본 부서.
      const best = departments
        .map(d => ({ department: d, hits: findKeywords(text, d.keywords).length }))
        .reduce((a, b) => (b.hits > a.hits ? b : a), { department: defaultDepartment, hits: 0 })

      // 긴급도: 키워드가 걸린 것 중 가장 급한 것. criticality는 1이 가장 급하고 0은 '미지정'이다.
      const urgency = urgencies
        .filter(u => u.criticality > 0 && findKeywords(text, u.keywords).length)
        .sort((a, b) => a.criticality - b.criticality)[0]

      return {
        urgency: urgency?.code,
        department: best.department?.code,
        draftReply: fill(manuals.length ? TEMPLATES.mockReply : TEMPLATES.mockReplyNoManual, {
          title: inquiry.title,
          department: best.department?.name,
          manuals: manuals.map(m => m.title).join(', ')
        })
      }
    }
  }
}

// ------------------------------------------------------------
// 제공자 2: OpenAI
// ------------------------------------------------------------
function createOpenAiProvider() {
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini'
  const embeddingModel = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small'

  // mock 모드에서는 openai 패키지를 불러오지 않도록 처음 쓸 때 만든다.
  let client
  const getClient = () =>
    (client ??= import('openai').then(
      ({ default: OpenAI }) => new OpenAI({ timeout: cds.env.voc.ai.timeoutMs, maxRetries: cds.env.voc.ai.maxRetries })
    ))

  const embed = async text => {
    const openai = await getClient()
    const response = await openai.embeddings.create({ model: embeddingModel, input: text })
    return response.data[0].embedding
  }

  return {
    model: `openai/${model}`,
    usesEmbeddings: true,
    embed,

    async scoreManuals(text, manuals) {
      const searchable = manuals.filter(m => m.embedding)
      if (!searchable.length) return []
      const vector = await embed(text)
      return searchable.map(manual => ({
        manual,
        score: cosineSimilarity(vector, JSON.parse(manual.embedding))
      }))
    },

    async classifyAndDraft({ inquiry, departments, urgencies, manuals }) {
      const openai = await getClient()
      const response = await openai.chat.completions.create({
        model,
        messages: buildMessages({ inquiry, departments, urgencies, manuals }),
        response_format: { type: 'json_object' }
      })
      return JSON.parse(response.choices[0].message.content)
    }
  }
}

const PROVIDERS = { mock: createMockProvider, openai: createOpenAiProvider }

// ------------------------------------------------------------
// 밖에서 쓰는 인터페이스
// ------------------------------------------------------------
export function createAiService() {
  // API 키가 없으면 AI_MODE와 상관없이 mock으로 동작한다.
  const mode = process.env.OPENAI_API_KEY ? process.env.AI_MODE || 'mock' : 'mock'
  if (!Object.hasOwn(PROVIDERS, mode)) {
    throw new Error(`지원하지 않는 AI_MODE입니다: ${mode} (사용 가능: ${Object.keys(PROVIDERS).join(', ')})`)
  }
  const provider = PROVIDERS[mode]()
  LOG.info(`AI 모드: ${provider.model}`)

  return {
    /** 매뉴얼 임베딩을 미리 계산해 두어야 하는 제공자인지 */
    usesEmbeddings: provider.usesEmbeddings,

    /** 매뉴얼의 임베딩을 계산해 DB에 저장할 JSON 문자열로 돌려준다. */
    async embedManual({ title, content }, maskingRules) {
      const text = maskPersonalData(`${title}\n${content}`, {
        rules: maskingRules, timeoutMs: cds.env.voc.masking.timeoutMs
      })
      return JSON.stringify(await provider.embed(text))
    },

    /**
     * 문의를 분류하고 답변 초안을 만든다.
     * 허용되는 부서와 긴급도, 마스킹 규칙은 호출하는 쪽이 테이블에서 읽어 넘겨준다.
     * claim의 다른 필드(고객명 등)는 본문에서 찾아 가리는 데만 쓰고, AI에는 보내지 않는다.
     * @returns {{ urgency, department, draftReply, matchedManuals, model }}
     * @throws {MaskingError} 마스킹에 실패한 경우. 이때 AI는 호출되지 않는다.
     */
    async generate({ claim, departments, urgencies, manuals, maskingRules }) {
      // 마스킹된 복사본을 만든다. 실패하면 여기서 오류가 나므로 AI 호출까지 가지 않는다.
      // 이 지점부터는 복사본만 쓰고, 제공자에게 원본과 고객명을 넘기지 않는다.
      const masking = { rules: maskingRules, fields: claim, timeoutMs: cds.env.voc.masking.timeoutMs }
      const inquiry = {
        title: maskPersonalData(claim.title, masking),
        description: maskPersonalData(claim.description, masking)
      }
      const activeDepartments = departments.filter(d => d.isActive)
      const defaultDepartment = departments.find(d => d.isDefault)

      // ① RAG: 유사도가 기준 이상인 매뉴얼을 높은 순서로 topK개 고른다.
      const { topK, minScore } = cds.env.voc.rag
      const scored = await provider.scoreManuals(
        `${inquiry.title}\n${inquiry.description}`, manuals, activeDepartments
      )
      const matched = scored
        .filter(s => s.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK)
        .map(s => s.manual)

      // ② 분류와 답변 초안 생성
      const result = await provider.classifyAndDraft({
        inquiry, departments: activeDepartments, defaultDepartment, urgencies, manuals: matched
      })
      if (typeof result?.draftReply !== 'string' || !result.draftReply.trim()) {
        throw new Error('AI 응답에 답변 초안(draftReply)이 없습니다.')
      }

      // ③ 테이블에 없는 코드가 오면 안전한 값으로 보정한다.
      return {
        urgency: urgencies.some(u => u.code === result.urgency) ? result.urgency : UNASSIGNED,
        department: activeDepartments.some(d => d.code === result.department)
          ? result.department
          : defaultDepartment?.code ?? null,
        draftReply: result.draftReply.trim(),
        matchedManuals: matched.map(m => m.title).join(', '),
        model: provider.model.slice(0, 50) // Claims.aiModel 길이에 맞춘다
      }
    }
  }
}
