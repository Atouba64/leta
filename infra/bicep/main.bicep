// =====================================================================================
//  Leta aggregator — AZURE LEARNING LAB — NOT PRODUCTION
// =====================================================================================
//  Production runs on GCP Cloud Run (infra/terraform/gcp). This is the Bicep mirror of
//  infra/terraform/azure-lab, kept for learning Azure-native IaC. Terraform/OpenTofu is the
//  canonical definition of the lab; if the two disagree, Terraform wins.
//
//  What it deploys (all ~$0 within the monthly free grants, $1 budget alert):
//    rg-leta-lab
//    ├─ id-leta-lab-aggregator      user-assigned identity (KV refs + Azure→GCP WIF)
//    ├─ kv-leta-lab-xxxxx           Key Vault Standard, RBAC only, no secret values in IaC
//    ├─ cae-leta-lab                Container Apps env — Consumption profile only, logs: none
//    ├─ leta-aggregator-api         Container App, scale 0→1, public GHCR image
//    ├─ leta-aggregator-ingest      Container Apps Job, cron (UTC)
//    └─ budget-leta-lab             $1/month alert
//
//  It talks to a SEPARATE GCP lab project (never leta-e7d8d) through Workload Identity
//  Federation: Entra token (aud = federationAudience) → GCP STS → SA impersonation.
//
//  Deploy:  az deployment sub create -l <region> -f main.bicep -p main.bicepparam
// =====================================================================================
targetScope = 'subscription'

@description('Azure region for every lab resource.')
param location string = deployment().location

@description('Lab resource group name.')
param resourceGroupName string = 'rg-leta-lab'

@description('Container image (public GHCR). Prefer an immutable tag or @sha256 digest.')
param image string

@description('Entra application ID URI the managed identity requests a token for, e.g. api://<appId>. Must match the GCP WIF provider\'s allowed audience.')
param federationAudience string

@description('GCP LAB project ID (Firestore target). Must NOT be the production project.')
param gcpProjectId string

@description('Full WIF provider audience: //iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>')
param gcpWifAudience string

@description('GCP service account e-mail to impersonate (roles/datastore.user on the lab project only).')
param gcpServiceAccount string

@description('Key Vault secrets to wire in as env vars. Create each secret in the vault FIRST — a missing secret fails the revision.')
@allowed([
  'sam-api-key'
  'adzuna-app-id'
  'adzuna-app-key'
  'resend-api-key'
  'otel-exporter-otlp-headers'
])
param keyVaultSecrets array = []

@description('Ingest schedule (cron, UTC).')
param ingestCron string = '17 * * * *'

@description('Per-run Firestore write cap (INGEST_MAX_WRITES_PER_RUN).')
@minValue(10)
param maxWritesPerRun int = 300

@description('Comma-separated CORS origins for the API; empty = service defaults.')
param corsOrigins string = ''

@description('OTLP/HTTP endpoint (e.g. a free Grafana Cloud stack); empty = telemetry off. Auth headers go in the otel-exporter-otlp-headers secret.')
param otelEndpoint string = ''

@description('Container Apps log destination. Keep "none" for $0.')
@allowed(['none', 'azure-monitor'])
param logsDestination string = 'none'

@description('Optional principal (object) ID allowed to set Key Vault secrets. Empty = none.')
param kvOperatorPrincipalId string = ''

@description('Principal type of kvOperatorPrincipalId.')
@allowed(['User', 'Group', 'ServicePrincipal'])
param kvOperatorPrincipalType string = 'User'

@description('Monthly budget alert amount.')
@minValue(1)
param budgetAmount int = 1

@description('Extra budget alert e-mails (resource-group Owners are always notified).')
param budgetContactEmails array = []

@description('Budget start: first day of the current month (defaults to now).')
param budgetStartDate string = '${utcNow('yyyy-MM')}-01'

param tags object = {
  project: 'leta'
  environment: 'lab'
  purpose: 'learning-lab-not-production'
  'managed-by': 'bicep'
}

// Key Vault secret name → env var the service reads.
var kvEnvMap = {
  'sam-api-key': 'SAM_API_KEY'
  'adzuna-app-id': 'ADZUNA_APP_ID'
  'adzuna-app-key': 'ADZUNA_APP_KEY'
  'resend-api-key': 'RESEND_API_KEY'
  'otel-exporter-otlp-headers': 'OTEL_EXPORTER_OTLP_HEADERS'
}

// Keep the run (and its state write) inside the 900 s replica timeout.
var replicaTimeoutSeconds = 900
var ingestTimeoutMs = (replicaTimeoutSeconds - 120) * 1000

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: resourceGroupName
  location: location
  tags: tags
}

module identity 'modules/identity.bicep' = {
  scope: rg
  name: 'leta-lab-identity'
  params: {
    name: 'id-leta-lab-aggregator'
    location: location
    tags: tags
  }
}

