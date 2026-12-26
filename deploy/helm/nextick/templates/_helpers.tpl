{{- define "nextick.labels" -}}
app.kubernetes.io/part-of: nextick
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}

{{- define "nextick.image" -}}
{{ .Values.image.repository }}:{{ required "image.tag를 지정하세요 (배포할 커밋 SHA)" .Values.image.tag }}
{{- end }}

{{- define "nextick.postgresHost" -}}
{{ .Release.Name }}-postgres
{{- end }}

{{/* API·워커·마이그레이션이 함께 쓰는 환경변수 */}}
{{- define "nextick.appEnv" -}}
- name: POSTGRES_PASSWORD
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: POSTGRES_PASSWORD } }
- name: DATABASE_URL
  value: postgres://{{ .Values.postgres.user }}:$(POSTGRES_PASSWORD)@{{ include "nextick.postgresHost" . }}:5432/{{ .Values.postgres.database }}
- name: JWT_SECRET
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: JWT_SECRET } }
- name: APNS_KEY_P8
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: APNS_KEY_P8 } }
- name: APNS_KEY_ID
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: APNS_KEY_ID } }
- name: APNS_TEAM_ID
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: APNS_TEAM_ID } }
- name: APNS_TOPIC
  value: {{ .Values.apns.topic | quote }}
- name: SIWA_KEY_ID
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: SIWA_KEY_ID, optional: true } }
- name: SIWA_KEY_P8
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: SIWA_KEY_P8, optional: true } }
- name: ADMIN_API_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: ADMIN_API_KEY, optional: true } }
- name: DATA_GO_KR_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: DATA_GO_KR_KEY, optional: true } }
- name: KOREAEXIM_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: KOREAEXIM_KEY, optional: true } }
- name: SEOUL_SUBWAY_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: SEOUL_SUBWAY_KEY, optional: true } }
- name: OPINET_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.existingSecret }}, key: OPINET_KEY, optional: true } }
- name: DATA_SOURCES
  value: {{ .Values.data.sources | quote }}
- name: LIVE_UPDATE_SOURCES
  value: {{ .Values.live.updateSources | quote }}
- name: LIVE_LIMIT_SEOUL_BUS
  value: {{ .Values.live.limits.seoulBus | quote }}
- name: LIVE_LIMIT_GYEONGGI_BUS
  value: {{ .Values.live.limits.gyeonggiBus | quote }}
- name: LIVE_LIMIT_SUBWAY
  value: {{ .Values.live.limits.subway | quote }}
- name: GOOGLE_CLIENT_ID
  value: {{ .Values.auth.googleClientId | quote }}
- name: KAKAO_APP_ID
  value: {{ .Values.auth.kakaoAppId | quote }}
- name: TERMS_VERSION
  value: {{ .Values.auth.termsVersion | quote }}
- name: DEV_AUTH_ENABLED
  value: {{ .Values.devAuth.enabled | quote }}
{{- end }}

{{- define "nextick.appSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
runAsNonRoot: true
capabilities: { drop: [ALL] }
{{- end }}
