# VOC AI 클레임

고객 문의(VOC)가 들어오면 AI가 **긴급도와 담당 부서를 정하고, 사내 매뉴얼을 근거로 답변 초안을 쓰는** SAP CAP 앱입니다. 상담원은 AI 결과를 검토·수정하고, 승인자가 최종 답변을 승인하거나 반려합니다.

- 로컬 PC(SQLite, 메모리 DB)에서 바로 실행되고, 나중에 SAP BTP(HANA Cloud, SAP AI Core, XSUAA)로 옮길 수 있는 표준 CAP 구조입니다.
- 화면은 코드 없이 어노테이션만으로 만든 SAP Fiori Elements 앱 4개입니다.
- AI에 보내기 전에 개인정보를 가리고(마스킹), 가리지 못하면 AI를 아예 호출하지 않습니다.

업무 요구사항은 [docs/requirements.md](docs/requirements.md), 기술 명세는 [PROMPT.md](PROMPT.md)에 있습니다.

---

## 빠른 시작

필요한 것: Node.js 22.12 이상, SAP CDS 개발 도구(`npm i -g @sap/cds-dk`)

```bash
npm install
cds watch
```

브라우저에서 **http://localhost:4004/launchpage.html** 을 열면 타일 4개가 있는 런치패드가 나옵니다. 타일을 누르면 로그인 창이 뜹니다.

| 계정 / 비밀번호 | 역할 | 할 수 있는 일 |
| --- | --- | --- |
| `agent` / `agent` | 상담원 | 클레임 조회·등록·수정, AI 답변 생성 |
| `approver` / `approver` | 승인자 | 클레임 조회, 승인, 반려 |
| `admin` / `admin` | 관리자 | 부서·매뉴얼·긴급도 관리, 상태 이름·색상 변경, 클레임 조회 |
| `privacyadmin` / `privacyadmin` | 개인정보 관리자 | 마스킹 규칙 조회·추가·수정, 마스킹 미리보기 (클레임은 볼 수 없음) |

로컬 전용 가짜 계정입니다(`package.json`의 `cds.requires.auth`). 브라우저는 로그인을 기억하므로, 다른 계정으로 보려면 InPrivate(시크릿) 창을 새로 여세요.

**알아 둘 점**

- DB는 메모리에 있습니다. 서버가 다시 시작되면(`cds watch`는 파일을 저장할 때마다 재시작) 처음 데이터로 돌아갑니다.
- 샘플 클레임 6건은 CSV로 바로 들어가서 자동 AI 분석을 거치지 않습니다. 상세 화면에서 **'AI 답변 생성'** 버튼을 눌러 처리하세요. 화면에서 새로 등록한 클레임은 저장 직후 AI가 뒤에서 돌고, 잠시 뒤 새로고침하면 결과가 보입니다.
- 런치패드는 로컬에서 모든 계정에 타일 4개를 다 보여줍니다. 권한이 없는 화면은 서버가 막습니다(Forbidden).

---

## AI 모드와 API 키

기본은 **mock 모드**(가짜 AI)라 API 키 없이 모든 기능이 동작합니다. 실제 OpenAI를 쓰려면:

```bash
cp .env.example .env     # 그리고 .env에 값을 채운다
```

| 변수 | 설명 | 기본값 |
| --- | --- | --- |
| `AI_MODE` | `mock` 또는 `openai` | `mock` |
| `OPENAI_API_KEY` | OpenAI API 키. **비어 있으면 `AI_MODE`와 상관없이 mock** | (없음) |
| `OPENAI_MODEL` | 답변 생성 모델 | `gpt-4o-mini` |
| `OPENAI_EMBEDDING_MODEL` | 매뉴얼 검색용 임베딩 모델 | `text-embedding-3-small` |

**.env를 읽는 방법**: CAP은 `.env`를 `process.env`에 자동으로 넣어 주지 않습니다. 그래서 [srv/server.js](srv/server.js)에서 Node.js 내장 기능 `process.loadEnvFile()`로 직접 읽습니다(추가 패키지 없음). 터미널에서 이미 설정한 환경변수가 있으면 그 값이 `.env`보다 우선합니다. `.env`와 `.env.*`는 `.gitignore`에 있어 Git에 올라가지 않고, `.env.example`만 올라갑니다.

| | mock 모드 | openai 모드 |
| --- | --- | --- |
| 부서·긴급도 분류 | 테이블의 키워드(`keywords`) 일치 | LLM이 부서 설명(`description`)을 보고 판단 |
| 매뉴얼 검색 (RAG) | 키워드 점수 | 임베딩 벡터의 코사인 유사도 |
| 답변 초안 | 템플릿 문장 | LLM 생성 |

---

## 아키텍처

