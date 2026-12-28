# Security

## Defaults

- Important actions use Always Ask.
- Purchases are disabled for every profile. ALE AI has no purchase executor.
- There are no ads and no analytics.
- The runtime listens on loopback unless local-network pairing is turned on.
- API keys are encrypted at rest and are not written into source files.

## Always Ask

Before a consequential action, ALE AI creates an approval request with:

- What it wants to do
- Why
- The target application, tool, or URL
- Files involved
- A preview or diff when a file would change
- Possible consequences

The person at the computer can approve, reject, or stop. The global Stop button halts running agent, browser, and script work.

The executor checks the stored approval hash again before acting. A changed payload is rejected.

## What the agent cannot do

The agent token is rejected by the user API. The agent cannot:

- Approve its own requests
- Change permission rules
- Change guardian settings
- Turn purchases on

Critical actions cannot be switched to silent allow.

## Age profiles

- Child: guardian PIN required. Browser stays off until a guardian enables it. Computer control, scripts, and external accounts stay off. Content filter is strict.
- Teen: guardian PIN required. Sensitive approvals ask for the PIN. Purchases stay off.
- Adult: important actions still ask first. Purchases stay off.

ALE AI does not collect a birth date and does not try to bypass another provider's age rules.

## Secrets and the model

Passwords, tokens, and payment-like values are redacted before conversation text is sent to a model. Connector passwords are stored encrypted. A connector without credentials stays unavailable.

## Workspace

File tools stay inside the ALE workspace. Absolute paths and parent-directory segments are rejected. Ordinary file writes cannot create scripts or programs.

## Browser

The browser session is separate from the user's normal browser profile. Non-HTTP URLs, cloud metadata addresses, and local addresses are blocked unless a test explicitly allows local URLs.

## Reporting

A concern report is stored on the computer. It is not sent to an external service. If someone may be in danger, the app tells the user to contact a parent, guardian, or local emergency services.

## Builds

The Windows installer and the unsigned IPA are produced only by their platform workflows. A Linux checkout does not contain those binaries.
