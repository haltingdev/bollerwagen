# 10. The public API comes from one catalogue and calls the internal API

- Status: accepted
- Date: 2026-11-17

## Context

Kitas want to connect spreadsheets, automation and AI assistants. The internal API changes with the interface. A second implementation of the rules for the outside would sooner or later allow something the interface forbids.

## Decision

- **One list of operations** (`operations.json`) produces REST, OpenAPI and MCP tools.
- **An operation calls the internal API in the same process as the person** behind the key. The person is passed inside the program and can't be set by a request.
- **Paths, inputs and values of v1 are written down** and only grow. The internal API may change.
- **Access keys act as a person**, limited to a selection. Keys for the kita have a service account that belongs to nobody and never gets user management, settings, export or health data.
- **Never available, whatever the permission:** allergies, care notes and notes about children, staff reviews, accounts, roles, settings, keys, webhooks, audit log. A test checks that no operation reaches these paths.
- **MCP without state:** one request, one answer.

## Consequences

- A new rule in an area applies to scripts and assistants at once.
- The board sees many tools in an assistant. Whether that makes the choice worse has not been measured.
- Texts for assistants ask for restraint. Only permissions enforce it.

## What didn't work

- **Passing internal answers on as they are:** a list contained more about the group of a child than v1 promises. What goes out is chosen field by field.
- **Adding fields to finished answers:** the order of fields decides the columns of CSV files.
