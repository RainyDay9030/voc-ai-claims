using VocService from '../srv/voc-service';

// ============================================================
// Fiori Elements 화면 설정 (List Report + Object Page)
// - 화면 라벨은 모두 _i18n/i18n.properties에서 가져온다.
// - 버튼을 누를 수 있는지는 화면이 보여주기만 하고,
//   실제 허용 여부(상태·권한)는 서버(voc-service.js, @restrict)가 다시 확인한다.
// ============================================================


// ============================================================
// 코드 테이블 공통: 코드 대신 이름을 보여준다
// ============================================================

annotate VocService.Urgencies with {
    code        @title: '{i18n>Urgency}'
                @Common.Text: name  @Common.TextArrangement: #TextOnly;
    name        @title: '{i18n>CodeName}';
    descr       @UI.Hidden;
    criticality @title: '{i18n>Criticality}';
    keywords    @title: '{i18n>Keywords}';
};

annotate VocService.ClaimStatuses with {
    code        @title: '{i18n>Status}'
                @Common.Text: name  @Common.TextArrangement: #TextOnly;
    name        @title: '{i18n>CodeName}';
    descr       @UI.Hidden;
    criticality @title: '{i18n>Criticality}';
};

annotate VocService.ActiveDepartments with {
    code @title: '{i18n>Department}'
         @Common.Text: name  @Common.TextArrangement: #TextOnly;
    name @title: '{i18n>DepartmentName}';
};


// ============================================================
// 클레임
// ============================================================

annotate VocService.Claims with {
    ID                    @UI.Hidden;
    title                 @title: '{i18n>ClaimTitle}';
    customerName          @title: '{i18n>CustomerName}';
    description           @title: '{i18n>ClaimDescription}'   @UI.MultiLineText;

    // 드롭다운: 코드 대신 이름이 보이고, 정해진 값 중에서만 고른다.
    urgency               @title: '{i18n>Urgency}'
                          @Common.Text: urgency.name  @Common.TextArrangement: #TextOnly
                          @Common.ValueListWithFixedValues
                          @Common.ValueList: {
                              CollectionPath: 'Urgencies',
                              Parameters: [{ $Type: 'Common.ValueListParameterInOut', LocalDataProperty: urgency_code, ValueListProperty: 'code' }]
                          };
    // 부서 드롭다운에는 사용 중인 부서만 나온다. (이미 비활성 부서가 지정된 클레임도 이름은 그대로 보인다)
    department            @title: '{i18n>Department}'
                          @Common.Text: department.name  @Common.TextArrangement: #TextOnly
                          @Common.ValueListWithFixedValues
                          @Common.ValueList: {
                              CollectionPath: 'ActiveDepartments',
                              Parameters: [{ $Type: 'Common.ValueListParameterInOut', LocalDataProperty: department_code, ValueListProperty: 'code' }]
                          };
    status                @title: '{i18n>Status}'
                          @Common.Text: status.name  @Common.TextArrangement: #TextOnly
                          @Common.ValueListWithFixedValues
                          @Common.ValueList: {
                              CollectionPath: 'ClaimStatuses',
                              Parameters: [{ $Type: 'Common.ValueListParameterInOut', LocalDataProperty: status_code, ValueListProperty: 'code' }]
                          };

    urgencyManuallySet    @title: '{i18n>UrgencyManuallySet}';
    departmentManuallySet @title: '{i18n>DepartmentManuallySet}';
    aiDraftReply          @title: '{i18n>AiDraftReply}'  @UI.MultiLineText;
    finalReply            @title: '{i18n>FinalReply}'    @UI.MultiLineText;
    rejectReason          @title: '{i18n>RejectReason}'  @UI.MultiLineText;
    matchedManuals        @title: '{i18n>MatchedManuals}' @UI.MultiLineText;
    aiSuggestedUrgency    @title: '{i18n>AiSuggestedUrgency}'
                          @Common.Text: aiSuggestedUrgencyInfo.name  @Common.TextArrangement: #TextOnly;
    aiSuggestedDepartment @title: '{i18n>AiSuggestedDepartment}'
                          @Common.Text: aiSuggestedDepartmentInfo.name  @Common.TextArrangement: #TextOnly;
    aiModel               @title: '{i18n>AiModel}';
    aiGeneratedAt         @title: '{i18n>AiGeneratedAt}';
    createdBy             @title: '{i18n>RecordCreatedBy}';
    createdAt             @title: '{i18n>RecordCreatedAt}';
    modifiedBy            @title: '{i18n>ModifiedBy}';
    modifiedAt            @title: '{i18n>ModifiedAt}';
};