module keyVault 'modules/keyvault.bicep' = {
  scope: rg
  name: 'leta-lab-keyvault'
  params: {
    name: 'kv-leta-lab-${take(uniqueString(subscription().id, rg.id), 5)}'
    location: location
    tags: tags
    readerPrincipalId: identity.outputs.principalId
    officerPrincipalId: kvOperatorPrincipalId
    officerPrincipalType: kvOperatorPrincipalType
  }
}

module environment 'modules/environment.bicep' = {
  scope: rg
  name: 'leta-lab-environment'
  params: {
    name: 'cae-leta-lab'
    location: location
    tags: tags
    logsDestination: logsDestination
  }
}

// Plain env shared by the API and the job. (Single-line concat() calls keep the file parseable
// by Checkov's Bicep parser.)
var baseEnv = [
  { name: 'APP_ENV', value: 'lab' }
  { name: 'NODE_ENV', value: 'production' }
  { name: 'LOG_LEVEL', value: 'info' }
  { name: 'FIREBASE_PROJECT_ID', value: gcpProjectId }
  { name: 'GCP_AUTH_MODE', value: 'azure-wif' }
  { name: 'AZURE_CLIENT_ID', value: identity.outputs.clientId }
  { name: 'AZURE_FEDERATION_AUDIENCE', value: federationAudience }
  { name: 'GCP_WIF_AUDIENCE', value: gcpWifAudience }
  { name: 'GCP_SERVICE_ACCOUNT', value: gcpServiceAccount }
  { name: 'OTEL_SERVICE_NAME', value: 'leta-aggregator' }
  { name: 'OTEL_RESOURCE_ATTRIBUTES', value: 'deployment.environment=lab,cloud.provider=azure' }
]
var otelEnv = empty(otelEndpoint) ? [] : [{ name: 'OTEL_EXPORTER_OTLP_ENDPOINT', value: otelEndpoint }]
var commonEnv = concat(baseEnv, otelEnv)

var apiEnv = [
  { name: 'PORT', value: '8080' }
  // Container Apps ingress (Envoy) appends exactly one X-Forwarded-For hop.
  { name: 'TRUST_PROXY_HOPS', value: '1' }
]
var corsEnv = empty(corsOrigins) ? [] : [{ name: 'CORS_ORIGINS', value: corsOrigins }]

var ingestEnv = [
  { name: 'INGEST_MAX_WRITES_PER_RUN', value: string(maxWritesPerRun) }
  { name: 'INGEST_TIMEOUT_MS', value: string(ingestTimeoutMs) }
]

module api 'modules/containerapp.bicep' = {
  scope: rg
  name: 'leta-lab-api'
  params: {
    name: 'leta-aggregator-api'
    location: location
    tags: tags
    environmentId: environment.outputs.id
    workloadProfileName: environment.outputs.workloadProfileName
    image: image
    identityId: identity.outputs.id
    keyVaultUri: keyVault.outputs.uri
    keyVaultSecrets: keyVaultSecrets
    kvEnvMap: kvEnvMap
    env: concat(commonEnv, apiEnv, corsEnv)
  }
}

module ingest 'modules/job.bicep' = {
  scope: rg
  name: 'leta-lab-ingest'
  params: {
    name: 'leta-aggregator-ingest'
    location: location
    tags: tags
    environmentId: environment.outputs.id
    workloadProfileName: environment.outputs.workloadProfileName
    image: image
    identityId: identity.outputs.id
    keyVaultUri: keyVault.outputs.uri
    keyVaultSecrets: keyVaultSecrets
    kvEnvMap: kvEnvMap
    cronExpression: ingestCron
    replicaTimeoutSeconds: replicaTimeoutSeconds
    env: concat(commonEnv, ingestEnv)
  }
}

module budget 'modules/budget.bicep' = {
  scope: rg
  name: 'leta-lab-budget'
  params: {
    name: 'budget-leta-lab'
    amount: budgetAmount
    startDate: budgetStartDate
    contactEmails: budgetContactEmails
  }
}

output resourceGroupName string = rg.name
output apiFqdn string = api.outputs.fqdn
output ingestJobName string = ingest.outputs.name
output keyVaultName string = keyVault.outputs.name
output keyVaultUri string = keyVault.outputs.uri
@description('AZURE_CLIENT_ID for the workloads.')
output uamiClientId string = identity.outputs.clientId
@description('Object ID = the `sub` claim GCP WIF sees. Grant roles/iam.workloadIdentityUser to principal://…/subject/<this>.')
output uamiPrincipalId string = identity.outputs.principalId
@description('Issuer for the GCP OIDC provider (v1 tokens): https://sts.windows.net/<tenantId>/')
output tenantId string = tenant().tenantId
