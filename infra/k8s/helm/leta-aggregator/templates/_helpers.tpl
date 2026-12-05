{{/* Chart name. */}}
{{- define "leta-aggregator.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Fully qualified app name (≤ 52 chars so CronJob-generated Job/Pod names stay ≤ 63). */}}
{{- define "leta-aggregator.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 52 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 52 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 52 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "leta-aggregator.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Selector labels (immutable — never add version labels here). */}}
{{- define "leta-aggregator.selectorLabels" -}}
app.kubernetes.io/name: {{ include "leta-aggregator.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* Common labels. */}}
{{- define "leta-aggregator.labels" -}}
helm.sh/chart: {{ include "leta-aggregator.chart" . }}
{{ include "leta-aggregator.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: leta
{{- end }}

{{- define "leta-aggregator.serviceAccountName" -}}
{{- if .Values.serviceAccount.create }}
{{- default (include "leta-aggregator.fullname" .) .Values.serviceAccount.name }}
{{- else }}
{{- default "default" .Values.serviceAccount.name }}
{{- end }}
{{- end }}

{{/* Image reference: repo@digest when a digest is set, else repo:tag (tag defaults to appVersion). */}}
{{- define "leta-aggregator.image" -}}
{{- with .Values.image }}
{{- if .digest }}
{{- printf "%s@%s" .repository .digest }}
{{- else }}
{{- printf "%s:%s" .repository (default $.Chart.AppVersion .tag) }}
{{- end }}
{{- end }}
{{- end }}

{{- define "leta-aggregator.emulatorImage" -}}
{{- with .Values.firestoreEmulator.image }}
{{- if .digest }}
{{- printf "%s:%s@%s" .repository .tag .digest }}
{{- else }}
{{- printf "%s:%s" .repository .tag }}
{{- end }}
{{- end }}
{{- end }}

{{- define "leta-aggregator.emulatorName" -}}
{{- printf "%s-firestore" (include "leta-aggregator.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Env shared by the API and the ingest job. Emulator mode overrides auth + project. */}}
{{- define "leta-aggregator.commonEnv" -}}
- name: APP_ENV
  value: {{ .Values.app.appEnv | quote }}
- name: NODE_ENV
  value: {{ .Values.app.nodeEnv | quote }}
- name: LOG_LEVEL
  value: {{ .Values.app.logLevel | quote }}
- name: APP_VERSION
  value: {{ default .Chart.AppVersion .Values.image.tag | quote }}
- name: FIRESTORE_DATABASE
  value: {{ .Values.app.firestoreDatabase | quote }}
- name: PUBLIC_SITE_URL
  value: {{ .Values.app.publicSiteUrl | quote }}
{{- if .Values.firestoreEmulator.enabled }}
- name: FIREBASE_PROJECT_ID
  value: {{ .Values.firestoreEmulator.projectId | quote }}
- name: FIRESTORE_EMULATOR_HOST
  value: {{ printf "%s:%v" (include "leta-aggregator.emulatorName" .) .Values.firestoreEmulator.port | quote }}
- name: GCP_AUTH_MODE
  value: "none"
{{- else }}
- name: FIREBASE_PROJECT_ID
  value: {{ .Values.app.firebaseProjectId | quote }}
- name: GCP_AUTH_MODE
  value: {{ .Values.app.gcpAuthMode | quote }}
{{- end }}
- name: OTEL_SERVICE_NAME
  value: {{ .Values.app.otel.serviceName | quote }}
{{- with .Values.app.otel.endpoint }}
- name: OTEL_EXPORTER_OTLP_ENDPOINT
  value: {{ . | quote }}
{{- end }}
{{- with .Values.app.otel.resourceAttributes }}
- name: OTEL_RESOURCE_ATTRIBUTES
  value: {{ . | quote }}
{{- end }}
{{- range $k, $v := .Values.app.extraEnv }}
- name: {{ $k }}
  value: {{ $v | quote }}
{{- end }}
{{- end }}

{{- define "leta-aggregator.tmpVolumeMount" -}}
- name: tmp
  mountPath: /tmp
{{- end }}

{{- define "leta-aggregator.tmpVolume" -}}
- name: tmp
  emptyDir:
    sizeLimit: {{ .Values.tmpVolume.sizeLimit }}
{{- end }}
