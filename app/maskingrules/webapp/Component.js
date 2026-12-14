// Fiori Elements 앱의 시작점. 화면 구성은 manifest.json과 app/annotations.cds가 정한다.
sap.ui.define(['sap/fe/core/AppComponent'], function (AppComponent) {
  'use strict'
  return AppComponent.extend('voc.maskingrules.Component', {
    metadata: { manifest: 'json' }
  })
})