annotate VocService.Claims with @(
    // 승인된 클레임은 편집 버튼을 숨긴다. (서버도 409로 막는다)
    UI.UpdateHidden: { $edmJson: { $Eq: [ { $Path: 'status_code' }, 'Approved' ] } },
    // 클레임은 아무도 지울 수 없으므로 삭제 버튼을 보이지 않는다.
    Capabilities.DeleteRestrictions.Deletable: false,

    UI.HeaderInfo: {
        TypeName      : '{i18n>Claim}',
        TypeNamePlural: '{i18n>Claims}',
        Title         : { Value: title },
        Description   : { Value: customerName }
    },

    // --- 목록 ---
    UI.SelectionFields: [ status_code, urgency_code, department_code ],
    // 칸 너비를 정해 두어 여섯 칸이 한 줄에 모두 보이게 한다. (정하지 않으면 일부 칸이 행 아래로 접힌다)
    UI.LineItem: [
        { Value: title,                                          ![@HTML5.CssDefaults]: { width: '20rem' } },
        { Value: customerName,                                   ![@HTML5.CssDefaults]: { width: '7rem' } },
        { Value: urgency_code, Criticality: urgency.criticality, ![@HTML5.CssDefaults]: { width: '7rem' } },
        { Value: department_code,                                ![@HTML5.CssDefaults]: { width: '10rem' } },
        { Value: status_code,  Criticality: status.criticality,  ![@HTML5.CssDefaults]: { width: '8rem' } },
        { Value: createdAt,                                      ![@HTML5.CssDefaults]: { width: '12rem' } }
    ],
    // 최근 등록한 클레임이 위에 오게 한다.
    UI.PresentationVariant: {
        SortOrder     : [{ Property: createdAt, Descending: true }],
        Visualizations: [ '@UI.LineItem' ]
    },

    // --- 상세: 머리 부분 ---
    UI.DataPoint #Status : { Value: status_code,  Title: '{i18n>Status}',  Criticality: status.criticality },
    UI.DataPoint #Urgency: { Value: urgency_code, Title: '{i18n>Urgency}', Criticality: urgency.criticality },
    UI.HeaderFacets: [
        { $Type: 'UI.ReferenceFacet', Target: '@UI.DataPoint#Status' },
        { $Type: 'UI.ReferenceFacet', Target: '@UI.DataPoint#Urgency' }
    ],

    // --- 상세: 버튼 (상태에 맞을 때만 눌린다) ---
    UI.Identification: [
        { $Type: 'UI.DataFieldForAction', Action: 'VocService.generateAiResponse', Label: '{i18n>GenerateAiResponse}' },
        { $Type: 'UI.DataFieldForAction', Action: 'VocService.approveClaim',       Label: '{i18n>ApproveClaim}' },
        { $Type: 'UI.DataFieldForAction', Action: 'VocService.rejectClaim',        Label: '{i18n>RejectClaim}' }
    ],

    // --- 상세: 섹션 ---
    UI.FieldGroup #Inquiry: { Data: [
        { Value: title },
        { Value: customerName },
        { Value: description },
        { Value: createdBy },
        { Value: createdAt }
    ]},
    UI.FieldGroup #Ai: { Data: [
        { Value: urgency_code, Criticality: urgency.criticality },
        { Value: department_code },
        { Value: matchedManuals },
        { Value: aiDraftReply },
        { Value: aiSuggestedUrgency },
        { Value: aiSuggestedDepartment },
        { Value: aiModel },
        { Value: aiGeneratedAt }
    ]},
    UI.FieldGroup #Final: { Data: [
        { Value: finalReply },
        { Value: rejectReason }
    ]},
    UI.Facets: [
        { $Type: 'UI.ReferenceFacet', ID: 'Inquiry', Label: '{i18n>SectionInquiry}', Target: '@UI.FieldGroup#Inquiry' },
        { $Type: 'UI.ReferenceFacet', ID: 'Ai',      Label: '{i18n>SectionAi}',      Target: '@UI.FieldGroup#Ai' },
        { $Type: 'UI.ReferenceFacet', ID: 'Final',   Label: '{i18n>SectionFinal}',   Target: '@UI.FieldGroup#Final' }
    ]
);