```
app/                     Fiori Elements 앱 4개 + 로컬 런치패드 (화면 설정은 annotations.cds 하나)
  annotations.cds        목록·상세 화면, 버튼 활성 조건, 드롭다운
  launchpage.html        로컬 시험용 런치패드 (타일 4개)
  claims/ departments/ manuals/ maskingrules/   각 앱의 manifest.json
_i18n/                   화면 라벨, 서버 오류 메시지 (한국어)
srv/
  voc-service.cds        서비스 정의, 역할별 권한(@restrict)
  voc-service.js         상태 전이, 자동 AI 실행, 저장 규칙
  lib/ai-service.js      AI 호출은 모두 이 파일에만 (mock / openai)
  lib/masking.js         마스킹 규칙 실행·검사 엔진
  prompts/               LLM에 보내는 프롬프트 템플릿
db/
  schema.cds             데이터 모델
  data/*.csv             초기 데이터
test/                    자동 테스트, 시나리오(requests.http)
```

**처리 흐름**

```
상담원이 클레임 저장 ─▶ (저장 완료 후 별도 트랜잭션) ─▶ 마스킹 ─▶ 매뉴얼 검색 ─▶ AI 호출 ─▶ '초안 작성'
                                                    └ 실패하면 AI 호출 안 함, '신규'로 남음
승인자 ─▶ 승인('승인', 이후 잠김) 또는 반려('반려', 다시 AI 생성 가능)
```

- **AI 응답을 기다리지 않는 저장**: AI는 클레임 저장 트랜잭션이 끝난 뒤 따로 돕니다. AI가 실패해도 클레임 등록은 성공합니다.
- **AI 공급자 교체 지점**: `voc-service.js`는 AI가 무엇인지 모릅니다. 공급자는 [ai-service.js](srv/lib/ai-service.js)의 `PROVIDERS`에 같은 모양으로 추가하면 됩니다.
- **담당자가 고친 값 보호**: 상담원이 부서·긴급도를 바꾸면 서버가 '직접 수정' 표시를 남기고, AI를 다시 돌려도 그 값은 덮어쓰지 않습니다. AI의 첫 추천값은 정확도 측정을 위해 따로 고정해 둡니다.

### 하드코딩 대신 테이블로 관리한 이유

부서, 긴급도, 처리 상태, 마스킹 규칙처럼 **운영 중에 바뀔 수 있는 값은 코드가 아니라 테이블**에 둡니다. SAP ERP의 Customizing 테이블과 같은 생각입니다.

| 테이블 | 코드 대신 테이블에 둔 것 | 효과 |
| --- | --- | --- |
| Departments | 부서 목록, 부서 설명(LLM 분류 기준), 분류 키워드 | 관리자가 화면에서 부서를 추가하면 **코드 수정·재배포 없이** AI가 그 부서로 분류 |
| Urgencies | 긴급도 이름, 색상, 키워드 | 이름·색상·분류 기준을 데이터로 변경 |
| ClaimStatuses | 상태 이름, 색상 | 코드는 로직이 쓰므로 고정, 표시만 변경 |
| Manuals | AI 답변의 근거 매뉴얼, 사용 여부 | 폐지된 규정은 '사용 안 함'으로 검색에서 제외 |
| MaskingRules | 개인정보 탐지 규칙 | 개인정보 관리자가 규칙을 추가하면 바로 반영 |

검색 개수(`topK`)와 최소 유사도(`minScore`), AI 시간 제한, 마스킹 실행 시간 제한 같은 숫자도 코드가 아니라 `package.json`의 `cds.voc` 설정에 있습니다.

---

## 개인정보 마스킹

외부 AI로 나가는 글(LLM에 보내는 문의 제목·내용, 임베딩용 문의와 매뉴얼)은 **보내기 전에 복사본에서 개인정보를 가립니다.** DB의 원본은 바뀌지 않고, 고객명 칸은 아예 보내지 않습니다.

```
"저는 홍길동입니다. 010-1234-5678, 송장 1234-5678-9012"
  → "저는 [이름]입니다. [전화번호], 송장 1234-5678-9012"
```

### 설계

- **규칙은 테이블(`MaskingRules`)에 있습니다.** [masking.js](srv/lib/masking.js)는 규칙을 실행·검사하는 엔진만 갖습니다. 새로운 탐지 방식이 필요할 때만 코드를 고치고, 같은 방식의 규칙 추가·수정은 화면에서 끝납니다.
  - `PATTERN`: 정규식 모양으로 찾기 (이메일, 주민등록번호, 카드번호, 전화번호, 주소)
  - `CONTEXT`: 정규식 + 근처에 문맥 단어가 있어야 가림 (예: '계좌', '은행' 근처의 숫자만 계좌번호로)
  - `FIELD`: 클레임의 다른 칸 값과 같은 글자 (예: 본문에 나온 고객명)
