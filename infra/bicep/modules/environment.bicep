// LAB — not production. Container Apps environment, Consumption profile ONLY.
//
// Cost guardrails (each of these is a billed meter, ~$0.10/h since 2026-09-01, or needs one):
//   * no Dedicated workload profile           * no VNet / private endpoint
//   * no planned-maintenance window           * logs destination 'none' (no Log Analytics ingest)
// Live logs still work without a destination: `az containerapp logs show --follow`.

@description('Environment name.')
param name string

@description('Azure region.')
param location string

param tags object

@description('Where platform/console logs go. "none" = nothing stored (free); "azure-monitor" = wire diagnostic settings yourself.')
@allowed(['none', 'azure-monitor'])
param logsDestination string = 'none'

// Workload-profiles environment with only the serverless Consumption profile: billed per second
// of use against the monthly free grant; scales to zero.
var baseProperties = {
  workloadProfiles: [
    {
      name: 'Consumption'
      workloadProfileType: 'Consumption'
    }
  ]
  zoneRedundant: false
}

// Omitting appLogsConfiguration = destination "none" (logs are streamed, never stored).
var logsProperties = logsDestination == 'none' ? {} : { appLogsConfiguration: { destination: logsDestination } }

resource env 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: name
  location: location
  tags: tags
  properties: union(baseProperties, logsProperties)
}

output id string = env.id
output name string = env.name
output defaultDomain string = env.properties.defaultDomain
@description('Workload profile every app/job in this lab must use.')
output workloadProfileName string = 'Consumption'
