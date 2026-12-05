// LAB — not production. Parameters for main.bicep.
// Environment-specific IDs are read from env vars so nothing tenant/project-specific is committed.
//
//   export LETA_LAB_FEDERATION_AUDIENCE='api://<entra-app-id>'
//   export LETA_LAB_GCP_PROJECT_ID='<gcp-lab-project-id>'          # NOT leta-e7d8d
//   export LETA_LAB_GCP_WIF_AUDIENCE='//iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>'
//   export LETA_LAB_GCP_SERVICE_ACCOUNT='<sa>@<gcp-lab-project-id>.iam.gserviceaccount.com'
//   az deployment sub create -l eastus2 -f main.bicep -p main.bicepparam
using './main.bicep'

param location = readEnvironmentVariable('LETA_LAB_LOCATION', 'eastus2')

param image = readEnvironmentVariable('LETA_LAB_IMAGE', 'ghcr.io/atouba64/leta-aggregator:main')

param federationAudience = readEnvironmentVariable('LETA_LAB_FEDERATION_AUDIENCE')

param gcpProjectId = readEnvironmentVariable('LETA_LAB_GCP_PROJECT_ID')

param gcpWifAudience = readEnvironmentVariable('LETA_LAB_GCP_WIF_AUDIENCE')

param gcpServiceAccount = readEnvironmentVariable('LETA_LAB_GCP_SERVICE_ACCOUNT')

// Add names only AFTER `az keyvault secret set` has created them (see README).
param keyVaultSecrets = []

param ingestCron = '17 * * * *'

param maxWritesPerRun = 300

param logsDestination = 'none'

param budgetAmount = 1

var budgetEmail = readEnvironmentVariable('LETA_LAB_BUDGET_EMAIL', '')
param budgetContactEmails = empty(budgetEmail) ? [] : [budgetEmail]

param kvOperatorPrincipalId = readEnvironmentVariable('LETA_LAB_KV_OPERATOR_ID', '')