// 버튼 활성 조건과 누른 뒤 화면 갱신
// - 편집 중(draft)인 화면에서는 세 버튼 모두 누를 수 없다. (서버도 409로 막는다)
// - 'AI 답변 생성'은 신규·초안 작성·반려, '승인'·'반려'는 초안 작성일 때만 누를 수 있다.
annotate VocService.Claims actions {
    generateAiResponse @(
        Core.OperationAvailable: { $edmJson: { $And: [
            { $Eq: [ { $Path: 'in/IsActiveEntity' }, true ] },
            { $Or: [
                { $Eq: [ { $Path: 'in/status_code' }, 'New' ] },
                { $Or: [
                    { $Eq: [ { $Path: 'in/status_code' }, 'Drafted' ] },
                    { $Eq: [ { $Path: 'in/status_code' }, 'Rejected' ] }
                ]}
            ]}
        ]}},
        Common.SideEffects: { TargetEntities: [ 'in' ] }
    );
    approveClaim @(
        Core.OperationAvailable: { $edmJson: { $And: [
            { $Eq: [ { $Path: 'in/IsActiveEntity' }, true ] },
            { $Eq: [ { $Path: 'in/status_code' }, 'Drafted' ] }
        ]}},
        Common.SideEffects: { TargetEntities: [ 'in' ] }
    ) (
        // 승인 창을 열면 AI 초안이 미리 채워져 있어, 고쳐서 승인할 수 있다.
        finalText @title: '{i18n>FinalText}' @UI.MultiLineText
                  @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/aiDraftReply' } }
    );
    rejectClaim @(
        Core.OperationAvailable: { $edmJson: { $And: [
            { $Eq: [ { $Path: 'in/IsActiveEntity' }, true ] },
            { $Eq: [ { $Path: 'in/status_code' }, 'Drafted' ] }
        ]}},
        Common.SideEffects: { TargetEntities: [ 'in' ] }
    ) (
        reason @title: '{i18n>Reason}' @UI.MultiLineText
    );
};


// ============================================================
// 부서 (Admin 관리 화면)
// ============================================================

annotate VocService.Departments with {
    // 관리 화면에서는 '품질팀 (QUALITY)'처럼 이름과 코드를 함께 보여준다.
    code        @title: '{i18n>DepartmentCode}'
                @Common.Text: name  @Common.TextArrangement: #TextFirst;
    name        @title: '{i18n>DepartmentName}';
    descr       @UI.Hidden;
    description @title: '{i18n>DepartmentDescription}' @UI.MultiLineText;
    keywords    @title: '{i18n>Keywords}'               @UI.MultiLineText;
    isDefault   @title: '{i18n>IsDefault}';
    isActive    @title: '{i18n>IsActive}';
};

annotate VocService.Departments with @(
    UI.HeaderInfo: {
        TypeName      : '{i18n>DepartmentEntity}',
        TypeNamePlural: '{i18n>Departments}',
        Title         : { Value: name },
        Description   : { Value: code }
    },
    UI.SelectionFields: [ isActive ],
    UI.LineItem: [
        { Value: code },
        { Value: description },
        { Value: keywords },
        { Value: isDefault },
        { Value: isActive }
    ],
    UI.FieldGroup #Main: { Data: [
        { Value: code },
        { Value: name },
        { Value: description },
        { Value: keywords },
        { Value: isDefault },
        { Value: isActive }
    ]},
    UI.Facets: [
        { $Type: 'UI.ReferenceFacet', ID: 'Main', Label: '{i18n>SectionDepartment}', Target: '@UI.FieldGroup#Main' }
    ]
);