- **잘못된 규칙은 저장 전에 막습니다.** 정규식 문법, 예시 문장의 실제 결과가 기대 결과와 같은지, 실행 시간이 너무 길지 않은지(ReDoS) 검사합니다. 실제 마스킹도 시간 제한 안에서만 정규식을 실행합니다.
- **실패하면 AI를 호출하지 않습니다(fail-closed).** 규칙 실행 오류, 시간 초과, 규칙을 읽지 못함, 사용 중인 규칙 0건 중 하나라도 생기면 AI 호출과 임베딩을 모두 멈추고 클레임을 그대로 둡니다. **가리지 못한 글은 밖으로 나가지 않습니다.**
- **마스킹 규칙은 개인정보 관리자만** 보고 고칠 수 있고, 삭제 대신 '사용 안 함'으로 끕니다. '마스킹 미리보기'로 문장을 넣어 현재 규칙의 결과를 확인할 수 있습니다(저장·AI 호출 없음).

### 과탐(지나치게 가림)을 택한 이유

마스킹은 두 방향으로 틀릴 수 있습니다. 개인정보가 아닌 것을 가리는 **과탐**은 AI 답변이 조금 덜 정확해지는 정도지만, 개인정보를 놓치는 **미탐**은 고객 정보가 외부로 나가는 사고입니다. 그래서 애매하면 가리는 쪽을 택했습니다. 다만 송장번호·주문번호·금액·날짜처럼 **문의를 이해하는 데 꼭 필요한 정보**는 가리지 않도록 테스트([test/masking.test.js](test/masking.test.js))로 지킵니다.

### 정규식 마스킹의 한계

규칙 기반이라 아래 경우는 잡지 못합니다.

- **성을 뺀 이름**: "길동이가 받았어요"처럼 고객명과 다르게 쓴 이름
- **문맥 단어가 없는 계좌번호**: "110-123-456789로 보내 주세요"처럼 '계좌·은행' 같은 단어가 근처에 없는 경우
- **풀어 쓴 주소**: "강남역 3번 출구 앞 빌라 2층"처럼 정해진 주소 형식이 아닌 경우

### 운영 단계 계획

- **SAP AI Core 데이터 마스킹을 2차로 추가**: BTP로 옮기면 SAP AI Core 오케스트레이션의 데이터 마스킹(DPI) 모듈을 함께 씁니다. 우리 마스킹은 그대로 두고 두 겹으로 막습니다.
- **입력 설계 개선**: 환불 계좌·연락처를 문의 본문이 아닌 별도 입력 칸으로 받아, 처음부터 본문에 개인정보가 섞이지 않게 합니다.
- **예외 사전 보강**: 지하철역·행정동 공공데이터를 예외 사전으로 넣어 "이수역"처럼 이름과 같은 지명을 더 정확히 구분합니다.

---

## 테스트

```bash
npm test
```

외부 호출 없이 실행됩니다(가짜 OpenAI 서버 사용).

- [test/masking.test.js](test/masking.test.js): 가려야 하는 예시와 가리면 안 되는 예시를 CSV의 규칙으로 검증하는 회귀 테스트
- [test/masking-service.test.js](test/masking-service.test.js): 서버를 띄워 규칙 저장 검사, 마스킹 실패 시 AI 미호출, DB 원본 보존, 역할별 권한을 확인

**시나리오 테스트** ([test/requests.http](test/requests.http)): 클레임 생성부터 승인·반려, 권한, 부서 추가, 마스킹 규칙 반영까지 14가지 시나리오입니다. VS Code의 REST Client 확장을 설치하고 `cds watch` 실행 후, 요청 위의 "Send Request"를 위에서부터 순서대로 누릅니다. 각 요청 위에 기대 결과가 적혀 있습니다.

---

## 향후 BTP 배포 계획

| 로컬 | BTP | 바꿀 곳 |
| --- | --- | --- |
| SQLite (메모리) | SAP HANA Cloud | `package.json`의 `cds.requires.db`. 임베딩은 JSON 문자열 대신 벡터 전용 타입 `cds.Vector`와 HANA 벡터 검색으로 교체 가능 |
| mock / OpenAI | SAP AI Core (Generative AI Hub) | `ai-service.js`의 `PROVIDERS`에 `aicore` 공급자 추가(`@sap-ai-sdk/orchestration`). 오케스트레이션의 데이터 마스킹을 2차로 적용 |
| 가짜 계정 4개 (mocked) | XSUAA | 역할(Agent, Approver, Admin, PrivacyAdmin)은 그대로 쓰고 `xs-security.json`과 역할 컬렉션으로 사용자에게 부여 |
| 로컬 런치패드 (`launchpage.html`) | SAP Build Work Zone | 앱 4개를 HTML5 Application Repository에 올리고 Work Zone에 등록. 역할별로 보이는 타일을 나눔 |

배포에는 `mta.yaml`, `xs-app.json`(approuter) 같은 파일이 추가로 필요하며, 이번 범위에는 넣지 않았습니다.
