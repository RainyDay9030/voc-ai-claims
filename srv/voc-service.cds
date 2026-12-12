using {sap.voc as db} from '../db/schema';

// ============================================================
// VOC 서비스
// - 로그인한 네 역할(Agent, Approver, Admin, PrivacyAdmin)만 접근할 수 있다.
// - 엔티티별 세부 권한은 아래 @restrict로 나눈다.
// ============================================================
@requires: ['Agent', 'Approver', 'Admin', 'PrivacyAdmin']
service VocService {

    // 클레임: Agent는 작성·수정·AI 생성, Approver는 승인·반려, Admin은 조회만 한다.
    // DELETE는 아무에게도 주지 않는다.
    @odata.draft.enabled
    @restrict: [
        { grant: 'READ', to: ['Agent', 'Approver', 'Admin'] },
        { grant: ['CREATE', 'UPDATE', 'generateAiResponse'], to: 'Agent' },
        { grant: ['approveClaim', 'rejectClaim'], to: 'Approver' }
    ]
    entity Claims         as projection on db.Claims
        actions {
            // AI 분류 + 답변 초안 생성 (New, Drafted, Rejected → Drafted)
            action generateAiResponse()                                   returns Claims;
            // 승인 (Drafted → Approved)
            action approveClaim(finalText: LargeString @mandatory)        returns Claims;
            // 반려 (Drafted → Rejected)
            action rejectClaim(reason: String(500) @mandatory)            returns Claims;
        };

    // 매뉴얼: embedding은 내부 계산용이므로 서비스에 노출하지 않는다.
    // draft를 켜서 Admin이 Fiori 화면에서 추가·수정할 수 있게 한다. (Departments도 같다)
    @odata.draft.enabled
    @restrict: [
        { grant: 'READ', to: ['Agent', 'Approver', 'Admin'] },
        { grant: '*', to: 'Admin' }
    ]
    entity Manuals        as projection on db.Manuals excluding { embedding };

    @restrict: [
        { grant: 'READ', to: ['Agent', 'Approver', 'Admin'] },
        { grant: '*', to: 'Admin' }
    ]
    @odata.draft.enabled
    entity Departments    as projection on db.Departments;

    // 드롭다운용: 사용 중인 부서만 보여준다. 읽기 전용.
    // 클레임·매뉴얼의 department 연결은 이 목록이 아니라 위의 Departments를 가리키게 한다.
    @readonly
    @cds.redirection.target: false
    @restrict: [{ grant: 'READ', to: ['Agent', 'Approver', 'Admin'] }]
    entity ActiveDepartments as projection on db.Departments where isActive = true;

    @restrict: [
        { grant: 'READ', to: ['Agent', 'Approver', 'Admin'] },
        { grant: '*', to: 'Admin' }
    ]
    entity Urgencies      as projection on db.Urgencies;

    // 상태 코드는 로직이 직접 쓰는 고정값이다.
    // 그래서 Admin도 이름과 색상만 수정할 수 있고, 추가·삭제는 할 수 없다.
    @restrict: [
        { grant: 'READ', to: ['Agent', 'Approver', 'Admin'] },
        { grant: 'UPDATE', to: 'Admin' }
    ]
    entity ClaimStatuses  as projection on db.ClaimStatuses;

    // 마스킹 규칙: PrivacyAdmin만 볼 수 있고 바꿀 수 있다.
    // 삭제는 허용하지 않는다. 쓰지 않을 규칙은 isActive = false로 끈다.
    @odata.draft.enabled
    @restrict: [{ grant: ['READ', 'CREATE', 'UPDATE'], to: 'PrivacyAdmin' }]
    entity MaskingRules   as projection on db.MaskingRules;

    // 활성 규칙을 적용한 결과를 미리 본다. 아무것도 저장하지 않는다.
    @requires: 'PrivacyAdmin'
    action previewMasking(text: LargeString @mandatory, customerName: String(50)) returns LargeString;
}

// ------------------------------------------------------------
// 입력 규칙
// ------------------------------------------------------------
annotate VocService.Claims with {
    title                 @mandatory;
    description           @mandatory;
    urgency               @assert.target;   // 테이블에 없는 코드는 저장하지 못하게 한다
    department            @assert.target;

    // 액션이나 서버 로직만 바꿀 수 있는 필드
    status                @readonly;
    finalReply            @readonly;        // approveClaim으로만 저장
    rejectReason          @readonly;        // rejectClaim으로만 저장
    matchedManuals        @readonly;
    urgencyManuallySet    @readonly;
    departmentManuallySet @readonly;
    aiSuggestedUrgency    @readonly;
    aiSuggestedDepartment @readonly;
    aiModel               @readonly;
    aiGeneratedAt         @readonly;
};

annotate VocService.Departments with {
    code @mandatory;
    name @mandatory;
};

annotate VocService.MaskingRules with {
    name           @mandatory;
    ruleType       @mandatory  @assert.range;
    replacement    @mandatory;
    priority       @mandatory;
    sampleText     @mandatory;
    sampleExpected @mandatory;
};

annotate VocService.Manuals with {
    title              @mandatory;
    content            @mandatory;
    department         @assert.target;
    embeddingUpdatedAt @readonly;
};
