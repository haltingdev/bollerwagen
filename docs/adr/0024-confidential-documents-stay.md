# 24. Confidential documents do not leave through the API and assistants

- Status: accepted
- Date: 2026-12-22

## Context

Documents about children and people are stored encrypted. The API could hand out their content if the client asked for it with a switch. With an assistant, the client is the model: a text in some document could talk it into it, and the content would be with an AI provider.

## Decision

- **There is no switch.** `download_file` and `download_document` answer 403 for every encrypted file and point to the app. No permission and no kind of key changes that.
- The text for assistants says so, too.

## Consequences

- Title, type, file name and dates remain visible with the rights of the person. Uploading works.
- A kita that wants to fetch contracts by script has to use the app or the full export.
- Encryption marks what is confidential. A file in a folder that nobody marked can still be downloaded.

## What didn't work

- **A switch for access keys, but not over MCP:** an assistant can use a key with the REST API as well, so the boundary would exist on paper only.
