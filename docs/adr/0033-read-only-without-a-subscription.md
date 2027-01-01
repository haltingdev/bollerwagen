# 33. A hosted kita without a subscription can only be read

- Status: accepted
- Date: 2027-01-01

## Context

Providers may host kitas for a fee, with a trial, a subscription and sometimes a payment that fails. Somebody has to stop a kita that is no longer paid for, without taking the data away from it: families' contacts and children's allergies are needed the next morning, too. Kitas that host themselves must notice nothing of this.

## Decision

- **Optional, by two variables**, as the interface to a hosting platform is ([ADR 20](0020-optional-hosting-interface.md)). Without `SUBSCRIPTION_URL` and `SUBSCRIPTION_TOKEN` the code does nothing. The app knows no prices, no payment service and no name of a provider.
- **The provider says from when, the app enforces it.** The server asks every ten minutes and gets one date, `readOnlyFrom`. Periods of grace are the provider's decision and need no update of the app.
- **Read-only is one rule in front of all routes:** writing requests get a 403 with an explanation. Sign-in, set-up, export and booking stay possible, and so does everything that takes access or data away: switching off and deleting accounts, revoking keys and links, withdrawing an application. Retention periods go on.
- **An outage locks nobody out.** The date only counts if the provider was asked after it. The last answer is kept in the database for restarts.
- **Payment happens at the provider.** The app asks for an address that is valid for a short time and sends the person there. It hands over the number of children, because prices depend on it, and nothing else.

## Consequences

- Buttons for writing remain visible in read-only mode; the banner on every page and the message explain why they don't work.
- New routes are read-only by themselves. One that has to work without a subscription belongs into `stays_possible` in `server/src/subscription.rs`.
- Whoever runs the server can take the variables away. That is how free software works, and the provider runs the server.
- Reminders and mails go on in read-only mode.
