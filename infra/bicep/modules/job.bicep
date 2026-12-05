// LAB — not production. One-shot ingest pass as a scheduled Container Apps Job
// (`node src/ingest.js --once`). Billed only while a replica runs.

@description('Job name.')
param name string

@description('Azure region.')
param location string

param tags object

param environmentId string

param workloadProfileName string

@description('Full image reference (public GHCR).')
param image string

@description('Resource ID of the user-assigned identity.')
param identityId string

@description('Key Vault URI, with trailing slash.')
param keyVaultUri string

@description('Key Vault secret names to mount (each must exist in the vault).')
param keyVaultSecrets string[]

@description('Map of Key Vault secret name → environment variable name.')
param kvEnvMap object

@description('Plain (non-secret) environment variables: [{ name, value }].')
param env array

@description('Cron expression, UTC.')
param cronExpression string

@description('Hard stop per run, seconds. INGEST_TIMEOUT_MS must be lower so the run records its state first.')
param replicaTimeoutSeconds int = 900

@description('Retries per execution (mirrors the k8s CronJob backoffLimit).')
param replicaRetryLimit int = 1

param cpu string = '0.25'

param memory string = '0.5Gi'

// Secret-backed env vars (values resolved by the platform from Key Vault at revision start).
var secretEnv = [for s in keyVaultSecrets: { name: kvEnvMap[s], secretRef: s }]

resource job 'Microsoft.App/jobs@2024-03-01' = {
  name: name
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${identityId}': {}
    }
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: workloadProfileName
    configuration: {
      triggerType: 'Schedule'
      replicaTimeout: replicaTimeoutSeconds
      replicaRetryLimit: replicaRetryLimit
      scheduleTriggerConfig: {
        cronExpression: cronExpression
        parallelism: 1
        replicaCompletionCount: 1
      }
      secrets: [
        for s in keyVaultSecrets: {
          name: s
          keyVaultUrl: '${keyVaultUri}secrets/${s}'
          identity: identityId
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'ingest'
          image: image
          // Image ENTRYPOINT is node; args replace CMD (src/server.js).
          args: ['src/ingest.js', '--once']
          env: concat(env, secretEnv)
          resources: {
            cpu: json(cpu)
            memory: memory
          }
        }
      ]
    }
  }
}

output id string = job.id
output name string = job.name
