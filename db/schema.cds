namespace sap.voc;

using {
    cuid,
    managed,
    sap.common.CodeList
} from '@sap/cds/common';

// ============================================================
// 코드 테이블 (Customizing 성격)
// - 운영 중에 바뀔 수 있는 값은 코드가 아니라 이 테이블에서 관리한다.
// - CodeList aspect가 name(다국어 지원), descr 필드와
//   Value Help 기본 설정(@cds.odata.valuelist)을 제공한다.
// ============================================================

/**
 * 부서 (클레임 담당 조직)
 * description은 LLM이 부서를 고를 때, keywords는 mock 모드가 분류할 때 기준으로 쓴다.
 */
entity Departments : CodeList {
    key code        : String(20);
        name        : localized String(50);   // CodeList의 name 길이를 명세(50)에 맞게 재정의
        description : String(500);            // 이 부서가 맡는 문의 설명 (LLM 분류 기준)
        keywords    : String(500);            // mock 분류용 키워드, 쉼표로 구분
        isDefault   : Boolean default false;  // 분류가 안 될 때 보낼 기본 부서 (1개만 true)
        isActive    : Boolean default true;   // false면 분류 대상과 드롭다운에서 제외
}

/**
 * 긴급도
 * 코드값(High, Medium, Low, Unassigned)은 LLM 응답 검증에 쓰고,
 * 화면 표시명(name)과 색상(criticality)은 테이블에서 관리한다.
 * keywords는 mock 모드가 긴급도를 정할 때 기준으로 쓴다. (Departments.keywords와 같은 방식)
 */
entity Urgencies : CodeList {
    key code        : String(20);
        criticality : Integer default 0;      // 1=빨강, 2=노랑, 3=초록, 0=기본
        keywords    : String(500);            // mock 분류용 키워드, 쉼표로 구분
}

/**
 * 처리 상태
 * 코드값(New, Drafted, Approved, Rejected)은 상태 전이 로직에서 쓰므로 고정한다.
 * 화면 표시명(name)과 색상(criticality)만 테이블에서 관리한다.
 */
entity ClaimStatuses : CodeList {
    key code        : String(20);
        criticality : Integer default 0;
}

// ============================================================
// 업무 데이터
// ============================================================

/**
 * 고객 클레임 (VOC)
 */
entity Claims : cuid, managed {
    title                 : String(100);
    customerName          : String(50);                          // 개인정보: LLM에 보내지 않는다
    description           : LargeString;                         // 상세 문의 내용 (LLM에는 마스킹 후 전송)

    // --- 최종값 (담당자가 수정 가능) ---
    urgency               : Association to Urgencies default 'Unassigned';
    department            : Association to Departments;
    status                : Association to ClaimStatuses default 'New';

    // --- 담당자 수정 여부 플래그 ---
    // 사용자가 urgency/department를 직접 바꾸면 true가 된다.
    // AI 재생성은 플래그가 false일 때만 해당 값을 덮어쓴다.
    urgencyManuallySet    : Boolean default false;
    departmentManuallySet : Boolean default false;

    // --- 답변 처리 ---
    aiDraftReply          : LargeString;                         // AI 답변 초안
    finalReply            : LargeString;                         // 담당자 최종 답변
    rejectReason          : String(500);                         // 반려 사유 (재생성 후에도 이력으로 남김)

    // --- AI 처리 정보 ---
    matchedManuals        : LargeString;                         // RAG로 참조한 매뉴얼 제목 요약
    aiSuggestedUrgency    : String(20);                          // AI 첫 추천 긴급도 (이후 변경 불가)
    aiSuggestedDepartment : String(20);                          // AI 첫 추천 부서 코드 (이후 변경 불가)
    aiModel               : String(50);                          // 마지막 사용 AI 모드/모델명
    aiGeneratedAt         : Timestamp;                           // 마지막 AI 생성 시각

    // 화면에서 AI 첫 추천값을 코드 대신 이름으로 보여주기 위한 연결 (DB 컬럼은 생기지 않는다)
    aiSuggestedUrgencyInfo    : Association to Urgencies on aiSuggestedUrgencyInfo.code = aiSuggestedUrgency;
    aiSuggestedDepartmentInfo : Association to Departments on aiSuggestedDepartmentInfo.code = aiSuggestedDepartment;
}

/**
 * RAG용 사내 CS 매뉴얼
 */
entity Manuals : cuid, managed {
    title              : String(100);
    department         : Association to Departments;
    content            : LargeString;
    isActive           : Boolean default true;                   // false면 RAG 검색 대상에서 제외
    // 임베딩 벡터를 JSON 문자열로 저장 (로컬 SQLite 호환용).
    // HANA Cloud로 옮기면 cds.Vector 타입으로 바꿀 수 있다.
    embedding          : LargeString;
    embeddingUpdatedAt : Timestamp;
}

/**
 * 개인정보 마스킹 규칙
 * 외부 AI로 보내기 전에 무엇을 가릴지 정한다. 실행 방법은 srv/lib/masking.js에 있다.
 */
entity MaskingRules : cuid, managed {
    name             : String(100);
    ruleType         : String(20) enum {
        PATTERN;                                // 정규식 모양만으로 찾는다
        CONTEXT;                                // 정규식 + 근처에 문맥 단어가 있어야 한다
        FIELD;                                  // 클레임의 다른 필드 값과 같은 글자를 찾는다
    };
    pattern          : String(500);             // PATTERN, CONTEXT: 찾을 정규식
    contextKeywords  : String(500);             // CONTEXT: 근처에 있어야 하는 단어, 쉼표로 구분
    excludeKeywords  : String(500);             // CONTEXT: 이 단어가 더 가까우면 가리지 않음, 쉼표로 구분
    contextWindow    : Integer;                 // CONTEXT: 앞뒤 몇 글자 안에서 단어를 찾을지
    fieldName        : String(50);              // FIELD: 비교할 클레임 필드 (예: customerName)
    notFollowedBy    : String(500);             // 바로 뒤에 이 글자가 오면 가리지 않음, 쉼표로 구분
    replacement      : String(50);              // 바꿀 글자 (예: [주민등록번호])
    priority         : Integer;                 // 작은 숫자부터 적용한다
    sampleText       : String(500);             // 이 규칙이 반드시 잡아야 하는 예시 (실제 개인정보는 쓰지 않는다)
    sampleExpected   : String(500);             // sampleText의 기대 결과
    sampleFieldValue : String(100);             // FIELD: 예시를 검사할 때 쓸 필드 값
    isActive         : Boolean default true;
}
