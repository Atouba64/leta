// LAB — not production. User-assigned managed identity shared by the Container App and Job.
// Its Entra token (audience = federationAudience) is exchanged for a GCP token via WIF.

@description('Identity name.')
param name string

@description('Azure region.')
param location string

param tags object

resource uami 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: name
  location: location
  tags: tags
}

output id string = uami.id
output clientId string = uami.properties.clientId
output principalId string = uami.properties.principalId
