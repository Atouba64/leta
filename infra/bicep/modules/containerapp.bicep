// LAB — not production. URL-import API as a Container App: Consumption profile, scale to zero,
// public image from GHCR (no registry credentials, no ACR), secrets as Key Vault references.

@description('Container App name.')
param name string

@description('Azure region.')
param location string

param tags object

param environmentId string

param workloadProfileName string

@description('Full image reference (public GHCR — no registry credentials needed).')
param image string

@description('Resource ID of the user-assigned identity (Key Vault references + Azure→GCP WIF).')
param identityId string

@description('Key Vault URI, with trailing slash.')
param keyVaultUri string

@description('Key Vault secret names to mount. Each must already exist in the vault, or the revision fails to provision.')
param keyVaultSecrets string[]

@description('Map of Key Vault secret name → environment variable name.')
param kvEnvMap object

@description('Plain (non-secret) environment variables: [{ name, value }].')
param env array

param targetPort int = 8080

@minValue(0)
param minReplicas int = 0

@minValue(1)
param maxReplicas int = 1

@description('Concurrent HTTP requests per replica before scaling out.')
param concurrentRequests int = 20

param cpu string = '0.25'

param memory string = '0.5Gi'

// Secret-backed env vars (values resolved by the platform from Key Vault at revision start).
var secretEnv = [for s in keyVaultSecrets: { name: kvEnvMap[s], secretRef: s }]

resource app 'Microsoft.App/containerApps@2024-03-01' = {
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
      activeRevisionsMode: 'Single'
      maxInactiveRevisions: 2
      ingress: {
        external: true
        targetPort: targetPort
        transport: 'http'
        allowInsecure: false
        traffic: [
          {
            latestRevision: true
            weight: 100
          }
        ]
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
          name: 'api'
          image: image
          args: ['src/server.js']
          env: concat(env, secretEnv)
          resources: {
            cpu: json(cpu)
            memory: memory
          }
          probes: [
            {
              type: 'Startup'
              httpGet: { path: '/healthz', port: targetPort }
              periodSeconds: 2
              failureThreshold: 30
            }
            {
              type: 'Liveness'
              httpGet: { path: '/healthz', port: targetPort }
              periodSeconds: 20
              timeoutSeconds: 3
              failureThreshold: 3
            }
            {
              type: 'Readiness'
              httpGet: { path: '/readyz', port: targetPort }
              periodSeconds: 10
              timeoutSeconds: 3
              failureThreshold: 2
            }
          ]
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: maxReplicas
        rules: [
          {
            name: 'http'
            http: {
              metadata: {
                concurrentRequests: string(concurrentRequests)
              }
            }
          }
        ]
      }
    }
  }
}

output id string = app.id
output name string = app.name
output fqdn string = app.properties.configuration.ingress.fqdn