// ============================================================
// 매뉴얼 (Admin 관리 화면)
// ============================================================

annotate VocService.Manuals with {
    ID                 @UI.Hidden;
    title              @title: '{i18n>ManualTitle}';
    department         @title: '{i18n>Department}'
                       @Common.Text: department.name  @Common.TextArrangement: #TextOnly
                       @Common.ValueListWithFixedValues
                       @Common.ValueList: {
                           CollectionPath: 'ActiveDepartments',
                           Parameters: [{ $Type: 'Common.ValueListParameterInOut', LocalDataProperty: department_code, ValueListProperty: 'code' }]
                       };
    content            @title: '{i18n>ManualContent}' @UI.MultiLineText;
    isActive           @title: '{i18n>IsActive}';
    embeddingUpdatedAt @title: '{i18n>EmbeddingUpdatedAt}';
    createdBy          @title: '{i18n>RecordCreatedBy}';
    createdAt          @title: '{i18n>RecordCreatedAt}';
    modifiedBy         @title: '{i18n>ModifiedBy}';
    modifiedAt         @title: '{i18n>ModifiedAt}';
};

annotate VocService.Manuals with @(
    UI.HeaderInfo: {
        TypeName      : '{i18n>Manual}',
        TypeNamePlural: '{i18n>Manuals}',
        Title         : { Value: title }
    },
    UI.SelectionFields: [ department_code, isActive ],
    UI.LineItem: [
        { Value: title },
        { Value: department_code },
        { Value: isActive },
        { Value: embeddingUpdatedAt },
        { Value: modifiedAt }
    ],
    UI.FieldGroup #Main: { Data: [
        { Value: title },
        { Value: department_code },
        { Value: isActive },
        { Value: content },
        { Value: embeddingUpdatedAt }
    ]},
    UI.FieldGroup #History: { Data: [
        { Value: createdBy },
        { Value: createdAt },
        { Value: modifiedBy },
        { Value: modifiedAt }
    ]},
    UI.Facets: [
        { $Type: 'UI.ReferenceFacet', ID: 'Main',    Label: '{i18n>SectionManual}', Target: '@UI.FieldGroup#Main' },
        { $Type: 'UI.ReferenceFacet', ID: 'History', Label: '{i18n>History}',       Target: '@UI.FieldGroup#History' }
    ]
);


// ============================================================
// 마스킹 규칙 (PrivacyAdmin 관리 화면)
// ============================================================

annotate VocService.MaskingRules with {
    ID               @UI.Hidden;
    name             @title: '{i18n>RuleName}';
    ruleType         @title: '{i18n>RuleType}';
    pattern          @title: '{i18n>Pattern}';
    contextKeywords  @title: '{i18n>ContextKeywords}';
    excludeKeywords  @title: '{i18n>ExcludeKeywords}';
    contextWindow    @title: '{i18n>ContextWindow}';
    fieldName        @title: '{i18n>FieldName}';
    notFollowedBy    @title: '{i18n>NotFollowedBy}';
    replacement      @title: '{i18n>Replacement}';
    priority         @title: '{i18n>Priority}';
    sampleText       @title: '{i18n>SampleText}'       @UI.MultiLineText;
    sampleExpected   @title: '{i18n>SampleExpected}'   @UI.MultiLineText;
    sampleFieldValue @title: '{i18n>SampleFieldValue}';
    isActive         @title: '{i18n>IsActive}';
    createdBy        @title: '{i18n>RecordCreatedBy}';
    createdAt        @title: '{i18n>RecordCreatedAt}';
    modifiedBy       @title: '{i18n>ModifiedBy}';
    modifiedAt       @title: '{i18n>ModifiedAt}';
};

