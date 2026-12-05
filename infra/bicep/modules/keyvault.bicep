// LAB — not production. Key Vault (Standard, RBAC) holding the few app secrets.
// Secret VALUES are never in IaC: set them out-of-band with `az keyvault secret set`.

@description('Key Vault name (3-24 chars, globally unique).')
@minLength(3)
@maxLength(24)
param name string

@description('Azure region.')
param location string

param tags object

@description('Principal ID of the workload identity (gets Key Vault Secrets User).')
param readerPrincipalId string

@description('Optional principal ID of the operator who sets secrets (gets Key Vault Secrets Officer). Empty = none.')
param officerPrincipalId string = ''

@description('Principal type of officerPrincipalId.')
@allowed(['User', 'Group', 'ServicePrincipal'])
param officerPrincipalType string = 'User'

// Built-in role definition IDs (public constants): Key Vault Secrets User / Key Vault Secrets Officer.
var roleIdKvReader = '4633458b-17de-408a-b874-0445c86b69e6'
var roleIdKvOfficer = 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'

// Purge protection is free and always on. Once set it cannot be turned off, and after the lab
// is deleted the vault name stays reserved for softDeleteRetentionInDays (7) — redeploying in
// that window needs `az keyvault recover` (see README).
//
// Public network access stays on: a Consumption environment without VNet integration resolves
// Key Vault references over the public endpoint. Locking the vault to a network would need a
// Private Endpoint (billed hourly) — out of scope for a $1 lab. Access is RBAC-only (no access
// policies) and scoped to this vault.
resource kv 'Microsoft.KeyVault/vaults@2023-07-01' = {
  // checkov:skip=CKV_AZURE_109: network-restricting the vault requires a billed Private Endpoint (or VNet-integrated env); lab is RBAC-only, $1 budget
  // checkov:skip=CKV_AZURE_189: same — disabling public access needs a billed Private Endpoint for Container Apps to reach the vault
  name: name
  location: location
  tags: tags
  properties: {
    tenantId: tenant().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
    enablePurgeProtection: true
    enabledForDeployment: false
    enabledForDiskEncryption: false
    enabledForTemplateDeployment: false
    publicNetworkAccess: 'Enabled'
    networkAcls: {
      bypass: 'AzureServices'
      defaultAction: 'Allow'
    }
  }
}

resource secretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kv.id, readerPrincipalId, roleIdKvReader)
  scope: kv
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleIdKvReader)
    principalId: readerPrincipalId
    principalType: 'ServicePrincipal'
  }
}

resource secretsOfficer 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(officerPrincipalId)) {
  name: guid(kv.id, officerPrincipalId, roleIdKvOfficer)
  scope: kv
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleIdKvOfficer)
    principalId: officerPrincipalId
    principalType: officerPrincipalType
  }
}

output id string = kv.id
output name string = kv.name
// Consumers that take `uri` depend on this whole module, so the Secrets User assignment exists
// before any Key Vault reference is resolved (RBAC propagation can still lag a minute or two).
output uri string = kv.properties.vaultUri
