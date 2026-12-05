// LAB — not production. Monthly cost budget on the lab resource group.
// A budget ALERTS; it does not stop spending. Tear the lab down when you are done with it.

@description('Budget name.')
param name string

@description('Monthly amount in the billing currency (USD for most accounts).')
@minValue(1)
param amount int

@description('First day of the current month, yyyy-MM-01. Past dates are only valid inside the current month.')
param startDate string

@description('Extra e-mail recipients. Owners of the resource group are always notified.')
param contactEmails string[] = []

var recipients = {
  contactEmails: contactEmails
  contactRoles: ['Owner']
}

resource budget 'Microsoft.Consumption/budgets@2023-05-01' = {
  name: name
  properties: {
    category: 'Cost'
    amount: amount
    timeGrain: 'Monthly'
    timePeriod: {
      startDate: startDate
    }
    notifications: {
      actual50: union(recipients, {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 50
        thresholdType: 'Actual'
      })
      actual100: union(recipients, {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Actual'
      })
      forecast100: union(recipients, {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Forecasted'
      })
    }
  }
}

output id string = budget.id