annotate VocService.MaskingRules with @(
    // 규칙은 지우지 않고 '사용 여부'로 끈다.
    Capabilities.DeleteRestrictions.Deletable: false,
    UI.HeaderInfo: {
        TypeName      : '{i18n>MaskingRule}',
        TypeNamePlural: '{i18n>MaskingRules}',
        Title         : { Value: name },
        Description   : { Value: ruleType }
    },
    UI.SelectionFields: [ ruleType, isActive ],
    UI.LineItem: [
        // 목록 위 버튼: 현재 규칙으로 문장을 가려 본다 (저장·AI 호출 없음)
        { $Type: 'UI.DataFieldForAction', Action: 'VocService.EntityContainer/previewMasking', Label: '{i18n>PreviewMasking}' },
        { Value: name,          ![@HTML5.CssDefaults]: { width: '10rem' } },
        { Value: ruleType,      ![@HTML5.CssDefaults]: { width: '6rem' } },
        { Value: pattern,       ![@HTML5.CssDefaults]: { width: '18rem' } },
        { Value: replacement,   ![@HTML5.CssDefaults]: { width: '8rem' } },
        { Value: notFollowedBy, ![@HTML5.CssDefaults]: { width: '8rem' } },
        { Value: priority,      ![@HTML5.CssDefaults]: { width: '5rem' } },
        { Value: isActive,      ![@HTML5.CssDefaults]: { width: '5rem' } },
        { Value: modifiedBy,    ![@HTML5.CssDefaults]: { width: '6rem' } },
        { Value: modifiedAt,    ![@HTML5.CssDefaults]: { width: '10rem' } }
    ],
    // 실제로 적용되는 순서대로 보여준다.
    UI.PresentationVariant: {
        SortOrder     : [{ Property: priority }],
        Visualizations: [ '@UI.LineItem' ]
    },
    UI.FieldGroup #Rule: { Data: [
        { Value: name },
        { Value: ruleType },
        { Value: replacement },
        { Value: priority },
        { Value: isActive }
    ]},
    UI.FieldGroup #Pattern: { Data: [
        { Value: pattern },
        { Value: notFollowedBy }
    ]},
    UI.FieldGroup #Context: { Data: [
        { Value: contextKeywords },
        { Value: excludeKeywords },
        { Value: contextWindow }
    ]},
    UI.FieldGroup #Field: { Data: [
        { Value: fieldName }
    ]},
    UI.FieldGroup #Sample: { Data: [
        { Value: sampleText },
        { Value: sampleExpected },
        { Value: sampleFieldValue }
    ]},
    UI.FieldGroup #History: { Data: [
        { Value: createdBy },
        { Value: createdAt },
        { Value: modifiedBy },
        { Value: modifiedAt }
    ]},
    UI.Facets: [
        { $Type: 'UI.ReferenceFacet', ID: 'Rule',    Label: '{i18n>SectionRule}',    Target: '@UI.FieldGroup#Rule' },
        { $Type: 'UI.ReferenceFacet', ID: 'Pattern', Label: '{i18n>SectionPattern}', Target: '@UI.FieldGroup#Pattern' },
        { $Type: 'UI.ReferenceFacet', ID: 'Context', Label: '{i18n>SectionContext}', Target: '@UI.FieldGroup#Context' },
        { $Type: 'UI.ReferenceFacet', ID: 'Field',   Label: '{i18n>SectionField}',   Target: '@UI.FieldGroup#Field' },
        { $Type: 'UI.ReferenceFacet', ID: 'Sample',  Label: '{i18n>SectionSample}',  Target: '@UI.FieldGroup#Sample' },
        { $Type: 'UI.ReferenceFacet', ID: 'History', Label: '{i18n>History}',        Target: '@UI.FieldGroup#History' }
    ]
);

annotate VocService.previewMasking with (
    text         @title: '{i18n>PreviewText}'         @UI.MultiLineText,
    customerName @title: '{i18n>PreviewCustomerName}'
);
